# CleanPlate

**Self-hosted Unraid / Docker household recipe library, shared At-Home Pantry tracker, distraction-free Cook Mode, weekly meal planner, and live grocery list — backed by MariaDB and a local Ollama AI agent.**

No cloud subscriptions, no life-story recipe blog fluff, and built for both phones propped up in the kitchen and laptops on the counter.

---

## Key Features

- **Discover Recipes Tab:** Instant, ad-free recommendations powered directly by **TheMealDB** (complete with recipe photos and one-tap **Import & Preview**), plus a multi-tier search pipeline (`SEARXNG_URL` → optional `BRAVE_SEARCH_API_KEY` → DuckDuckGo HTML/Lite → automatic TheMealDB catalog fallback) with ad/retail/listicle filtering, fast single-wave JSON-LD recipe metadata enrichment, and an SSRF-safe thumbnail proxy (`/api/discover/image`). Also includes **Use My Pantry** matching and `Already Saved` badges.
- **Hybrid Local Recipe Import with Live Progress:** Paste any recipe blog link, YouTube/TikTok/Instagram video link, TheMealDB card, or raw text. CleanPlate supports instant structured extraction for TheMealDB URLs, deterministic `JSON-LD` parsing for recipe blogs, bundled `yt-dlp` (with TikTok short-link & oEmbed/meta fallback) for video descriptions & auto-captions, and your local **Ollama** model (`qwen2.5:3b` default) streaming NDJSON over SSE with a real-time progress bar and one-click Cancel.
- **Convert to Gluten-Free Preview Converter:** Instantly swap common gluten-containing ingredients (flours, pastas, soy sauce, breadcrumbs, oats, beer, and grains) to 1:1 gluten-free alternatives with inline swap summaries, one-click **Undo**, `gluten-free` auto-tagging, and optional local Ollama **AI Refine Steps** adjustment.
- **Shared Household Sync:** Local email/password accounts (`scrypt` + signed HTTP-only cookies) with 6-character household invite codes and live multi-device SSE sync (`/api/events`).
- **At-Home Pantry Cross-Referencing:** Track ingredients you have at home; every recipe card and detail page automatically shows green Pantry badges and `"Can Make Now"` coverage.
- **Distraction-Free Cook Mode:**
  - **Screen Wake Lock** toggle (keeps your screen awake while cooking, re-acquires on tab return).
  - **Resizable text (`S / M / L / XL`)** with `A-` / `A+` controls and high-contrast light & low-glare kitchen dark mode.
  - **Tappable inline timers** parsed directly from step text (`"15 minutes"`, `"1 hr 30 min"`) with concurrent countdowns and a gentle Web Audio chime.
  - **Responsive Phone + Laptop Split View:** Segmented tabs on phones; side-by-side sticky Ingredients + scrollable Steps on laptops.
- **Weekly Meal Plan & Smart Grocery List:** Plan Mon–Sun meals, send the week to Groceries with automatic unit merging and `"Skip items already in Pantry"`, and move checked groceries straight into your Pantry.
- **Installable PWA + Offline Cache:** Works offline in grocery stores and kitchens with cached recipes, pantry, and grocery lists.

---

## Container Configuration Guide (Unraid & Docker Compose)

CleanPlate runs cleanly on a private custom Docker network (`cleanplate-net`) so MariaDB, Ollama, and optional SearXNG communicate by container name without exposing internal database or AI ports to your router.

### 0. Create the Custom Docker Network (Unraid — One Time)

Open the Unraid terminal and run:

```bash
docker network create cleanplate-net
```

*(Docker Compose creates `cleanplate-net` automatically when using `docker-compose.dev.yml`.)*

### 1. Required — MariaDB (`mariadb:11`)

Dedicated database container on `cleanplate-net`:

- **Container Name:** `cleanplate-mariadb`
- **Network Type:** `Custom : cleanplate-net`
- **Volume:** `/mnt/user/appdata/cleanplate-mariadb` → `/var/lib/mysql`
- **Environment Variables:**
  - `MARIADB_DATABASE=cleanplate`
  - `MARIADB_USER=cleanplate`
  - `MARIADB_PASSWORD=<strong-password>`
  - `MARIADB_ROOT_PASSWORD=<strong-root-password>`

### 2. Required — Ollama (`ollama/ollama:latest`)

Local AI container on `cleanplate-net` for video/text extraction and Gluten-Free step refinement:

- **Container Name:** `cleanplate-ollama`
- **Network Type:** `Custom : cleanplate-net`
- **Volume:** `/mnt/user/appdata/ollama` → `/root/.ollama`
- **Intel iGPU (Unraid / Linux) Tuning:**
  - **Extra Parameters:** `--device=/dev/dri` (passes through Intel UHD iGPU, e.g. Pentium Gold 8505)
  - **Environment Variables:**
    - `OLLAMA_VULKAN=true` — enables Vulkan iGPU acceleration
    - `OLLAMA_FLASH_ATTENTION=false` — **keep `false`** on Intel iGPUs with Vulkan to avoid stability and garbled-output bugs
    - `OLLAMA_KEEP_ALIVE=-1m` — keeps the model permanently warm in spare RAM, eliminating cold-load delays
    - `OLLAMA_NUM_PARALLEL=1` — prevents concurrent prompt contention on low-power iGPUs
- **Pull the recommended default model:**
  ```bash
  docker exec -it cleanplate-ollama ollama pull qwen2.5:3b
  ```
  *(Optional lighter alternative for low-RAM hosts: `qwen2.5:1.5b`.)*
- **Verify Ollama iGPU & model readiness:**
  ```bash
  docker exec cleanplate-ollama ollama run qwen2.5:3b --verbose "Reply with OK."
  docker exec cleanplate-ollama ollama ps
  ```

### 3. Required — CleanPlate (`ghcr.io/tortugas12/cleanplate:latest`)

Deploy via `unraid/cleanplate.xml` (or add `https://raw.githubusercontent.com/Tortugas12/CleanPlate/main/unraid/cleanplate.xml` to Unraid):

- **Container Name:** `cleanplate`
- **Network Type:** `Custom : cleanplate-net`
- **Port:** `3000`
- **Appdata Volume:** `/mnt/user/appdata/cleanplate` → `/data`
- **Required Variables:**
  - `DB_HOST=cleanplate-mariadb`
  - `DB_PORT=3306`
  - `DB_USER=cleanplate`
  - `DB_PASSWORD=<same password as MariaDB>`
  - `DB_NAME=cleanplate`
  - `OLLAMA_BASE_URL=http://cleanplate-ollama:11434`
  - `OLLAMA_MODEL=qwen2.5:3b`
  - `SESSION_SECRET=<generate with: openssl rand -hex 32>`
- **Ollama Streaming & Guardrail Variables (Optional — Accuracy-First Defaults):**
  - `OLLAMA_KEEP_ALIVE=-1m` *(keeps model resident in memory; integer `-1` is also supported)*
  - `OLLAMA_MAX_INPUT_CHARS=6000` *(clamped `1500..15000`; preserves full captions & transcripts)*
  - `OLLAMA_NUM_PREDICT=2048` *(clamped `512..4096`; prevents truncated ingredient/step JSON)*
  - `OLLAMA_STALL_TIMEOUT_MS=60000` *(clamped `15000..180000`; max inactivity between streamed tokens)*
  - `OLLAMA_TIMEOUT_MS=300000` *(clamped `15000..600000`; 5-minute overall safety ceiling)*
  - `OLLAMA_NUM_CTX=` *(optional exact override; auto-sized between `2048`/`3072`/`4096`/`6144` by default)*
- **Permissions & Cookies:**
  - `COOKIE_SECURE=false` *(keep `false` for `http://<unraid-ip>:3000` LAN access; set `true` only if served exclusively over HTTPS)*
  - `PUID=99`, `PGID=100`

CleanPlate automatically waits for MariaDB and runs Drizzle migrations on container startup—no manual SQL required.

### 4. Optional — SearXNG (`searxng/searxng:latest`, Recommended for Discover)

By default, Discover loads instant recommendations from **TheMealDB** with zero extra containers. For full, rate-limit-free web recipe search with verified recipe thumbnails across blogs like Serious Eats, Minimalist Baker, and RecipeTin Eats, pair CleanPlate with a local **SearXNG** container:

1. Attach **SearXNG** (`cleanplate-searxng`) to **`cleanplate-net`** (or start it via Docker Compose with `docker compose -f docker-compose.dev.yml --profile searxng up -d`).
2. Edit SearXNG's `settings.yml` (`/mnt/user/appdata/searxng/settings.yml` on Unraid, or `./searxng/settings.yml` with Compose) to enable JSON API output (required because SearXNG disables JSON by default and returns `HTTP 403` without it):
   ```yaml
   search:
     formats:
       - html
       - json
   ```
3. Restart the SearXNG container.
4. Set `SEARXNG_URL=http://cleanplate-searxng:8080` in CleanPlate's container settings and restart CleanPlate.
5. Verify JSON search works from your Unraid terminal or CleanPlate container:
   ```bash
   curl -s "http://<searxng-ip>:8080/search?q=chicken+parmesan+recipe&format=json" | head -c 300
   ```

### 5. Optional — Brave Search API (`BRAVE_SEARCH_API_KEY`)

Discover searches providers in this priority order:

1. **SearXNG** (`SEARXNG_URL`)
2. **Brave Search API** (`BRAVE_SEARCH_API_KEY`)
3. **DuckDuckGo HTML/Lite** (zero-config fallback)
4. **TheMealDB Catalog** (automatic fallback if web search is unavailable/rate-limited, and default zero-config recommendations source)

### 6. Built-In Audio Transcription (`whisper.cpp`) & Direct Video/Audio Upload

CleanPlate bundles **`whisper.cpp` (`whisper-cli`) + `ffmpeg`** directly inside the CleanPlate Docker image—**no extra containers required**:

- **Automatic Audio Fallback for Captionless Videos:** When a TikTok, Instagram Reel, or YouTube video has no subtitles and its description lacks real recipe details, CleanPlate automatically downloads the audio track, transcribes spoken instructions locally with `whisper.cpp`, and passes the transcript to Ollama (while blocking hallucination on music-only clips).
- **Zero Idle RAM & Auto-Cached Model:** The GGML model auto-downloads once on first use into `/data/whisper/` (`/mnt/user/appdata/cleanplate/whisper/` on Unraid) so it persists across container updates and uses **0 MB RAM when idle**.
- **Model Choices (`WHISPER_MODEL`):**
  - `small.en-q5_1` *(default, ~190 MB)* — high accuracy on culinary terms, measurements, and fractions.
  - `base.en-q5_1` *(~60 MB)* — faster CPU transcription on lower-power servers.
- **Direct Video / Audio File Upload:** Use the **Upload Video / Audio** tab on `/import` to upload saved `.mp4`, `.mov`, `.webm`, `.m4a`, `.mp3`, or `.wav` clips (up to 100 MB) directly from your phone or computer—useful for private or platform-blocked videos.
- **Optional External GPU Whisper Server (`WHISPER_URL`):** Power users who already run an OpenAI-compatible `/v1/audio/transcriptions` server (such as `onerahmet/openai-whisper-asr-webservice` or `speaches`) can set `WHISPER_URL` (and optional `WHISPER_API_KEY`) to offload transcription externally.

### 7. Optional — Video Cookies (`/data/cookies.txt`)

If YouTube, TikTok, or Instagram rate-limits `yt-dlp` from your server IP, export a Netscape-format `cookies.txt` file and place it at `/mnt/user/appdata/cleanplate/cookies.txt` (mounted to `/data/cookies.txt` inside the container). CleanPlate automatically passes `--cookies /data/cookies.txt` whenever that file is present.

### 8. Background Import Queue & Built-In PWA Push Notifications

- **Persistent Background Queue (`extraction_jobs`):** Submitting any recipe URL, TikTok/YouTube/Instagram link, raw text, or media upload on `/import` queues a background job in MariaDB (`202 Accepted`) and clears the input immediately so you can queue multiple links back-to-back, switch tabs, or lock your phone without dropping long transcriptions. Jobs run sequentially (1 at a time) so Ollama and `whisper.cpp` never contend for CPU/iGPU resources.
- **Built-In Web Push Notifications (Zero Extra Containers):** CleanPlate automatically generates VAPID keys once on first use and persists them to `/data/vapid.json` (`/mnt/user/appdata/cleanplate/vapid.json` on Unraid) so subscriptions survive container restarts and updates. Enable notifications from `/import` or **Settings → Notifications** over HTTPS (such as Tailscale HTTPS) to get lock-screen alerts when recipes finish—tapping a notification opens `/import?job=<id>` directly into Review & Save.
- **iPhone / iPad Note:** iOS Safari requires installing CleanPlate as a PWA (**Share → Add to Home Screen**) and launching it from your Home Screen before Web Push notifications can be enabled.

---

## Connecting via Tailscale for HTTPS (Unraid)

Mobile browsers require **HTTPS** (or `localhost`) for **Add to Home Screen (PWA)** installation and Cook Mode **Screen Wake Lock** on iOS and Android. Tailscale gives CleanPlate automatic TLS certificates on your private tailnet without opening router ports.

### Prerequisites
In the [Tailscale Admin Console](https://login.tailscale.com/admin/dns):
1. Enable **MagicDNS**.
2. Enable **HTTPS Certificates**.

### Option A: Unraid Built-in Docker Tailscale Integration (Recommended)
1. Edit the **CleanPlate** container in the Unraid Docker tab.
2. Toggle **Use Tailscale** to **On**.
3. Enable **Tailscale Serve** targeting container port `3000`.
4. Apply changes and sign in via the Tailscale container prompt. CleanPlate will be available at `https://cleanplate.<your-tailnet>.ts.net` with automatic HTTPS.

### Option B: Unraid Tailscale Plugin CLI
If you use the **Tailscale** plugin on Unraid instead of per-container Tailscale:
```bash
tailscale serve --bg 3000
```
This proxies `https://<unraid-host>.<your-tailnet>.ts.net` directly to CleanPlate on port `3000`.

### `COOKIE_SECURE` & Exit Node Notes
- **`COOKIE_SECURE=true` vs `false`:**
  - Set `COOKIE_SECURE=true` if you access CleanPlate **exclusively** over HTTPS (Tailscale HTTPS / reverse proxy).
  - Keep `COOKIE_SECURE=false` if you still access CleanPlate over plain `http://<unraid-ip>:3000` on your LAN—otherwise the browser will reject session cookies on HTTP and login will appear to loop.
- **Avoid routing CleanPlate through a Tailscale Exit Node:** If you rely on DuckDuckGo web search in Discover, avoid routing CleanPlate's outbound container traffic through a Tailscale exit node or VPN, as shared exit-node IPs frequently trigger DuckDuckGo `HTTP 202` rate limits. (Default TheMealDB recommendations and SearXNG/Brave Search are unaffected.)

---

## Upgrading Existing Installs & Unraid Template Notes

- **Switching to `qwen2.5:3b` (default in `rev_02`):**
  ```bash
  docker exec cleanplate-ollama ollama pull qwen2.5:3b
  ```
  Update `OLLAMA_MODEL=qwen2.5:3b`, `OLLAMA_KEEP_ALIVE=-1m`, `OLLAMA_MAX_INPUT_CHARS=6000`, `OLLAMA_NUM_PREDICT=2048`, `OLLAMA_STALL_TIMEOUT_MS=60000`, and `OLLAMA_TIMEOUT_MS=300000` in your container settings and click **Apply**.
- **Unraid Troubleshooting — Preserving Your Settings Across Edits/Updates:** Always keep your saved user template `my-CleanPlate.xml` in `/boot/config/plugins/dockerMan/templates-user/` and edit your container via **Docker tab → CleanPlate icon → Edit** (rather than re-adding a fresh template from scratch). That ensures Unraid preserves your database passwords, `SESSION_SECRET`, Tailscale configuration (`/data/.tailscale_state`), and custom environment variables.

---

## Environment Variables & Settings Reference

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `DB_HOST` | `cleanplate-mariadb` | Yes | MariaDB hostname or container name on `cleanplate-net` |
| `DB_PORT` | `3306` | Yes | MariaDB TCP port |
| `DB_USER` | `cleanplate` | Yes | MariaDB database username |
| `DB_PASSWORD` | — | Yes | MariaDB database password |
| `DB_NAME` | `cleanplate` | Yes | MariaDB database name |
| `OLLAMA_BASE_URL` | `http://cleanplate-ollama:11434` | Yes | Base URL for your local Ollama API server |
| `OLLAMA_MODEL` | `qwen2.5:3b` | Yes | Ollama model used for recipe extraction & AI GF step refinement |
| `OLLAMA_KEEP_ALIVE` | `-1m` (code default `-1`) | No | Keep model resident in Ollama RAM (`-1` or `-1m` = always warm) |
| `OLLAMA_MAX_INPUT_CHARS` | `6000` | No | Max cleaned chars sent to Ollama (`1500..15000`) |
| `OLLAMA_NUM_PREDICT` | `2048` | No | Max JSON output tokens per Ollama call (`512..4096`) |
| `OLLAMA_STALL_TIMEOUT_MS` | `60000` | No | Max inactivity between streamed Ollama tokens in ms (`15000..180000`) |
| `OLLAMA_TIMEOUT_MS` | `300000` | No | Overall Ollama safety timeout ceiling in ms (`15000..600000`) |
| `OLLAMA_NUM_CTX` | *(auto)* | No | Optional context window override; auto-sized (`2048`/`3072`/`4096`/`6144`) when unset |
| `WHISPER_MODEL` | `small.en-q5_1` | No | Built-in `whisper.cpp` GGML model auto-cached to `/data/whisper/` (`small.en-q5_1` ~190 MB or `base.en-q5_1` ~60 MB) |
| `WHISPER_THREADS` | *(auto)* | No | Optional CPU thread count for `whisper-cli` (defaults to `cpus - 1`, capped at `4`) |
| `WHISPER_MAX_DURATION_SEC` | `900` | No | Max video duration in seconds for automatic audio download & transcription |
| `WHISPER_URL` | *(blank)* | No | Optional external OpenAI-compatible `/v1/audio/transcriptions` server override |
| `WHISPER_API_KEY` | *(blank)* | No | Optional API key sent as `Authorization: Bearer` / `X-API-Key` to `WHISPER_URL` |
| `SEARXNG_URL` | *(blank)* | No | Self-hosted SearXNG URL (e.g. `http://cleanplate-searxng:8080`); requires `json` format enabled |
| `BRAVE_SEARCH_API_KEY` | *(blank)* | No | Optional Brave Search API key (`X-Subscription-Token`) for web recipe search |
| `SESSION_SECRET` | — | Yes | 32+ character random hex secret for signing session cookies (`openssl rand -hex 32`) |
| `COOKIE_SECURE` | `false` | No | Set `true` only when serving strictly over HTTPS; keep `false` for HTTP LAN access |
| `DATA_DIR` | `/data` (`./data` local) | No | Persistent directory for locally cached recipe images and optional `cookies.txt` |
| `PUID` | `99` | No | Unraid container user ID (`nobody = 99`) |
| `PGID` | `100` | No | Unraid container group ID (`users = 100`) |

---

## Local Development

```bash
cp .env.example .env.local
npm install
npm run dev
```

Or run the full stack locally with Docker Compose (add `--profile searxng` to include SearXNG):

```bash
docker compose -f docker-compose.dev.yml up --build
```

## Quality Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

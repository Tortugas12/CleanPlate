# CleanPlate

**Self-hosted Unraid / Docker household recipe library, shared At-Home Pantry tracker, distraction-free Cook Mode, weekly meal planner, and live grocery list — backed by MariaDB and a local Ollama AI agent.**

No cloud subscriptions, no life-story recipe blog fluff, and built for both phones propped up in the kitchen and laptops on the counter.

---

## Key Features

- **Discover Recipes Tab:** Instant zero-config recommendations powered by **TheMealDB** (complete with recipe photos and one-tap **Import & Preview**), plus a multi-tier search pipeline (`SEARXNG_URL` → optional `BRAVE_SEARCH_API_KEY` → DuckDuckGo HTML/Lite → automatic TheMealDB catalog fallback) so Discover never dead-ends on rate limits. Also includes **Use My Pantry** matching and `Already Saved` badges.
- **Hybrid Local Recipe Import:** Paste any recipe blog link, YouTube/TikTok/Instagram video link, TheMealDB card, or raw text. CleanPlate supports instant structured extraction for TheMealDB URLs, deterministic `JSON-LD` parsing for recipe blogs, bundled `yt-dlp` for video descriptions & auto-captions, and your local **Ollama** model (`qwen2.5:3b`) with constrained JSON Schema outputs to strip fluff into structured ingredients & steps.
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

## Unraid Deployment Guide (Custom Network + Intel iGPU Ollama)

CleanPlate runs cleanly on a private custom Docker network (`cleanplate-net`) so MariaDB and Ollama never need extra host ports exposed.

### 1. Create the Custom Docker Network (One Time)

Open the Unraid terminal and run:

```bash
docker network create cleanplate-net
```

### 2. Deploy MariaDB on `cleanplate-net`

Install **MariaDB** (e.g., `mariadb:11`) from Unraid Community Applications:
- **Container Name:** `cleanplate-mariadb`
- **Network Type:** `Custom : cleanplate-net`
- **Environment Variables:**
  - `MARIADB_DATABASE=cleanplate`
  - `MARIADB_USER=cleanplate`
  - `MARIADB_PASSWORD=<strong-password>`
  - `MARIADB_ROOT_PASSWORD=<strong-root-password>`

### 3. Deploy Ollama on `cleanplate-net` (with Intel UHD iGPU Vulkan)

Install **Ollama** (`ollama/ollama:latest`):
- **Container Name:** `cleanplate-ollama`
- **Network Type:** `Custom : cleanplate-net`
- **Extra Parameters (Intel iGPU pass-through, e.g. Pentium Gold 8505 UHD):**
  ```text
  --device=/dev/dri
  ```
  Ollama's official Docker image bundles Vulkan support and automatically accelerates inference when `/dev/dri` is mounted.
- Pull the default lightweight model once the container starts:
  ```bash
  docker exec -it cleanplate-ollama ollama pull qwen2.5:3b
  ```
  *(You can swap `OLLAMA_MODEL` to any model you prefer, such as `gemma4:e4b` or `phi4-mini`.)*

### 4. Deploy CleanPlate via Unraid Template

Use `unraid/cleanplate.xml` in this repository (or add `https://raw.githubusercontent.com/Tortugas12/CleanPlate/main/unraid/cleanplate.xml` to Unraid):
- **Repository:** `ghcr.io/tortugas12/cleanplate:latest`
- **Network Type:** `Custom : cleanplate-net`
- **Port:** `3000`
- **Appdata Path:** `/mnt/user/appdata/cleanplate` → `/data`
- **Variables:**
  - `DB_HOST=cleanplate-mariadb`
  - `DB_PORT=3306`
  - `DB_USER=cleanplate`
  - `DB_PASSWORD=<same password from step 2>`
  - `DB_NAME=cleanplate`
  - `OLLAMA_BASE_URL=http://cleanplate-ollama:11434`
  - `OLLAMA_MODEL=qwen2.5:3b`
  - `SEARXNG_URL=` *(optional: point to a self-hosted SearXNG container for full web recipe search)*
  - `BRAVE_SEARCH_API_KEY=` *(optional: Brave Search API key between SearXNG and DuckDuckGo/TheMealDB)*
  - `SESSION_SECRET=<generate with: openssl rand -hex 32>`
  - `COOKIE_SECURE=false` *(set to `true` only if accessed exclusively over HTTPS)*
  - `PUID=99`, `PGID=100`

CleanPlate automatically waits for MariaDB and runs Drizzle migrations on container startup—no manual SQL required.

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

## Setting Up SearXNG on Unraid (Optional — Recommended for Full Web Recipe Search)

By default, Discover loads instant recommendations from **TheMealDB** with zero extra containers. If you also want full, rate-limit-free web recipe search across blogs like Serious Eats, Minimalist Baker, and NYT Cooking, pair CleanPlate with a local **SearXNG** container:

1. Install **SearXNG** from Unraid Community Applications and attach it to the same **`cleanplate-net`** custom Docker network.
2. Edit `/mnt/user/appdata/searxng/settings.yml` and enable `json` under `search:` → `formats:` (required because SearXNG disables JSON API output by default and returns `HTTP 403` without it):
   ```yaml
   search:
     formats:
       - html
       - json
   ```
3. Restart the SearXNG container.
4. In CleanPlate's Unraid template, set `SEARXNG_URL=http://searxng:8080` (matching your SearXNG container name and internal port) and apply/restart CleanPlate.
5. Verify connectivity from the Unraid terminal or inside the CleanPlate container:
   ```bash
   docker exec cleanplate curl -s "http://searxng:8080/search?q=pasta+recipe&format=json" | head -c 300
   ```

---

## Upgrading Existing Installs (`qwen3.5:4b` → `qwen2.5:3b`)

If you deployed `rev_01` or earlier with `qwen3.5:4b`, pull the lighter, faster default model and update `OLLAMA_MODEL` in your Unraid template:

```bash
docker exec cleanplate-ollama ollama pull qwen2.5:3b
```

Then set `OLLAMA_MODEL=qwen2.5:3b` in CleanPlate's Unraid container settings and click **Apply**.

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
| `SEARXNG_URL` | *(blank)* | No | Self-hosted SearXNG URL (e.g. `http://searxng:8080`); requires `json` format enabled |
| `BRAVE_SEARCH_API_KEY` | *(blank)* | No | Optional Brave Search API key (`X-Subscription-Token`) for web recipe search |
| `SESSION_SECRET` | — | Yes | 32+ character random hex secret for signing session cookies (`openssl rand -hex 32`) |
| `COOKIE_SECURE` | `false` | No | Set `true` only when serving strictly over HTTPS; keep `false` for HTTP LAN access |
| `DATA_DIR` | `/data` (`./data` local) | No | Persistent directory for locally cached recipe images |
| `PUID` | `99` | No | Unraid container user ID (`nobody = 99`) |
| `PGID` | `100` | No | Unraid container group ID (`users = 100`) |

---

## Local Development

```bash
cp .env.example .env.local
npm install
npm run dev
```

Or run the full stack locally with Docker Compose:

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

# CleanPlate

**Self-hosted Unraid / Docker household recipe library, shared At-Home Pantry tracker, distraction-free Cook Mode, weekly meal planner, and live grocery list — backed by MariaDB and a local Ollama AI agent.**

No cloud subscriptions, no life-story recipe blog fluff, and built for both phones propped up in the kitchen and laptops on the counter.

---

## Key Features

- **Discover Recipes Tab:** Search the web for recipes with zero-config DuckDuckGo HTML fallback or an optional self-hosted SearXNG instance (`SEARXNG_URL`), browse curated category shelves (*Quick Weeknight Meals*, *Gluten-Free Favorites*, *Allergy-Friendly Meals*, *Easy Desserts*), trigger **Use My Pantry** recipe discovery, detect already-saved recipes, and send any result straight into **Import & Preview**.
- **Hybrid Local Recipe Import:** Paste any recipe blog link, YouTube/TikTok/Instagram video link, or raw text. CleanPlate tries deterministic `JSON-LD` parsing first, uses bundled `yt-dlp` to grab video descriptions & auto-captions locally, and uses your local **Ollama** model (`qwen2.5:3b`) with constrained JSON Schema outputs to strip fluff into structured ingredients & steps.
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
  - `SEARXNG_URL=` *(optional: point to a self-hosted SearXNG container for Discover web search; leave blank to use DuckDuckGo HTML)*
  - `SESSION_SECRET=<generate with: openssl rand -hex 32>`
  - `PUID=99`, `PGID=100`

CleanPlate automatically waits for MariaDB and runs Drizzle migrations on container startup—no manual SQL required.

> **HTTPS Note for Screen Wake Lock & PWA Install:** Mobile browsers require **HTTPS** (or `localhost`) to enable the Screen Wake Lock API and "Add to Home Screen" PWA install. For the best kitchen experience on phones, expose CleanPlate over HTTPS via **Tailscale Serve**, **Nginx Proxy Manager**, or **Cloudflare Tunnel**, and set `COOKIE_SECURE=true`.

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
npx tsc --noEmit
npm run lint
npx vitest run
npm run build
```

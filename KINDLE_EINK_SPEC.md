# Notifyer V2 — Kindle E-Ink Destination Specification

**Status:** Approved for Planning  
**Target Codebase:** `/Users/byronbuckley_1/Dev/notifyer-cron` (branch: `feat/v2-web-push` or follow-up feature branch)  
**Target Hardware:** 6-inch Kindle Paperwhite (micro-USB, firmware `5.18.1.1.1`)  
**Primary Client:** Jailbroken Kindle + KUAL + `linkss` + `OnlineScreensaver`  
**Rendering Strategy:** On-demand typographic grayscale PNG (`1072×1448`)

---

## 1. Overview & Goal

Add an **e-ink Kindle screensaver** as a new destination in **Notifyer V2** so personal reminders, quotes, mantras, and watchwords retrieved from Microsoft OneNote automatically appear on a 6-inch Kindle Paperwhite whenever the device sleeps.

Design priorities:
- **Lowest effort & zero new AWS infrastructure:** Reuse existing AWS Lambda (Node.js 22 `arm64`), API Gateway, DynamoDB, and SSM Parameter Store. No S3 bucket and no self-hosted NAS/Docker server required.
- **Keep the Kindle usable as an e-reader:** Using `OnlineScreensaver` + `linkss` makes the latest Notifyer reminder the device's default lock-screen / screensaver while preserving weeks of battery life via deep sleep.
- **Decouple OneNote's payload shape:** Introduce a lightweight **Note Adapter** (`lib/note-adapter.js`) so `Push`, `Telegram`, and `Kindle` all consume one stable internal `NormalizedNote` contract.

---

## 2. Architecture Summary

```mermaid
flowchart LR
    EB["EventBridge Scheduler\n(Australia/Sydney)"] --> L["Lambda: app\n(handler.js)"]
    L --> ON["OneNote\n(Microsoft Graph SDK)"]
    ON --> NA["NoteAdapter\n(lib/note-adapter.js)"]
    NA --> D["Dual/Multi Dispatcher\n(lib/notify.js)"]
    D -->|"sendWithPush: true"| WP["Web Push (PWA)"]
    D -->|"sendWithTelegram: true"| TG["Telegram Channels"]
    D -->|"sendWithKindle: true"| DDB[("DynamoDB\nkey: kindle_latest_note")]
    K["Kindle Paperwhite\n(OnlineScreensaver)"] -->|"GET /api/kindle/latest.png?token=..."| API["Lambda: kindleLatestPng\n(satori + @resvg/resvg-js)"]
    API --> DDB
    API --> SSM["SSM Parameter Store\n/notifyer-kindle-token"]
```

---

## 3. Multi-Pathway Schedule Routing (`events.yml`)

Extend `messageSettings` on each schedule object in `events.yml` with an independent `sendWithKindle` boolean (default `false`):

```yaml
messageSettings:
  sendWithPush: true
  sendWithTelegram: false
  sendWithKindle: true
```

Each flag is evaluated independently inside `lib/notify.js` (`dispatchNote`), so any schedule can target one, two, or all three pathways in parallel (`Promise.all`).

---

## 4. Note Adapter Pattern (`lib/note-adapter.js`)

Introduce a single adapter responsible for normalizing raw Microsoft Graph / OneNote page responses into Notifyer's internal contract:

```js
/**
 * @typedef {Object} NormalizedNote
 * @property {string} id - Stable OneNote page ID
 * @property {string} title - Page title
 * @property {string} previewText - Plain-text gist/snippet from OneNote preview endpoint
 * @property {string} sectionName - OneNote section display name
 * @property {string} notebookName - OneNote notebook display name (if available)
 * @property {string|null} deepLinkUrl - Native onenote: client URI
 * @property {string|null} webUrl - Browser fallback URL
 * @property {string|null} contentUrl - Raw content endpoint URL for full-body fetches
 * @property {string|null} previewImageUrl - Preview thumbnail URL if present
 * @property {string} timestamp - ISO 8601 dispatch timestamp
 */
```

- All three dispatchers (`sendWithPush`, `sendWithTelegram`, `sendWithKindle`) consume `NormalizedNote` rather than reaching directly into nested Graph API fields such as `preview.previewText`, `noteLinks.oneNoteClientUrl.href`, or `preview.links.previewImageUrl.href`.
- If Microsoft Graph changes field nesting or fallback keys in the future, updates are isolated to `lib/note-adapter.js`.
- Existing unit tests must remain passing after migrating `dispatchNote` to use `NoteAdapter`.

---

## 5. State & Polling Model

- **Latest-note-wins:** Whenever a schedule with `sendWithKindle: true` executes, `lib/kindle.js` writes the latest `NormalizedNote` JSON object to DynamoDB under `key: 'kindle_latest_note'` (using the existing `db/persist.js` module).
- Each new Kindle-enabled dispatch overwrites the previous record.
- No S3 bucket is created for Phase 1 Kindle support; the PNG is rendered on-demand when the Kindle polls.

---

## 6. On-Demand Typographic PNG Endpoint (`GET /api/kindle/latest.png`)

### Route & Runtime
- **Method & Path:** `GET /api/kindle/latest.png`
- **Handler:** New HTTP API route in `handler.js` backed by `lib/kindle.js` (and registered in `serverless.yml`).
- **Response Content-Type:** `image/png`

### Rendering Engine
- Use **`satori` + `@resvg/resvg-js`** inside Lambda (Node.js 22 `arm64`) to render clean JSX/HTML-like layout specs to SVG and rasterize directly to PNG — no headless Chromium required.
- Output dimensions: **`1072×1448` portrait grayscale PNG** (native resolution for 6" Kindle Paperwhite).
- Bundle a crisp, readable open-source serif/sans-serif font file (e.g., Inter / Literata / EB Garamond subset) compatible with `satori`.

### Content & Adaptive Typography
- **Do not dump entire OneNote page bodies.** Render the OneNote gist/snippet (`NormalizedNote.previewText`) alongside `title`, `sectionName` / `notebookName`, and a localized `Australia/Sydney` timestamp.
- **Adaptive layout:**
  - **Short quotes / mantras:** Large, centered editorial typography with generous whitespace.
  - **Longer snippets:** Smaller, left-aligned body typography with clean word-wrapping and ellipsis truncation (`…`) so content never overflows the screen.
  - **Header:** Subtle uppercase notebook / section label.
  - **Footer:** Subtle dispatch date/time (e.g., `Tue 29 Dec · 08:00 AEDT`).
  - **Empty state:** If no note has been saved to DynamoDB yet, render a clean minimalist placeholder card ("Waiting for first Notifyer reminder").

### Caching (`ETag` / `304 Not Modified`)
- Compute a deterministic `ETag` from `note.id` + `note.timestamp` (or content hash).
- If the request includes a matching `If-None-Match` header, return **`304 Not Modified`** immediately without re-rendering the PNG.
- Include `Cache-Control: private, max-age=60` (or appropriate short cache header) and `ETag` on `200 OK` responses.

---

## 7. Security & Configuration

- **SSM Parameter:** Add `/notifyer-kindle-token` (`SecureString`) to AWS Systems Manager Parameter Store (`ap-southeast-2`).
- **Environment Variable:** Map `KINDLE_TOKEN` in `env.yml` (referencing SSM).
- **Request Authentication:** `GET /api/kindle/latest.png` requires a valid token supplied via either:
  - Query parameter: `?token=<secret>` (works out-of-the-box with `OnlineScreensaver`'s `IMAGE_URI`), **or**
  - HTTP header: `X-Kindle-Token: <secret>`.
- Perform a **constant-time comparison** (`crypto.timingSafeEqual`).
- Reject missing/invalid tokens with **`401 Unauthorized`**.
- Fail loudly (logging and alerting `ADMIN_TELEGRAM_CHANNEL`) if `KINDLE_TOKEN` is unconfigured in production.

---

## 8. Client Setup Summary (6" Kindle Paperwhite `5.18.1.1.1` on macOS)

1. **Prevent auto-updates:** Put the Kindle in **Airplane Mode** immediately before modding.
2. **Jailbreak:** Enter the first 8 characters of the device serial number and firmware `5.18.1.1.1` into the [KindleModding Jailbreak Wizard](https://kindlemodding.org/jailbreak-wizard.html) (WinterBreak does **not** support `5.18.1.1.1`; the wizard routes to the compatible exploit, such as SpringBreak or Sanctuary).
   - Because the older 6" Paperwhite uses **micro-USB**, it mounts as a standard USB mass-storage volume on modern macOS (no MTP tool required).
   - When copying jailbreak files on macOS, ensure hidden dotfiles/folders (e.g., `Cmd + Shift + .` in Finder or `cp` in Terminal) are transferred.
3. **Install KUAL & Screensavers Hack (`linkss`):** Follow the post-jailbreak instructions from KindleModding/MobileRead to install update blockers, KUAL, and `linkss`.
4. **Install `OnlineScreensaver`:**
   - Download [`poja1993/onlinescreensaver`](https://github.com/poja1993/onlinescreensaver) and copy it into `/Volumes/Kindle/extensions/`.
   - Edit `onlinescreensaver/bin/config.sh` (with Unix LF line endings) to set:
     ```sh
     IMAGE_URI="https://<api-id>.execute-api.ap-southeast-2.amazonaws.com/api/kindle/latest.png?token=<secret>"
     ```
   - Configure the desired wake/refresh interval so the Kindle sleeps between fetches and lasts weeks per charge.
5. **Verify on device:** Run the script manually or trigger via KUAL to confirm the rendered PNG displays crisply as the screensaver.

---

## 9. Alternatives Considered & Future Extensions

| Option | Summary | Why Deferred / Future Role |
| :--- | :--- | :--- |
| **TRMNL BYOS (`GET /api/trmnl/display`)** | Point `trmnl-koreader` / `trmnl-kindle` at a tiny Notifyer V2 JSON wrapper returning the `latest.png` URL + `refresh_rate` ($0). Note: no access to TRMNL's 1,500+ cloud plugins, and full self-hosted BYOS (`byos_hanami`/`byos_laravel`) will not run well on a Synology DS120j (512 MB RAM, no Docker). | Can be added later as a tiny wrapper endpoint reusing the exact same `latest.png` renderer. |
| **TRMNL BYOD ($50 one-time)** | One-time perpetual license per device giving access to TRMNL Cloud, HTML-to-e-ink rendering, Private Plugin webhook API, and 1,500+ community widgets (weather, calendar, etc.). | Out of scope for Phase 1; can be added later as a JSON webhook dispatcher if multi-widget rotation is desired. |
| **Generative AI Posters** | Call an image-generation model (e.g., Gemini) to create high-contrast e-ink posters for visual notebooks and cache them in S3 or back on the OneNote page (`Notes.ReadWrite`). | Deferred to keep initial implementation fast, free, and OneNote read-only (`Notes.Read`). |
| **Rotating Daily Queue** | Persist all Kindle notes fired today and cycle through them on each poll. | Deferred in favor of simpler latest-note-wins behavior. |

---

## 10. Implementation Checklist & Verification Plan

### Code Changes (in `/Users/byronbuckley_1/Dev/notifyer-cron`)
- [ ] Add `lib/note-adapter.js` exporting `normalizeNote(...)` producing `NormalizedNote`.
- [ ] Refactor `lib/notify.js` to accept `NormalizedNote` and evaluate `sendWithKindle` alongside `sendWithPush` and `sendWithTelegram`.
- [ ] Add `lib/kindle.js` handling DynamoDB save/load (`kindle_latest_note`), token validation (`timingSafeEqual`), `ETag`/`304` logic, and `satori` + `@resvg/resvg-js` PNG rendering (`1072×1448`).
- [ ] Add `GET /api/kindle/latest.png` handler to `handler.js` and route to `serverless.yml`.
- [ ] Add `KINDLE_TOKEN` SSM reference to `env.yml` and update `DEPLOY.md`, `README.md`, and `CHANGELOG.md`.
- [ ] Add `sendWithKindle: true` to desired personal schedules in `events.yml`.

### Tests & Verification
- [ ] **Unit tests (`note-adapter.js`):** Verify mapping of complete OneNote responses, missing optional links/images, and fallback URLs.
- [ ] **Unit tests (`lib/kindle.js`):** Verify adaptive typography mode selection (short quote vs. long snippet vs. empty state), valid PNG magic bytes/dimensions (`1072×1448`), constant-time token check (`401` on missing/bad token, `200` on `?token=` and `X-Kindle-Token`), and `ETag`/`304 Not Modified` handling.
- [ ] **Unit tests (`lib/notify.js`):** Verify multi-pathway combinations (`sendWithPush`, `sendWithTelegram`, `sendWithKindle` individually and together).
- [ ] **Deploy & E2E check:**
  - Create `/notifyer-kindle-token` in SSM (`ap-southeast-2`).
  - `npx serverless package --stage prod` and `npm run deploy`.
  - Verify `curl -i "https://<api>/api/kindle/latest.png"` returns `401`.
  - Verify `curl -sS -D - -o /tmp/kindle-test.png "https://<api>/api/kindle/latest.png?token=<secret>"` returns `200`, `image/png`, and an `ETag`.
  - Verify re-requesting with `If-None-Match: <etag>` returns `304`.
  - Open `/tmp/kindle-test.png` visually on macOS and confirm readability on the Kindle via `OnlineScreensaver`.

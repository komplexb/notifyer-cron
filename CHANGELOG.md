# Changelog

All notable changes to **Notifyer** (`notifyer-cron`) are documented in this file.
Format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [2.0.0] - 2026-11-01 (Branch: `feat/v2-web-push`)

### Where We Left Off & Next Actions
- **Status**: Phase 1 implementation and test suite complete (9 suites, 56 tests passing).
- **Full Step-by-Step Instructions**: See **[DEPLOY.md](./DEPLOY.md)** for copy-paste AWS CLI commands, Entra setup, and E2E verification steps.
- **Blocked on Human Setup (Before `npm run deploy`)**:
  1. Create 4 parameters in **AWS Systems Manager (SSM) Parameter Store** (`ap-southeast-2`):
     - `/notifyer-vapid-public-key` (`String`)
     - `/notifyer-vapid-private-key` (`SecureString`)
     - `/notifyer-vapid-subject` (`SecureString`, e.g. `mailto:you@domain.com` or PWA `https://` URL)
     - `/notifyer-oauth-redirect-uri` (`String`, e.g. `https://<api-id>.execute-api.ap-southeast-2.amazonaws.com/auth/callback`)
  2. Add the `/auth/callback` Redirect URI under **Mobile and desktop applications (Public client)** in the [Microsoft Entra Portal](https://entra.microsoft.com).
  3. Run `npx serverless login` (one-time Serverless v4 CLI authentication), then `npm run deploy`.

### Added
- **Web Push & Native OneNote Deep-Linking (`lib/push.js`, `pwa/`)**:
  - Added `lib/push.js` using `web-push` (VAPID) to broadcast notifications containing `oneNoteClientUrl` (`onenote:...`) and fallback `oneNoteWebUrl` to all subscribed devices.
  - Automatic pruning of stale/uninstalled browser subscriptions (`404`/`410` responses) from DynamoDB.
  - Added lightweight Progressive Web App (`pwa/index.html`, `pwa/app.js`, `pwa/sw.js`, `pwa/manifest.json`) with Service Worker `notificationclick` handler that opens the native Microsoft OneNote app directly.
  - Extracted original Notifyer icons from the Electron app into `pwa/icons/` (`icon-512.png`, `icon-192.png`, `badge-72.png`).
  - Added mobile "Add to Home Screen" prompt and desktop enrollment nudge banner.
- **OAuth2 Authorization Code + PKCE Flow (`lib/auth.js`, `handler.js`)**:
  - Added `GET /auth/login` and `GET /auth/callback` HTTP API endpoints using MSAL Node (`CryptoProvider().generatePkceCodes()`, `getAuthCodeUrl()`, `acquireTokenByCode()`) with PKCE state persisted in DynamoDB.
  - Preserved legacy Device Code flow (`deviceLogin`) as fallback.
- **Device Subscription & Test HTTP Endpoints (`handler.js`, `serverless.yml`)**:
  - `GET /api/vapid-public-key` — Returns VAPID public key for browser `pushManager.subscribe()`.
  - `GET | POST | DELETE /api/subscriptions` — Manages multi-device Web Push subscriptions in DynamoDB (`key: 'push_subscriptions'`).
  - `POST /api/test-push` — Sends an immediate test Web Push reminder with a OneNote deep-link.
- **Dual Dispatch Engine (`lib/notify.js`)**:
  - Added `notify.dispatchNote(note, messageSettings)` supporting `sendWithPush` (personal reminders), `sendWithTelegram` (shared channels like `@PnBCoupleSkills` and `@nyammingz`), or both simultaneously (`Promise.all`).
- **Fail-Loud SSM Configuration & Telegram Admin Alerting (`lib/push.js`, `handler.js`)**:
  - Missing `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, or `VAPID_SUBJECT` throws a descriptive error and alerts `ADMIN_TELEGRAM_CHANNEL` (`@notifyer_quotes_dev`).

### Changed
- **EventBridge Scheduler with `Australia/Sydney` Timezone (`events.yml`)**:
  - Migrated all 26 cron schedules in `events.yml` from legacy UTC CloudWatch Rules to **Amazon EventBridge Scheduler** (`method: scheduler`, `timezone: Australia/Sydney`) so schedules automatically adjust for Australian Daylight Saving Time (AEST/AEDT).
  - Updated personal schedules (`Mantras`, `Daily Watchword`, `Quotes`, `Affirmations`, ` Mental Clarity`, `Coding`, etc.) to `sendWithPush: true, sendWithTelegram: false`.
  - Preserved shared channels (`@PnBCoupleSkills` and `@nyammingz` recipes) on `sendWithTelegram: true, sendWithPush: false`.
- **Runtime & Framework Modernization (`package.json`, `serverless.yml`, `db/persist.js`)**:
  - Upgraded to **Node.js 22.x** (`arm64` Graviton2) and **Serverless Framework v4** with native `esbuild` bundling (replaced `serverless-webpack` and `webpack.config.js`).
  - Migrated `db/persist.js` from AWS SDK v2 (`aws-sdk`) to modular **AWS SDK v3** (`@aws-sdk/client-dynamodb` + `@aws-sdk/lib-dynamodb`).
  - Updated `AGENTS.md` (consolidated from `CLAUDE.md`) and `README.md` with current architecture and commands.

### Removed
- **Legacy Pushbullet Integration (`lib/notify.js`, `env.yml`)**:
  - Removed `push()` / `withPush` Pushbullet dispatcher and `PUSHBULLET_ACCESS_TOKEN` / `PUSHBULLET_PUSH` environment variables so `sendWithPush` exclusively means PWA Web Push.
- Removed hardcoded personal email fallback from `env.yml` and `lib/push.js`.

---

## [1.2.0] - 2025-09-02

### Changed
- Migrated OneNote integration (`lib/onenote.js`, `lib/graph-onenote-service.js`, `lib/graph-client.js`, `lib/graph-auth-provider.js`) from direct `superagent` REST calls to the official Microsoft Graph SDK (`@microsoft/microsoft-graph-client`).
- Added deterministic day-of-year seeding (`getDayOfYear`) for sequential note selection.
- Added image extraction, size validation, and photo delivery to Telegram (`lib/notify.js`).

---

## [1.0.0] - 2023-04-10

### Added
- Initial AWS Serverless (`nodejs16.x`) cron application retrieving notes from Microsoft OneNote and dispatching to Telegram channels and Pushbullet.

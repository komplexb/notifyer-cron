# AGENTS.md

This file provides guidance to AI coding agents (Claude Code, Antigravity, Cursor, Kiro, etc.) when working in the **Notifyer V2** (`notifyer-cron`) repository.

## Keeping Track of Changes (`CHANGELOG.md`, `README.md` & `DEPLOY.md`)

- The project owner visits this repository infrequently.
- **Always update `CHANGELOG.md`** whenever features, infrastructure, or configurations change, including the **"Where We Left Off & Next Actions"** block at the top so sessions can resume in seconds.
- Keep the Mermaid architecture diagram and SSM Parameter Store reference table in `README.md` in sync with any architectural changes.
- **Keep `DEPLOY.md` up to date** whenever new SSM parameters, provider settings (AWS / Microsoft Entra / Telegram), bootstrap steps, or E2E verification commands are added so the project can be stood up from scratch on a new machine by either the human or an agent.

## Development Commands

- `npm test` — Run Jest unit and E2E test suites
- `npm run dev` — Run app locally in watch mode using test data from `eventData.json`
- `npm run app` — Run cron handler locally once with `eventData.json`
- `npm run offline` — Start `serverless-offline` on port 4500
- `npm run refresh` — Test MSAL refresh token functionality
- `npx serverless package --stage prod` — Validate and package the Serverless v4 CloudFormation template locally
- `npm run deploy` — Deploy to production AWS environment (`ap-southeast-2`)
- `npm run logs` — Tail production Lambda logs

## High-Level Architecture

Notifyer V2 is a serverless personal reminder and inspiration engine that retrieves notes from **Microsoft OneNote** on timezone-aware schedules (`Australia/Sydney`) and dispatches them via:
1. **Web Push (`lib/push.js` + `pwa/`)** — Personal reminders on mobile and desktop that deep-link directly into the native Microsoft OneNote app (`onenote:` URI scheme).
2. **Telegram (`lib/notify.js`)** — Shared channels (`@PnBCoupleSkills`, `@nyammingz`) and admin error alerts (`@notifyer_quotes_dev`).

### Core Components

- **`handler.js`** — Lambda entrypoints for both scheduled EventBridge triggers (`app`) and HTTP API routes (`authLogin`, `authCallback`, `vapidPublicKey`, `subscriptions`, `testPush`).
- **`lib/auth.js`** — Microsoft Graph authentication using `@azure/msal-node`:
  - OAuth 2.0 Authorization Code + PKCE web flow (`getAuthLoginUrl`, `handleAuthCallback`) using MSAL's `CryptoProvider().generatePkceCodes()`, `getAuthCodeUrl()`, and `acquireTokenByCode()`.
  - Silent token refresh (`acquireTokenSilent`) with Device Code flow (`deviceLogin`) as fallback.
  - Serializes MSAL token cache and PKCE state to DynamoDB (`db/persist.js`).
- **`lib/onenote.js` & `lib/graph-onenote-service.js`** — Microsoft Graph SDK (`@microsoft/microsoft-graph-client`) integration:
  - Fetches notes from specified notebook sections (random or day-seeded sequential selection via `getDayOfYear`).
  - Tracks recently sent notes in DynamoDB to prevent repeats.
  - Extracts and downloads embedded OneNote images with size validation.
- **`lib/notify.js`** — Dual Dispatcher (`dispatchNote`):
  - Routes reminders to `sendWithPush` (Web Push), `withTelegram` (Telegram Bot API), or both based on `messageSettings`.
  - Delegates all MarkdownV2 formatting/escaping to `lib/markdown.js` while keeping `sendWithPush` completely plain-text.
- **`lib/push.js`** — Web Push broadcaster (`web-push`):
  - Validates required VAPID SSM parameters (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) and fails loudly (triggering a Telegram admin alert) if missing.
  - Broadcasts notifications with `oneNoteClientUrl` (`onenote:...`) and automatically prunes expired subscriptions (`404`/`410`) from DynamoDB.
- **`lib/markdown.js`** — OneNote HTML to Telegram MarkdownV2 formatting (`turndown`, `telegramify-markdown`, `telegram-format`):
  - Exposes `htmlToMarkdown`, `buildTelegramNoteText`, `buildTelegramPhotoCaption`, and `escapeTelegram`.
- **`db/persist.js`** — DynamoDB persistence layer using modular AWS SDK v3 (`@aws-sdk/client-dynamodb` + `@aws-sdk/lib-dynamodb`).
- **`pwa/`** — Installable Progressive Web App (`index.html`, `app.js`, `sw.js`, `manifest.json`, `icons/`).

## Tooling & Agent Guidelines

1. **Microsoft Learn MCP**: Consult the `microsoft-learn` MCP server for up-to-date MSAL and Microsoft Graph API patterns.
2. **Serverless Framework v4**: Use the installed `.claude/skills/serverless-*` agent skills (`npx serverless agent setup`) when modifying `serverless.yml`, `events.yml`, or `env.yml`.
3. **Roadmap Discipline**:
   - **Phase 1 (Current Branch `feat/v2-web-push`)**: Base Web Push + PWA + EventBridge `Australia/Sydney` + Dual Dispatch.
   - **Phase 1.1 (Separate Follow-up PR)**: Externalizing `events.yml` (`events.example.yml` + gitignored `events.yml` / GitHub Actions injection) so personal notebook/section names are not stored in git.
   - **Phase 1.5 (Separate Follow-up PR)**: GitHub Actions CI/CD pipeline.
   - **Phase 2 (Separate Follow-up PR)**: Dynamic schedule management via PWA UI + DynamoDB.

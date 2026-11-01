# Notifyer V2

A serverless personal reminder and inspiration engine that pulls notes from **Microsoft OneNote** on timezone-aware schedules and dispatches them via:
1. **Web Push (PWA)** — for personal reminders on mobile and desktop that **deep-link directly into the native Microsoft OneNote app** (`onenote:` URI scheme).
2. **Telegram Channels** — for shared channels (such as `@PnBCoupleSkills` and `@nyammingz` recipes) and admin error alerts (`@notifyer_quotes_dev`).

> Looking for what changed recently or where you left off? Check **[CHANGELOG.md](./CHANGELOG.md)**.
> Setting up on a new machine, configuring AWS SSM / Microsoft Entra, or running E2E verification? Check **[DEPLOY.md](./DEPLOY.md)**.

---

## Architecture

```mermaid
flowchart TB
  subgraph AWS["AWS Cloud (ap-southeast-2)"]
    EB["EventBridge Scheduler<br/>(timezone: Australia/Sydney)"]
    APIGW["API Gateway HTTP API<br/>(/auth/*, /api/*)"]

    subgraph Lambda["AWS Lambda (Node.js 22 • arm64)"]
      Handler["handler.js<br/>(Cron & HTTP Entrypoints)"]
      Auth["lib/auth.js<br/>(MSAL OAuth2 PKCE & Silent Refresh)"]
      OneNote["lib/onenote.js + graph-onenote-service.js<br/>(Microsoft Graph SDK)"]
      Notify["lib/notify.js<br/>(Dual Dispatcher)"]
      Push["lib/push.js<br/>(Web Push VAPID + 410 Auto-Prune)"]
    end

    DDB[("DynamoDB (notifyer-store)<br/>• MSAL token cache<br/>• PKCE auth state<br/>• push_subscriptions[]<br/>• recentNoteIds / counts")]
    SSM[("SSM Parameter Store<br/>• /notifyer-client-id<br/>• /notifyer-telegram-bot-token<br/>• /notifyer-vapid-public-key<br/>• /notifyer-vapid-private-key<br/>• /notifyer-vapid-subject")]
  end

  subgraph Microsoft["Microsoft Cloud"]
    Entra["Microsoft Entra ID<br/>(OAuth 2.0 / PKCE)"]
    Graph["Microsoft Graph API<br/>(/me/onenote/sections & pages)"]
    NativeOneNote["Native Microsoft OneNote App<br/>(iOS / Android / macOS / Windows)"]
  end

  subgraph Clients["Subscribed Destinations"]
    PWA["Notifyer V2 PWA<br/>(Service Worker sw.js)"]
    TG["Telegram Bot API<br/>(@PnBCoupleSkills, @nyammingz,<br/>@notifyer_quotes_dev)"]
  end

  EB -->|"Scheduled Event<br/>(onenoteSettings + messageSettings)"| Handler
  APIGW -->|"HTTP Requests"| Handler
  SSM -.->|"Injected at Deploy/Runtime"| Lambda
  Handler <--> DDB

  Handler --> Auth
  Auth <-->|"PKCE Code Exchange &<br/>Silent Token Refresh"| Entra
  Handler --> OneNote
  OneNote <-->|"Fetch Section Pages,<br/>Previews & Images"| Graph

  Handler --> Notify
  Notify -->|"sendWithPush: true"| Push
  Notify -->|"sendWithTelegram: true<br/>or Admin Error Alert"| TG

  Push -->|"RFC 8292 Web Push<br/>(title, body, oneNoteClientUrl)"| PWA
  PWA -->|"notificationclick →<br/>clients.openWindow('onenote:...')"| NativeOneNote
  PWA <-->|"1. Sign in (/auth/login)<br/>2. Subscribe (/api/subscriptions)"| APIGW
```

---

## Tech Stack

- **Runtime**: AWS Lambda (`nodejs22.x`, `arm64` Graviton2)
- **Framework & Bundler**: Serverless Framework v4 with native `esbuild`
- **Scheduling**: Amazon EventBridge Scheduler (`method: scheduler`, `timezone: Australia/Sydney`)
- **Database & Secrets**: Amazon DynamoDB (`@aws-sdk/lib-dynamodb` v3) & AWS Systems Manager (SSM) Parameter Store
- **Authentication & OneNote**: `@azure/msal-node` (OAuth 2.0 Authorization Code + PKCE) & `@microsoft/microsoft-graph-client`
- **Notifications**: `web-push` (VAPID Web Push) + Telegram Bot API (`superagent`, `telegram-format`)
- **Frontend**: Vanilla ES Modules Progressive Web App (`pwa/`) with Service Worker (`pwa/sw.js`)

---

## Project Structure

```text
├── handler.js                     # Lambda entrypoints (cron `app` + HTTP `/auth/*` & `/api/*`)
├── serverless.yml                 # Serverless v4 service, IAM, HTTP routes & esbuild config
├── events.yml                     # EventBridge Scheduler cron definitions (Australia/Sydney)
├── env.yml                        # Stage environment variables & SSM Parameter Store mappings
├── db/
│   └── persist.js                 # DynamoDB v3 persistence + push_subscriptions helpers
├── lib/
│   ├── auth.js                    # MSAL OAuth2 PKCE web login, silent token refresh & Device Code fallback
│   ├── onenote.js                 # Random & day-seeded sequential note selection + repeat tracking
│   ├── graph-onenote-service.js   # Microsoft Graph SDK service wrapper for OneNote APIs
│   ├── notify.js                  # Dual dispatcher (`dispatchNote`: Web Push + Telegram)
│   ├── push.js                    # VAPID Web Push broadcaster & expired subscription (404/410) pruner
│   ├── markdown.js                # OneNote HTML to Telegram MarkdownV2 converter
│   └── __tests__/                 # Jest unit & end-to-end smoke test suites
├── pwa/
│   ├── index.html                 # Installable PWA UI (Microsoft Sign-In, Device Push Subscribe, Test Push)
│   ├── app.js                     # Browser PushManager registration & install/desktop nudges
│   ├── sw.js                      # Service Worker handling `push` and `notificationclick` OneNote deep-links
│   ├── manifest.json              # Web App Manifest
│   └── icons/                     # Notifyer app icons (512px, 192px, 72px badge)
└── CHANGELOG.md                   # Chronological release history & "Where We Left Off" status
```

---

## Required AWS SSM Parameters (`ap-southeast-2`)

All secrets and configuration values are pulled from AWS Systems Manager Parameter Store via `env.yml`. Ensure these parameters exist before deploying:

| SSM Parameter Name | Type | Description |
| :--- | :--- | :--- |
| `/notifyer-client-id` | `String` | Microsoft Entra App Registration Client ID |
| `/notifyer-telegram-bot-token` | `String` | Telegram Bot Token from `@BotFather` |
| `/notifyer-vapid-public-key` | `String` | VAPID Public Key (generated via `npx web-push generate-vapid-keys`) |
| `/notifyer-vapid-private-key` | `SecureString` | VAPID Private Key |
| `/notifyer-vapid-subject` | `SecureString` | RFC 8292 contact URI (`mailto:you@domain.com` or `https://` PWA origin) |
| `/notifyer-oauth-redirect-uri` | `String` | Full callback URL (`https://<api-id>.execute-api.ap-southeast-2.amazonaws.com/auth/callback`) |

> **Fail-Loud Safety**: If any Web Push SSM variable is missing at runtime, Lambda fails fast and sends an alert message to `ADMIN_TELEGRAM_CHANNEL` (`@notifyer_quotes_dev`).

---

## Development & Deployment Commands

```bash
# Install dependencies (Node.js 22+)
npm install

# Run the full Jest test suite (9 suites, 56 tests)
npm test

# Run the cron handler locally once with eventData.json
npm run app

# Start local API Gateway + Lambda emulation on port 4500
npm run offline

# Package & validate CloudFormation template locally without deploying
npx serverless package --stage prod

# Deploy to AWS production (ap-southeast-2)
npm run deploy

# Tail production Lambda logs
npm run logs
```

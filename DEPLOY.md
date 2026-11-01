# DEPLOY.md — Machine Bootstrap, Provider Setup & End-to-End Verification

This guide walks both **humans** and **AI coding agents** through setting up **Notifyer V2** (`notifyer-cron`) from scratch on a new machine, configuring **AWS SSM Parameter Store** and **Microsoft Entra ID**, deploying with **Serverless Framework v4**, and verifying **End-to-End (E2E) Web Push + Native OneNote Deep-Linking**.

---

## 1. New Machine Prerequisites & Local Bootstrap

1. **Node.js 22+**:
   ```bash
   nvm install 22 && nvm use 22
   npm install
   ```
2. **AWS CLI Profile (`serverless`)**:
   Configure the `serverless` profile in `~/.aws/credentials` and `~/.aws/config` targeting region `ap-southeast-2`:
   ```bash
   aws configure --profile serverless
   ```
3. **Serverless Framework v4 Login & Agent Skills**:
   ```bash
   # One-time browser authentication for Serverless Framework v4 CLI
   npx serverless login

   # (For AI agents on a fresh clone) Ensure Serverless v4 agent skills are installed
   npx serverless agent setup
   ```
4. **Local Cache Directory**:
   ```bash
   mkdir -p tmp
   ```

---

## 2. AWS SSM Parameter Store Setup (`ap-southeast-2`)

All runtime secrets and configuration variables in [env.yml](./env.yml) are pulled from **AWS Systems Manager (SSM) Parameter Store** in `ap-southeast-2` (Standard tier is \$0/month, including KMS-encrypted `SecureString`).

> **Fail-Loud Safety**: If any Web Push VAPID parameter is missing at runtime, Lambda fails fast and sends an error alert to `ADMIN_TELEGRAM_CHANNEL` (`@notifyer_quotes_dev`).

### If Re-Creating All Parameters From Scratch
If you ever need to generate a fresh VAPID keypair:
```bash
npx web-push generate-vapid-keys
```

Run the following commands to create or update the required SSM parameters in `ap-southeast-2`:

```bash
# 1. Microsoft Entra Application (Client) ID (skip if already in SSM)
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-client-id" \
  --type "String" \
  --value "<YOUR_ENTRA_CLIENT_ID>" \
  --overwrite

# 2. Telegram Bot Token from @BotFather (skip if already in SSM)
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-telegram-bot-token" \
  --type "SecureString" \
  --value "<YOUR_TELEGRAM_BOT_TOKEN>" \
  --overwrite

# 3. VAPID Public Key
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-vapid-public-key" \
  --type "String" \
  --value "BMI8u5TS8DRpFj1o75nSigDQY9kzY1Oo5_HG3mkngnDwiTYpQdxrezYZds7hbMDsS9jg5ba-1jkvLhQBNC9br4g" \
  --overwrite

# 4. VAPID Private Key (SecureString)
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-vapid-private-key" \
  --type "SecureString" \
  --value "vWd0_9sBUvhuMToHZGiGp0shNgcecFGhzsZ4WOisUw4" \
  --overwrite

# 5. VAPID Subject (RFC 8292 contact URI: mailto:you@domain.com or https:// PWA URL)
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-vapid-subject" \
  --type "SecureString" \
  --value "mailto:<YOUR_EMAIL_ADDRESS>" \
  --overwrite

# 6. OAuth Redirect URI (start with localhost, then update with API Gateway URL after first deploy)
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-oauth-redirect-uri" \
  --type "String" \
  --value "http://localhost:4500/auth/callback" \
  --overwrite
```

Verify all 6 parameters exist in `ap-southeast-2`:

```bash
aws ssm describe-parameters \
  --profile serverless \
  --region ap-southeast-2 \
  --query "Parameters[*].[Name,Type]" \
  --output table
```

---

## 3. Deploy Backend to AWS & Record API Gateway URL

```bash
npm test
npm run deploy
```

Copy the **API Gateway HTTP API base URL** from the deploy output:
```text
endpoints:
  GET - https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/auth/login
  GET - https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/auth/callback
  GET - https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/api/vapid-public-key
  ...
```

Update `/notifyer-oauth-redirect-uri` with the production callback URL and redeploy:

```bash
aws ssm put-parameter \
  --profile serverless \
  --region ap-southeast-2 \
  --name "/notifyer-oauth-redirect-uri" \
  --type "String" \
  --value "https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/auth/callback" \
  --overwrite

npm run deploy
```

---

## 4. Microsoft Entra ID App Registration Setup

1. Open [Microsoft Entra Admin Center — App Registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) and select your **Notifyer** app.
2. Go to **Manage** → **Authentication**.
3. Under **Mobile and desktop applications** (*Public client / native* — required because MSAL uses `PublicClientApplication` with OAuth2 + PKCE and no client secret), add both Redirect URIs:
   - `https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/auth/callback` (Production API Gateway)
   - `http://localhost:4500/auth/callback` (Local `npm run offline` testing)
4. Under **Advanced settings**, ensure **Allow public client flows** is set to **Yes**.
5. Under **Manage** → **API permissions**, ensure Microsoft Graph Delegated permissions include:
   - `Notes.Read`
   - `Notes.ReadWrite`
   - `offline_access`
6. Click **Save**.

---

## 5. End-to-End (E2E) Verification Checklist

### 5A. Serve the PWA Client
Service Workers and `PushManager` require `http://localhost` or `https://`:
```bash
npx serve pwa -l 3000
```
Open **`http://localhost:3000`** in Chrome, Edge, or Safari.

### 5B. Step-by-Step Smoke Tests
1. **Configure API Endpoint**:
   - Paste `https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com` into the **Backend API Endpoint** field at the top of the PWA.
   - Verify VAPID key retrieval:
     ```bash
     curl -i https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/api/vapid-public-key
     ```
2. **Microsoft Account OAuth2 + PKCE Login**:
   - Click **Sign in with Microsoft** in the PWA and complete the Microsoft sign-in prompt.
   - Confirm redirect back to the PWA with badge **`1. Microsoft Account ✓`** active and MSAL token cache stored in DynamoDB (`notifyer-store`, `key = 'cache'`).
3. **Subscribe Device to Web Push**:
   - Click **Subscribe This Device** and grant browser notification permission.
   - Confirm badge **`2. Device Push Notifications ✓`** turns green and verify the subscription in DynamoDB:
     ```bash
     curl https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/api/subscriptions
     ```
4. **Immediate Test Push & Native OneNote Deep-Link**:
   - Click **Send Test Reminder** (or `curl -X POST https://<YOUR_API_ID>.execute-api.ap-southeast-2.amazonaws.com/api/test-push`).
   - Confirm an OS push notification arrives titled **`🧘🏾‍♀️ #TestReminder • Notifyer V2 Connected`** with the Notifyer icon.
   - **Click the notification** and confirm it launches the **native Microsoft OneNote app** via `onenote:`.
5. **Real OneNote Section Dispatch (Cron Handler Smoke Test)**:
   ```bash
   AWS_PROFILE=serverless npm run app
   ```
   - Confirm Lambda refreshes the MSAL token from DynamoDB, fetches a real note from your OneNote section configured in [eventData.json](./eventData.json), and pushes it to your device.
   - Click the notification to verify it opens that specific OneNote page in native OneNote.
6. **Mobile Enrollment (iOS / Android)**:
   - Expose the PWA over HTTPS (`npx cloudflared tunnel --url http://localhost:3000`) or deploy `pwa/` to static HTTPS hosting.
   - Open on mobile, tap **Add Notifyer to Home Screen**, and tap **Subscribe This Device**.
   - Confirm the **💻 Subscribed on mobile!** banner appears nudging desktop enrollment.

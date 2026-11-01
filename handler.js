const {
  hasValidToken,
  refreshToken,
  deviceLogin,
  getAuthLoginUrl,
  handleAuthCallback,
} = require("./lib/auth");
const { getNote } = require("./lib/onenote");
const notify = require("./lib/notify");
const localStorage = require("./lib/store");
const { promises: fs } = require("fs");
const db = require("./db/persist");
const { snakeCase } = require("snake-case");

const jsonResponse = (statusCode, bodyObj) => ({
  statusCode,
  headers: {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  },
  body: JSON.stringify(bodyObj),
});

/**
 * Lambda functions have ephemeral storage on the server in /tmp.
 * Seed the MSAL Key Cache and localStorage with the latest from the database
 */
async function initCache(sectionHandle) {
  try {
    // populate cache with db contents
    let cacheData;
    try {
      cacheData = await db.getItem("cache");
    } catch (error) {
      // Cache not found in DB, will start fresh
      cacheData = null;
    }

    // Handle corrupted cache data (object instead of string)
    if (
      cacheData &&
      typeof cacheData === "object" &&
      Object.keys(cacheData).length === 0
    ) {
      await db.setItem("cache", null); // Clear the corrupted cache
      cacheData = null;
    }

    if (cacheData && typeof cacheData === "string" && cacheData.trim()) {
      // Validate that we have proper MSAL cache structure
      try {
        const parsed = JSON.parse(cacheData);
        if (parsed.Account && parsed.RefreshToken && parsed.AccessToken) {
          const path = require("path");
          const cachePath = path.resolve(process.env.CACHE_PATH);
          await fs.writeFile(cachePath, cacheData);
        }
      } catch (parseError) {
        // Cache data is not valid JSON, will start fresh
      }
    }

    // populate local storage with login contents
    // coerced to json
    localStorage.initStore();

    try {
      const onenote = await db.getItem("onenote", true);
      if (onenote) {
        localStorage.setItem("onenote", onenote);
      }
    } catch (error) {
      // OneNote data not found or corrupted, will be recreated on next auth
    }

    if (sectionHandle) {
      try {
        const count = await db.getItem(`${sectionHandle}_section_count`);
        localStorage.setItem(`${sectionHandle}_section_count`, count);
      } catch (error) {
        // Section count not found, will start from 0
      }

      try {
        const lastPage = await db.getItem(`${sectionHandle}_last_page`);
        localStorage.setItem(`${sectionHandle}_last_page`, lastPage);
      } catch (error) {
        // Last page not found, will start fresh
      }

      try {
        const recent = (await db.getItem(`recent_${sectionHandle}`, true)) || [];
        // Ensure recent is always an array
        const recentArray = Array.isArray(recent) ? recent : [];
        localStorage.setItem(`recent_${sectionHandle}`, recentArray);
      } catch (error) {
        // Recent data not found, will start with empty array
        localStorage.setItem(`recent_${sectionHandle}`, []);
      }
    }
  } catch (err) {
    console.error("Error initializing cache", err);
    throw err;
  }
}

const app = async (event) => {
  let { onenoteSettings, messageSettings } = event;

  onenoteSettings = {
    sectionHandle: snakeCase(onenoteSettings.sectionName),
    isSequential: false,
    ...onenoteSettings,
  };

  const resp = await initCache(onenoteSettings.sectionHandle)
    .then(() => refreshToken())
    .then((tokenResponse) => {
      if (!tokenResponse || !hasValidToken()) {
        throw new Error("Token refresh failed - device login required");
      }
      return tokenResponse;
    })
    .then(() => getNote(onenoteSettings))
    .then((note) => {
      if (typeof note === "undefined") {
        throw new Error("Note is undefined");
      }
      return notify.dispatchNote(note, messageSettings);
    })
    .catch(async (err) => {
      console.error("App: Check Logs", err);
      const errorMessage = err.errorMessage || err.message || String(err);

      if (err.message === "Token refresh failed - device login required") {
        try {
          await deviceLogin();
        } catch (loginErr) {
          const loginErrorMsg =
            loginErr.errorMessage || loginErr.message || String(loginErr);
          await notify.sendNoteToTelegram(
            `Device login failed: ${loginErrorMsg}`,
            process.env.ADMIN_TELEGRAM_CHANNEL,
            null,
            true
          );
        }
      } else {
        await notify.sendNoteToTelegram(
          errorMessage,
          process.env.ADMIN_TELEGRAM_CHANNEL,
          null,
          true
        );
      }

      return {
        status: 400,
        title: "Error",
        body: errorMessage,
      };
    });

  return {
    status: resp.status,
    title: resp.title,
    body: resp.body,
  };
};

/**
 * HTTP GET /auth/login
 * Returns or redirects to the Microsoft Entra OAuth2 + PKCE authorization URL.
 */
const authLogin = async (event) => {
  try {
    const query = event.queryStringParameters || {};
    const authUrl = await getAuthLoginUrl(query.redirectUri, query.returnTo);

    if (query.mode === "json") {
      return jsonResponse(200, { authUrl });
    }

    return {
      statusCode: 302,
      headers: {
        Location: authUrl,
        "Access-Control-Allow-Origin": "*",
      },
      body: "",
    };
  } catch (err) {
    console.error("authLogin error:", err);
    return jsonResponse(500, { error: err.message });
  }
};

/**
 * HTTP GET /auth/callback
 * Exchanges the authorization code for tokens and persists the MSAL cache to DynamoDB.
 */
const authCallback = async (event) => {
  try {
    await initCache();
    const query = event.queryStringParameters || {};
    if (query.error) {
      return jsonResponse(400, {
        error: query.error,
        description: query.error_description,
      });
    }

    const code = query.code;
    if (!code) {
      return jsonResponse(400, { error: "Missing authorization code" });
    }

    const tokenResult = await handleAuthCallback(code, query.redirectUri);
    const accountEmail =
      tokenResult.account && tokenResult.account.username
        ? tokenResult.account.username
        : "Connected";

    const returnTo = query.returnTo || query.state || tokenResult.returnTo;
    if (returnTo) {
      const separator = returnTo.includes("?") ? "&" : "?";
      return {
        statusCode: 302,
        headers: {
          Location: `${returnTo}${separator}auth=success&account=${encodeURIComponent(accountEmail)}`,
        },
        body: "",
      };
    }

    return jsonResponse(200, {
      authenticated: true,
      account: accountEmail,
      expiresOn: tokenResult.expiresOn,
    });
  } catch (err) {
    console.error("authCallback error:", err);
    return jsonResponse(500, { error: err.message });
  }
};

/**
 * HTTP GET /api/vapid-public-key
 * Exposes the VAPID public key for the PWA pushManager.subscribe() call.
 */
const vapidPublicKey = async () => {
  try {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    if (!publicKey) {
      throw new Error(
        "Missing required SSM/env configuration: VAPID_PUBLIC_KEY (/notifyer-vapid-public-key)"
      );
    }
    return jsonResponse(200, { publicKey });
  } catch (err) {
    console.error("vapidPublicKey error:", err);
    await notify
      .sendNoteToTelegram(
        `Web Push Error: ${err.message}`,
        process.env.ADMIN_TELEGRAM_CHANNEL,
        null,
        true
      )
      .catch(() => {});
    return jsonResponse(500, { error: err.message });
  }
};

/**
 * HTTP GET/POST/DELETE /api/subscriptions
 * Manages multi-device Web Push subscriptions in DynamoDB.
 */
const subscriptions = async (event) => {
  try {
    const method =
      (event.requestContext &&
        event.requestContext.http &&
        event.requestContext.http.method) ||
      event.httpMethod ||
      "GET";

    if (method === "GET") {
      const subs = await db.getSubscriptions();
      return jsonResponse(200, { count: subs.length, subscriptions: subs });
    }

    const body = event.body ? JSON.parse(event.body) : {};

    if (method === "POST") {
      const updated = await db.addSubscription(body);
      return jsonResponse(201, {
        status: "subscribed",
        count: updated.length,
      });
    }

    if (method === "DELETE") {
      const remaining = await db.removeSubscription(body.endpoint);
      return jsonResponse(200, {
        status: "unsubscribed",
        count: remaining.length,
      });
    }

    return jsonResponse(405, { error: `Method ${method} not allowed` });
  } catch (err) {
    console.error("subscriptions error:", err);
    return jsonResponse(400, { error: err.message });
  }
};

/**
 * HTTP POST /api/test-push
 * Sends an immediate test Web Push notification with a sample OneNote deep-link.
 */
const testPush = async () => {
  try {
    const sampleNote = {
      title: "Notifyer V2 Connected",
      noteLinks: {
        oneNoteClientUrl: { href: "onenote:https://d.docs.live.net/" },
        oneNoteWebUrl: { href: "https://www.onenote.com/notebooks" },
      },
      preview: {
        previewText:
          "Tap this notification to test launching the native Microsoft OneNote app!",
      },
    };

    const result = await notify.sendWithPush(sampleNote, {
      titlePrefix: "🧘🏾‍♀️ #TestReminder",
    });

    return jsonResponse(200, result);
  } catch (err) {
    console.error("testPush error:", err);
    await notify
      .sendNoteToTelegram(
        `Test Push Error: ${err.message}`,
        process.env.ADMIN_TELEGRAM_CHANNEL,
        null,
        true
      )
      .catch(() => {});
    return jsonResponse(500, { error: err.message });
  }
};

module.exports = {
  app,
  authLogin,
  authCallback,
  vapidPublicKey,
  subscriptions,
  testPush,
};

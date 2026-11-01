const msal = require('@azure/msal-node') // Microsoft Authentication Library for Node
const localStorage = require('./store')
const db = require('../db/persist')
const notify = require('./notify')
const { promises: fs } = require('fs')

// Constants
const TOKEN_BUFFER_TIME_MS = 5 * 60 * 1000; // 5 minutes buffer time
const MIN_CACHE_SIZE = 10; // Minimum cache size to consider valid

const msalConfig = {
  scopes: ['user.read', 'notes.read', 'offline_access'], // ensure offline_access is included
  auth: {
    clientId: process.env.NOTIFYER_CLIENT_ID,
    authority: process.env.MS_GRAPH_AUTHORITY
  }
}

/**
 * Provides token cache serialization and persistence.
 */
function cachePlugin () {
  const path = require('path');
  
  const beforeCacheAccess = async cacheContext => {
    try {
      const cachePath = path.resolve(process.env.CACHE_PATH);
      const cacheData = await fs.readFile(cachePath, 'utf-8');
      
      if (cacheData && cacheData.trim()) {
        // Validate that we have proper MSAL cache structure
        try {
          const parsed = JSON.parse(cacheData);
          if (parsed.Account && parsed.RefreshToken && parsed.AccessToken) {
            cacheContext.tokenCache.deserialize(cacheData);
          }
        } catch (parseError) {
          // Let MSAL start with its default empty structure
        }
      }
    } catch (error) {
      // Cache will start empty if file doesn't exist - this is normal for first run
    }
  }

  const afterCacheAccess = async cacheContext => {
    if (cacheContext.cacheHasChanged) {
      try {
        const cachePath = path.resolve(process.env.CACHE_PATH);
        const serializedCache = cacheContext.tokenCache.serialize();
        
        // Validate the serialized cache before saving
        if (serializedCache && serializedCache.length > MIN_CACHE_SIZE) {
          try {
            const parsed = JSON.parse(serializedCache);
            if (parsed.Account && parsed.RefreshToken) {
              // Write to local file system
              await fs.writeFile(cachePath, serializedCache);
              
              // Persist to DynamoDB
              await db.setItem('cache', serializedCache);
            }
          } catch (parseError) {
            // Skip invalid cache
          }
        }
      } catch (error) {
        console.error('Error persisting cache:', error);
        throw error;
      }
    }
  }

  return {
    cachePlugin: {
      beforeCacheAccess,
      afterCacheAccess
    }
  }
}

/**
 * The Microsoft identity platform supports the device authorization grant,
 * which allows users to sign in to input-constrained devices such as a smart TV, IoT device, console apps, daemon, or printer.
 * To enable this flow, the device has the user visit a webpage in their browser on another device to sign in.
 * Once the user signs in, the device is able to get access tokens and refresh tokens as needed.
 *
 * This method is perfect for a event driven serverless app that runs with no user interaction once initialized.
 *
 * {@link https://docs.microsoft.com/en-us/azure/active-directory/develop/v2-oauth2-device-code}
 */
function createMsalClient () {
  return new msal.PublicClientApplication({
    auth: msalConfig.auth,
    cache: cachePlugin()
  })
}

function deviceLogin (reason = 'Authentication required') {
  const pca = createMsalClient()

  // Create contextual messages based on the reason
  const getContextualMessage = (reason) => {
    const messages = {
      'tokens_expired': '⏰ Your authentication tokens have expired and need to be renewed.',
      'no_tokens_found': '🔍 No valid authentication tokens found in cache.',
      'invalid_tokens': '❌ Current authentication tokens are invalid or corrupted.',
      'no_account_found': '👤 No authenticated account found in the system.',
      'cache_corrupted': '💾 Authentication cache is corrupted and needs to be rebuilt.',
      'first_time_setup': '🆕 First time setup - authentication required.',
      'refresh_failed': '🔄 Token refresh failed - re-authentication needed.',
      'unknown_error': '⚠️ Authentication error occurred - re-authentication needed.'
    };
    
    return messages[reason] || messages['unknown_error'];
  };

  const deviceCodeRequest = {
    deviceCodeCallback: async response => {
      const contextMessage = getContextualMessage(reason);
      const alertText = `🔐 Device Login Required\n\n${contextMessage}\n\n${response.message}\n\n⏰ Code expires in ${Math.round(response.expiresIn/60)} minutes`;

      if (typeof notify.sendWithPush === 'function') {
        notify.sendWithPush(
          {
            title: '🔐 Notifyer Re-Authentication Required',
            body: response.message,
            noteLinks: {
              oneNoteClientUrl: { href: response.verificationUri || 'https://microsoft.com/devicelogin' },
              oneNoteWebUrl: { href: response.verificationUri || 'https://microsoft.com/devicelogin' }
            }
          },
          { titlePrefix: '#AuthAlert' }
        ).catch(err => console.warn('Re-auth push alert failed:', err.message));
      }

      return notify.sendNoteToTelegram(
        alertText,
        process.env.DEFAULT_TELEGRAM_CHANNEL, 
        null, 
        true
      );
    },
    scopes: msalConfig.scopes
  }

  return pca
    .acquireTokenByDeviceCode(deviceCodeRequest)
    .then(async response => {
      // Store the response with timestamp
      const tokenData = { datestamp: Date.now(), ...response };
      localStorage.setItem('onenote', tokenData, true);
      
      // Cache will be automatically persisted by afterCacheAccess callback
      return response;
    })
    .catch(error => {
      if (error.errorCode === 'expired_token') {
        throw new Error(`Device code expired after timeout. User must complete authentication within the time limit.`);
      } else if (error.code === 'ECONNREFUSED') {
        throw new Error('Network connectivity issue during device login');
      } else if (error.errorCode === 'authorization_declined') {
        throw new Error('User declined the device login authorization');
      }
      
      throw error; // Re-throw other errors for the caller to handle
    });
}

/**
 * Exchange the authorization code for an access token [and refresh token].
 * Access_tokens are short lived, and you must refresh them after they expire to continue accessing resources.
 *
 * {@link https://docs.microsoft.com/en-us/azure/active-directory/develop/v2-oauth2-auth-code-flow#refresh-the-access-token}
 *
 * {@link https://github.com/AzureAD/microsoft-authentication-library-for-js/blob/dev/lib/msal-common/docs/request.md#refresh-token-flow}
 *
 * @returns {Promise}
 */
async function refreshToken() {
  let account;
  try {
    const onenoteData = localStorage.getItem('onenote');
    if (onenoteData) {
      account = onenoteData.account;
    }
  } catch (error) {
    return deviceLogin('cache_corrupted');
  }

  if (!account) {
    return deviceLogin('no_account_found');
  }

  // Create MSAL instance with cache plugin - let MSAL handle cache loading
  const pca = new msal.PublicClientApplication({
    auth: msalConfig.auth,
    cache: cachePlugin()
  });

  try {
    // Get all accounts from MSAL cache instead of using localStorage account
    const accounts = await pca.getTokenCache().getAllAccounts();
    
    if (accounts.length === 0) {
      return deviceLogin('no_account_found');
    }
    
    // Find matching account or use the first one
    let msalAccount = accounts[0];
    if (account && account.homeAccountId) {
      const matchingAccount = accounts.find(acc => acc.homeAccountId === account.homeAccountId);
      if (matchingAccount) {
        msalAccount = matchingAccount;
      }
    }
    
    // Use MSAL's built-in silent token acquisition
    const silentRequest = {
      account: msalAccount,
      scopes: msalConfig.scopes
    };

    const response = await pca.acquireTokenSilent(silentRequest);
    const tokenData = { datestamp: Date.now(), ...response };
    localStorage.setItem('onenote', tokenData, true);
    
    // Cache will be automatically persisted by afterCacheAccess callback
    return response;
  } catch (error) {
    // Handle different MSAL error codes that should trigger device login
    const errorReasonMap = {
      'invalid_grant': 'invalid_tokens',
      'interaction_required': 'tokens_expired',
      'no_tokens_found': 'no_tokens_found',
      'no_account_found': 'no_account_found',
      'no_cached_refresh_token': 'no_tokens_found',
      'refresh_token_expired': 'tokens_expired'
    };
    
    // Check for specific error codes
    if (errorReasonMap[error.errorCode]) {
      return deviceLogin(errorReasonMap[error.errorCode]);
    }
    
    // Check for specific error messages
    if (error.message?.includes('No refresh token found') || 
        error.message?.includes('Please sign-in')) {
      return deviceLogin('no_tokens_found');
    }
    
    // For other errors, still try device login as fallback
    return deviceLogin('unknown_error');
  }
}


/**
 * MS Graph API calls are central to the functionality of the service.
 * Ensure there is a valid access token to ensure successful API calls.
 */
function hasValidToken () {
  const onenoteData = localStorage.getItem('onenote');
  
  if (!onenoteData) {
    return false;
  }

  // Check if we have valid expiration dates
  if (!onenoteData.extExpiresOn || !onenoteData.expiresOn) {
    return false;
  }

  const extExpiresOn = Date.parse(onenoteData.extExpiresOn);
  const expiresOn = Date.parse(onenoteData.expiresOn);
  
  // Check if dates are valid
  if (isNaN(extExpiresOn) || isNaN(expiresOn)) {
    return false;
  }

  const now = Date.now();
  const isValid = now <= extExpiresOn - TOKEN_BUFFER_TIME_MS;
  
  return isValid;
}

/**
 * Generate OAuth2 Authorization Code login URL with PKCE.
 * Stores the codeVerifier and returnTo in DynamoDB so stateless Lambda callback can exchange the code.
 *
 * @param {string} [customRedirectUri] Optional redirect URI override
 * @param {string} [returnTo] Optional frontend URL to redirect back to after login
 * @returns {Promise<string>} Microsoft authorization URL
 */
async function getAuthLoginUrl (customRedirectUri, returnTo) {
  const redirectUri = customRedirectUri || process.env.OAUTH_REDIRECT_URI
  const pca = createMsalClient()

  const cryptoProvider = new msal.CryptoProvider()
  const { verifier, challenge } = await cryptoProvider.generatePkceCodes()

  await db.setItem(
    'pkceVerifier',
    JSON.stringify({ verifier, redirectUri, ...(returnTo ? { returnTo } : {}) })
  )

  const authCodeUrlParameters = {
    scopes: msalConfig.scopes,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    prompt: 'select_account',
    ...(returnTo ? { state: returnTo } : {})
  }

  return pca.getAuthCodeUrl(authCodeUrlParameters)
}

/**
 * Exchange authorization code from web callback for access & refresh tokens.
 * Automatically persists MSAL cache to DynamoDB via cachePlugin and updates 'onenote' metadata.
 *
 * @param {string} code Authorization code from query params
 * @param {string} [customRedirectUri] Optional redirect URI fallback
 * @returns {Promise<Object>} MSAL AuthenticationResult & returnTo URL
 */
async function handleAuthCallback (code, customRedirectUri) {
  if (!code) {
    throw new Error('Missing authorization code')
  }

  const pkceData = await db.getItem('pkceVerifier', true)
  const verifier = pkceData && pkceData.verifier
  const redirectUri = (pkceData && pkceData.redirectUri) || customRedirectUri || process.env.OAUTH_REDIRECT_URI

  const pca = createMsalClient()

  const tokenRequest = {
    code,
    scopes: msalConfig.scopes,
    redirectUri,
    ...(verifier ? { codeVerifier: verifier } : {})
  }

  const response = await pca.acquireTokenByCode(tokenRequest)
  const tokenData = { datestamp: Date.now(), ...response }
  localStorage.setItem('onenote', tokenData, true)

  if (pkceData && pkceData.returnTo) {
    return { ...response, returnTo: pkceData.returnTo }
  }

  return response
}

module.exports = {
  refreshToken,
  deviceLogin,
  hasValidToken,
  getAuthLoginUrl,
  handleAuthCallback
}

const auth = require('../auth')
const db = require('../../db/persist')
const localStorage = require('../store')

const mockGetAuthCodeUrl = jest.fn()
const mockAcquireTokenByCode = jest.fn()
const mockGeneratePkceCodes = jest.fn()

jest.mock('@azure/msal-node', () => {
  return {
    PublicClientApplication: jest.fn().mockImplementation(() => ({
      getAuthCodeUrl: (...args) => mockGetAuthCodeUrl(...args),
      acquireTokenByCode: (...args) => mockAcquireTokenByCode(...args),
      acquireTokenSilent: jest.fn(),
      acquireTokenByDeviceCode: jest.fn(),
      getTokenCache: jest.fn(() => ({
        getAllAccounts: jest.fn().mockResolvedValue([])
      }))
    })),
    CryptoProvider: jest.fn().mockImplementation(() => ({
      generatePkceCodes: (...args) => mockGeneratePkceCodes(...args)
    }))
  }
})

jest.mock('../../db/persist', () => ({
  getItem: jest.fn(),
  setItem: jest.fn()
}))

jest.mock('../store', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  initStore: jest.fn()
}))

describe('lib/auth.js - Web OAuth2 Authorization Code Flow with PKCE', () => {
  beforeEach(() => {
    process.env.NOTIFYER_CLIENT_ID = 'client-123'
    process.env.MS_GRAPH_AUTHORITY = 'https://login.microsoftonline.com/common'
    process.env.OAUTH_REDIRECT_URI = 'https://example.com/auth/callback'
    jest.clearAllMocks()
  })

  test('getAuthLoginUrl generates PKCE codes, stores verifier in DynamoDB, and returns auth URL', async () => {
    mockGeneratePkceCodes.mockResolvedValueOnce({
      verifier: 'test-verifier-123',
      challenge: 'test-challenge-456'
    })
    mockGetAuthCodeUrl.mockResolvedValueOnce('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?code_challenge=test-challenge-456')

    const url = await auth.getAuthLoginUrl('https://custom.redirect/auth/callback')

    expect(mockGeneratePkceCodes).toHaveBeenCalledTimes(1)
    expect(db.setItem).toHaveBeenCalledWith(
      'pkceVerifier',
      JSON.stringify({
        verifier: 'test-verifier-123',
        redirectUri: 'https://custom.redirect/auth/callback'
      })
    )
    expect(mockGetAuthCodeUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        scopes: ['user.read', 'notes.read', 'offline_access'],
        redirectUri: 'https://custom.redirect/auth/callback',
        codeChallenge: 'test-challenge-456',
        codeChallengeMethod: 'S256'
      })
    )
    expect(url).toContain('code_challenge=test-challenge-456')
  })

  test('handleAuthCallback exchanges authorization code with PKCE verifier and stores token metadata', async () => {
    db.getItem.mockResolvedValueOnce({
      verifier: 'test-verifier-123',
      redirectUri: 'https://custom.redirect/auth/callback'
    })

    const mockTokenResponse = {
      accessToken: 'access-xyz',
      account: { homeAccountId: 'acc-1', username: 'user@example.com' },
      expiresOn: new Date(Date.now() + 3600 * 1000).toISOString(),
      extExpiresOn: new Date(Date.now() + 7200 * 1000).toISOString()
    }
    mockAcquireTokenByCode.mockResolvedValueOnce(mockTokenResponse)

    const result = await auth.handleAuthCallback('auth-code-999')

    expect(db.getItem).toHaveBeenCalledWith('pkceVerifier', true)
    expect(mockAcquireTokenByCode).toHaveBeenCalledWith({
      code: 'auth-code-999',
      scopes: ['user.read', 'notes.read', 'offline_access'],
      redirectUri: 'https://custom.redirect/auth/callback',
      codeVerifier: 'test-verifier-123'
    })
    expect(localStorage.setItem).toHaveBeenCalledWith(
      'onenote',
      expect.objectContaining({
        accessToken: 'access-xyz'
      }),
      true
    )
    expect(result).toEqual(mockTokenResponse)
  })
})

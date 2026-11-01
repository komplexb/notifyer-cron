const handler = require('../../handler')
const db = require('../../db/persist')
const auth = require('../auth')
const onenote = require('../onenote')
const notify = require('../notify')

jest.mock('../../db/persist', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  getSubscriptions: jest.fn(),
  addSubscription: jest.fn(),
  removeSubscription: jest.fn()
}))

jest.mock('../auth', () => ({
  refreshToken: jest.fn(),
  hasValidToken: jest.fn(),
  deviceLogin: jest.fn(),
  getAuthLoginUrl: jest.fn(),
  handleAuthCallback: jest.fn()
}))

jest.mock('../onenote', () => ({
  getNote: jest.fn()
}))

jest.mock('../notify', () => ({
  dispatchNote: jest.fn(),
  sendWithPush: jest.fn(),
  sendNoteToTelegram: jest.fn()
}))

jest.mock('../store', () => ({
  initStore: jest.fn(),
  setItem: jest.fn(),
  getItem: jest.fn()
}))

describe('Ticket 07: End-to-End Handler Smoke & Stage Verification', () => {
  beforeEach(() => {
    process.env.VAPID_PUBLIC_KEY = 'BMI8u5TS8DRpFj1o75nSigDQY9kzY1Oo5_HG3mkngnDwiTYpQdxrezYZds7hbMDsS9jg5ba-1jkvLhQBNC9br4g'
    process.env.ADMIN_TELEGRAM_CHANNEL = '@notifyer_quotes_dev'
    jest.clearAllMocks()
  })

  test('GET /api/vapid-public-key returns the configured VAPID public key', async () => {
    const res = await handler.vapidPublicKey()
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual({
      publicKey: 'BMI8u5TS8DRpFj1o75nSigDQY9kzY1Oo5_HG3mkngnDwiTYpQdxrezYZds7hbMDsS9jg5ba-1jkvLhQBNC9br4g'
    })
  })

  test('POST /api/subscriptions registers a new device subscription', async () => {
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', keys: { p256dh: 'k', auth: 'a' } }
    db.addSubscription.mockResolvedValueOnce([sub])

    const res = await handler.subscriptions({
      httpMethod: 'POST',
      body: JSON.stringify(sub)
    })

    expect(res.statusCode).toBe(201)
    expect(JSON.parse(res.body)).toEqual({ status: 'subscribed', count: 1 })
  })

  test('GET /auth/login redirects to Microsoft OAuth URL', async () => {
    auth.getAuthLoginUrl.mockResolvedValueOnce('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=123')

    const res = await handler.authLogin({ queryStringParameters: {} })
    expect(res.statusCode).toBe(302)
    expect(res.headers.Location).toContain('login.microsoftonline.com')
  })

  test('GET /auth/callback exchanges code and returns authenticated account', async () => {
    auth.handleAuthCallback.mockResolvedValueOnce({
      account: { username: 'byron@example.com' },
      expiresOn: '2026-12-01T00:00:00Z'
    })

    const res = await handler.authCallback({
      queryStringParameters: { code: 'valid-auth-code' }
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual({
      authenticated: true,
      account: 'byron@example.com',
      expiresOn: '2026-12-01T00:00:00Z'
    })
  })

  test('Cron handler (app) refreshes token, fetches note, and invokes dispatchNote', async () => {
    auth.refreshToken.mockResolvedValueOnce({ accessToken: 'tok' })
    auth.hasValidToken.mockReturnValueOnce(true)
    const mockNote = {
      title: 'Daily Mantra',
      preview: { previewText: 'Stay grounded.' },
      noteLinks: {
        oneNoteClientUrl: { href: 'onenote:https://d.docs.live.net/123' },
        oneNoteWebUrl: { href: 'https://onedrive.live.com/123' }
      }
    }
    onenote.getNote.mockResolvedValueOnce(mockNote)
    notify.dispatchNote.mockResolvedValueOnce({
      status: 200,
      title: 'Daily Mantra',
      body: 'Stay grounded.'
    })

    const event = {
      onenoteSettings: {
        notebookName: '2nd Brain',
        sectionName: 'Mantras',
        isSequential: true
      },
      messageSettings: {
        sendWithPush: true,
        sendWithTelegram: false,
        titlePrefix: '#mantras'
      }
    }

    const res = await handler.app(event)
    expect(res.status).toBe(200)
    expect(res.title).toBe('Daily Mantra')
    expect(notify.dispatchNote).toHaveBeenCalledWith(mockNote, event.messageSettings)
  })

  test('Cron handler alerts ADMIN_TELEGRAM_CHANNEL via Telegram when SSM/env configuration fails', async () => {
    auth.refreshToken.mockResolvedValueOnce({ accessToken: 'tok' })
    auth.hasValidToken.mockReturnValueOnce(true)
    onenote.getNote.mockResolvedValueOnce({
      title: 'Daily Mantra',
      preview: { previewText: 'Stay grounded.' },
      noteLinks: {}
    })
    notify.dispatchNote.mockRejectedValueOnce(
      new Error('Missing required Web Push SSM/env configuration: VAPID_SUBJECT')
    )
    notify.sendNoteToTelegram.mockResolvedValueOnce({ ok: true })

    await handler.app({
      onenoteSettings: { notebookName: '2nd Brain', sectionName: 'Mantras' },
      messageSettings: { sendWithPush: true, sendWithTelegram: false, titlePrefix: '#mantras' }
    })

    expect(notify.sendNoteToTelegram).toHaveBeenCalledWith(
      expect.stringContaining('Missing required Web Push SSM/env configuration: VAPID_SUBJECT'),
      '@notifyer_quotes_dev',
      null,
      true
    )
  })
})

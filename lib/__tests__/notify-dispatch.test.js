const push = require('../push')
const notify = require('../notify')
const db = require('../../db/persist')
const webpush = require('web-push')

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn()
}))

jest.mock('../../db/persist', () => ({
  getSubscriptions: jest.fn(),
  removeSubscription: jest.fn()
}))

jest.mock('../onenote', () => ({
  getNoteContents: jest.fn().mockResolvedValue({ content: '<div><p>Sample note body</p></div>' }),
  extractFirstImage: jest.fn().mockReturnValue(null),
  downloadImage: jest.fn()
}))

jest.mock('superagent', () => ({
  get: jest.fn(() => ({
    send: jest.fn().mockResolvedValue({ ok: true })
  })),
  post: jest.fn(() => ({
    field: jest.fn().mockReturnThis(),
    attach: jest.fn().mockReturnThis(),
    timeout: jest.fn().mockResolvedValue({ ok: true })
  }))
}))

describe('Ticket 05: Web Push & Dual Dispatch Engine (sendWithPush & withTelegram)', () => {
  const sampleNote = {
    title: 'Remember to Breathe',
    url: 'https://graph.microsoft.com/v1.0/me/onenote/pages/123/content',
    noteLinks: {
      oneNoteClientUrl: { href: 'onenote:https://d.docs.live.net/abc/page-1' },
      oneNoteWebUrl: { href: 'https://onedrive.live.com/redir?page=1' }
    },
    preview: {
      previewText: 'Taking 5 minutes today to pause will renew your mental energy.',
      links: {}
    }
  }

  beforeEach(() => {
    process.env.ONENOTE_CLIENT = 'Client'
    process.env.VAPID_PUBLIC_KEY = 'pub-key-123'
    process.env.VAPID_PRIVATE_KEY = 'priv-key-456'
    process.env.VAPID_SUBJECT = 'mailto:test@example.com'
    process.env.TELEGRAM_URL = 'https://api.telegram.org/bot{NotifyerBotToken}'
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token-xyz'
    process.env.DEFAULT_TELEGRAM_CHANNEL = '@notifyer_quotes_dev'
    jest.clearAllMocks()
  })

  describe('lib/push.js - Web Push Broadcast & Auto-Pruning', () => {
    test('sendWithPush sends notification with oneNoteClientUrl and oneNoteWebUrl to all subscribed devices', async () => {
      const sub1 = { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh: 'k1', auth: 'a1' } }
      const sub2 = { endpoint: 'https://fcm.googleapis.com/fcm/send/2', keys: { p256dh: 'k2', auth: 'a2' } }
      db.getSubscriptions.mockResolvedValueOnce([sub1, sub2])
      webpush.sendNotification.mockResolvedValue({ statusCode: 201 })

      const res = await push.sendWithPush(sampleNote, { titlePrefix: '#mantras' })

      expect(webpush.setVapidDetails).toHaveBeenCalledWith(
        'mailto:test@example.com',
        'pub-key-123',
        'priv-key-456'
      )
      expect(webpush.sendNotification).toHaveBeenCalledTimes(2)

      const payloadSent = JSON.parse(webpush.sendNotification.mock.calls[0][1])
      expect(payloadSent.title).toBe('#mantras • Remember to Breathe')
      expect(payloadSent.body).toBe('Taking 5 minutes today to pause will renew your mental energy.')
      expect(payloadSent.data).toEqual({
        url: 'onenote:https://d.docs.live.net/abc/page-1',
        webUrl: 'https://onedrive.live.com/redir?page=1'
      })
      expect(res.status).toBe(200)
      expect(res.sentCount).toBe(2)
    })

    test('sendWithPush automatically prunes expired subscriptions returning 410 or 404', async () => {
      const activeSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/active', keys: {} }
      const staleSub = { endpoint: 'https://fcm.googleapis.com/fcm/send/stale-410', keys: {} }
      db.getSubscriptions.mockResolvedValueOnce([activeSub, staleSub])

      webpush.sendNotification
        .mockResolvedValueOnce({ statusCode: 201 })
        .mockRejectedValueOnce({ statusCode: 410, message: 'Gone' })

      const res = await push.sendWithPush(sampleNote, { titlePrefix: '#qotd' })

      expect(db.removeSubscription).toHaveBeenCalledWith('https://fcm.googleapis.com/fcm/send/stale-410')
      expect(res.sentCount).toBe(1)
      expect(res.prunedCount).toBe(1)
    })

    test('configureVapid throws when VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, or VAPID_SUBJECT is missing from SSM/env', async () => {
      delete process.env.VAPID_SUBJECT
      await expect(push.sendWithPush(sampleNote, { titlePrefix: '#mantras' })).rejects.toThrow(
        /Missing required Web Push SSM\/env configuration: VAPID_SUBJECT/
      )
    })
  })

  describe('lib/notify.js - dispatchNote Regression Matrix', () => {
    const superagent = require('superagent')

    test('Personal schedule (sendWithPush: true, sendWithTelegram: false) dispatches ONLY to Web Push', async () => {
      db.getSubscriptions.mockResolvedValueOnce([
        { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: {} }
      ])
      webpush.sendNotification.mockResolvedValueOnce({ statusCode: 201 })

      const result = await notify.dispatchNote(sampleNote, {
        sendWithPush: true,
        sendWithTelegram: false,
        titlePrefix: '#mantras'
      })

      expect(webpush.sendNotification).toHaveBeenCalledTimes(1)
      expect(superagent.get).not.toHaveBeenCalled()
      expect(result.status).toBe(200)
    })

    test('Shared schedule (sendWithPush: false, sendWithTelegram: true) dispatches ONLY to Telegram', async () => {
      const result = await notify.dispatchNote(sampleNote, {
        sendWithPush: false,
        sendWithTelegram: true,
        channelHandle: '@nyammingz',
        titlePrefix: '#Brekkie'
      })

      expect(webpush.sendNotification).not.toHaveBeenCalled()
      expect(superagent.get).toHaveBeenCalledTimes(1)
      expect(result.status).toBe(200)
    })

    test('Dual schedule (sendWithPush: true, sendWithTelegram: true) dispatches to BOTH Web Push and Telegram', async () => {
      db.getSubscriptions.mockResolvedValueOnce([
        { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: {} }
      ])
      webpush.sendNotification.mockResolvedValueOnce({ statusCode: 201 })

      const result = await notify.dispatchNote(sampleNote, {
        sendWithPush: true,
        sendWithTelegram: true,
        channelHandle: '@PnBCoupleSkills',
        titlePrefix: '#CoupleSkills'
      })

      expect(webpush.sendNotification).toHaveBeenCalledTimes(1)
      expect(superagent.get).toHaveBeenCalledTimes(1)
      expect(result.status).toBe(200)
    })
  })
})

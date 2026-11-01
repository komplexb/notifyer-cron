const db = require('../../db/persist')

// Mock AWS SDK v3 DynamoDB DocumentClient
const mockSend = jest.fn()
jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({}))
}))
jest.mock('@aws-sdk/lib-dynamodb', () => {
  return {
    DynamoDBDocumentClient: {
      from: jest.fn(() => ({
        send: (...args) => mockSend(...args)
      }))
    },
    GetCommand: jest.fn((params) => ({ type: 'GetCommand', params })),
    UpdateCommand: jest.fn((params) => ({ type: 'UpdateCommand', params }))
  }
})

describe('db/persist.js - DynamoDB v3 & Multi-Device Push Subscriptions', () => {
  beforeEach(() => {
    process.env.DYNAMODB_TABLE = 'notifyer'
    process.env.DEFAULT_USER = 'test-user'
    process.env.REGION = 'ap-southeast-2'
    mockSend.mockReset()
  })

  describe('getItem and setItem', () => {
    test('getItem returns raw or parsed value when attribute exists', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { cache: '{"token":"abc"}' }
      })
      const parsed = await db.getItem('cache', true)
      expect(parsed).toEqual({ token: 'abc' })
    })

    test('getItem returns null when item does not exist', async () => {
      mockSend.mockResolvedValueOnce({})
      const val = await db.getItem('cache')
      expect(val).toBeNull()
    })

    test('setItem sends UpdateCommand for the given attribute', async () => {
      mockSend.mockResolvedValueOnce({ Attributes: {} })
      await db.setItem('cache', '{"token":"xyz"}')
      expect(mockSend).toHaveBeenCalledTimes(1)
      const cmd = mockSend.mock.calls[0][0]
      expect(cmd.type).toBe('UpdateCommand')
      expect(cmd.params.TableName).toBe('notifyer')
      expect(cmd.params.Key).toEqual({ user: 'test-user' })
    })
  })

  describe('Push Subscription Management', () => {
    const sub1 = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      keys: { p256dh: 'key1', auth: 'auth1' },
      userAgent: 'Edge Android'
    }
    const sub2 = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-2',
      keys: { p256dh: 'key2', auth: 'auth2' },
      userAgent: 'Chrome Mac'
    }

    test('getSubscriptions returns empty array when none stored', async () => {
      mockSend.mockResolvedValueOnce({ Item: {} })
      const subs = await db.getSubscriptions()
      expect(subs).toEqual([])
    })

    test('addSubscription appends a new device subscription and deduplicates by endpoint', async () => {
      // First call to getSubscriptions returns [sub1]
      mockSend.mockResolvedValueOnce({
        Item: { pushSubscriptions: JSON.stringify([sub1]) }
      })
      // Second call is UpdateCommand
      mockSend.mockResolvedValueOnce({})

      const updated = await db.addSubscription(sub2)
      expect(updated).toHaveLength(2)
      expect(updated[0].endpoint).toBe(sub1.endpoint)
      expect(updated[1].endpoint).toBe(sub2.endpoint)
    })

    test('addSubscription updates existing subscription if endpoint matches', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { pushSubscriptions: JSON.stringify([sub1]) }
      })
      mockSend.mockResolvedValueOnce({})

      const updatedSub1 = { ...sub1, keys: { p256dh: 'new-key', auth: 'new-auth' } }
      const updated = await db.addSubscription(updatedSub1)
      expect(updated).toHaveLength(1)
      expect(updated[0].keys.p256dh).toBe('new-key')
    })

    test('removeSubscription filters out the matching endpoint', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { pushSubscriptions: JSON.stringify([sub1, sub2]) }
      })
      mockSend.mockResolvedValueOnce({})

      const remaining = await db.removeSubscription(sub1.endpoint)
      expect(remaining).toHaveLength(1)
      expect(remaining[0].endpoint).toBe(sub2.endpoint)
    })
  })
})

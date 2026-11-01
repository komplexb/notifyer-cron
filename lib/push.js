const webpush = require('web-push')
const db = require('../db/persist')

function configureVapid() {
  const publicKey = process.env.VAPID_PUBLIC_KEY
  const privateKey = process.env.VAPID_PRIVATE_KEY
  const subject = process.env.VAPID_SUBJECT

  const missing = []
  if (!publicKey) missing.push('VAPID_PUBLIC_KEY (/notifyer-vapid-public-key)')
  if (!privateKey) missing.push('VAPID_PRIVATE_KEY (/notifyer-vapid-private-key)')
  if (!subject) missing.push('VAPID_SUBJECT (/notifyer-vapid-subject)')

  if (missing.length > 0) {
    throw new Error(`Missing required Web Push SSM/env configuration: ${missing.join(', ')}`)
  }

  webpush.setVapidDetails(subject, publicKey, privateKey)
}

/**
 * Broadcast a note reminder via Web Push to all subscribed devices.
 * Automatically prunes subscriptions that return HTTP 410 or 404.
 *
 * @param {Object} note Note object with title, noteLinks, and preview
 * @param {Object} messageSettings Settings containing titlePrefix
 * @returns {Promise<Object>} Dispatch summary
 */
async function sendWithPush(note, messageSettings = {}) {
  configureVapid()

  const { titlePrefix = '' } = messageSettings
  const title = titlePrefix ? `${titlePrefix} • ${note.title}` : note.title
  const body = (note.preview && note.preview.previewText) || note.body || ''
  const clientUrl =
    note.noteLinks &&
    note.noteLinks.oneNoteClientUrl &&
    note.noteLinks.oneNoteClientUrl.href
  const webUrl =
    note.noteLinks &&
    note.noteLinks.oneNoteWebUrl &&
    note.noteLinks.oneNoteWebUrl.href

  const payload = JSON.stringify({
    title,
    body,
    tag: titlePrefix || 'notifyer-reminder',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    data: {
      url: clientUrl || webUrl,
      webUrl: webUrl || clientUrl
    }
  })

  const subscriptions = await db.getSubscriptions()
  let sentCount = 0
  let prunedCount = 0

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, payload)
        sentCount += 1
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          await db.removeSubscription(sub.endpoint)
          prunedCount += 1
        } else {
          console.error('Web Push delivery error:', err.message || err)
        }
      }
    })
  )

  return {
    status: 200,
    title: note.title,
    body,
    sentCount,
    prunedCount
  }
}

module.exports = {
  sendWithPush,
  configureVapid
}

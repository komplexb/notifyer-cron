/* eslint-env serviceworker */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

/**
 * Handle incoming Web Push events and display system notification.
 * Works in background on Edge Android & desktop browsers even when browser is closed.
 */
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Notifyer Reminder',
    body: 'Tap to open your note in Microsoft OneNote.',
    icon: '/icons/icon-192.svg',
    badge: '/icons/icon-192.svg',
    data: {}
  }

  if (event.data) {
    try {
      const parsed = event.data.json()
      payload = { ...payload, ...parsed }
    } catch (e) {
      payload.body = event.data.text()
    }
  }

  const options = {
    body: payload.body,
    tag: payload.tag || 'notifyer-reminder',
    icon: payload.icon || '/icons/icon-192.svg',
    badge: payload.badge || '/icons/icon-192.svg',
    data: payload.data || {},
    requireInteraction: false
  }

  event.waitUntil(self.registration.showNotification(payload.title, options))
})

/**
 * Handle notification tap:
 * Launches native OneNote app via `oneNoteClientUrl` (`onenote:https://...`),
 * falling back to `oneNoteWebUrl` if client URL is absent.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const data = event.notification.data || {}
  const targetUrl = data.url || data.webUrl

  if (targetUrl) {
    event.waitUntil(self.clients.openWindow(targetUrl))
  }
})

/* global window, document, navigator, fetch, localStorage, URLSearchParams */

/**
 * Convert a base64 URL-safe VAPID public key string into a Uint8Array
 * as required by PushManager.subscribe({ applicationServerKey }).
 */
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

export function isMobileUserAgent(ua = '') {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
}

function initApp() {
  if (typeof document === 'undefined') return

  const apiInput = document.getElementById('api-base')
  const authBadge = document.getElementById('auth-badge')
  const pushBadge = document.getElementById('push-badge')
  const btnLogin = document.getElementById('btn-login')
  const btnSubscribe = document.getElementById('btn-subscribe')
  const btnTest = document.getElementById('btn-test')
  const installBanner = document.getElementById('install-banner')
  const btnInstall = document.getElementById('btn-install')
  const desktopNudge = document.getElementById('desktop-nudge')
  const statusLog = document.getElementById('status-log')

  const savedApi = localStorage.getItem('notifyer_api_base') || window.location.origin
  apiInput.value = savedApi
  apiInput.addEventListener('change', () => {
    localStorage.setItem('notifyer_api_base', apiInput.value.replace(/\/$/, ''))
  })

  const getApiBase = () => (apiInput.value || window.location.origin).replace(/\/$/, '')
  const setStatus = (msg) => {
    statusLog.textContent = msg
  }

  // Check URL query params for OAuth callback completion
  const params = new URLSearchParams(window.location.search)
  if (params.get('auth') === 'success') {
    const account = params.get('account') || 'Connected'
    localStorage.setItem('notifyer_account', account)
  }

  const savedAccount = localStorage.getItem('notifyer_account')
  if (savedAccount) {
    authBadge.textContent = `1. Microsoft: ${savedAccount}`
    authBadge.classList.add('active')
  }

  // Capture beforeinstallprompt for "Add to Home Screen" on mobile
  let deferredInstallPrompt = null
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferredInstallPrompt = e
    installBanner.classList.add('visible')
  })

  btnInstall.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return
    deferredInstallPrompt.prompt()
    await deferredInstallPrompt.userChoice
    deferredInstallPrompt = null
    installBanner.classList.remove('visible')
  })

  // Step 1: Microsoft OAuth Login
  btnLogin.addEventListener('click', () => {
    const base = getApiBase()
    localStorage.setItem('notifyer_api_base', base)
    const returnTo = encodeURIComponent(window.location.origin + window.location.pathname)
    window.location.href = `${base}/auth/login?returnTo=${returnTo}`
  })

  // Step 2: Subscribe to Web Push
  btnSubscribe.addEventListener('click', async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        setStatus('Web Push is not supported in this browser.')
        return
      }

      setStatus('Registering Service Worker...')
      const registration = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready

      setStatus('Fetching VAPID public key...')
      const base = getApiBase()
      const keyRes = await fetch(`${base}/api/vapid-public-key`)
      const { publicKey } = await keyRes.json()

      if (!publicKey) {
        throw new Error('Server returned an empty VAPID public key')
      }

      setStatus('Requesting notification permission...')
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      })

      setStatus('Saving device subscription...')
      const subPayload = {
        ...subscription.toJSON(),
        userAgent: navigator.userAgent
      }

      const saveRes = await fetch(`${base}/api/subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subPayload)
      })

      if (!saveRes.ok) {
        throw new Error(`Failed to register subscription (${saveRes.status})`)
      }

      pushBadge.textContent = '2. Device Subscribed ✓'
      pushBadge.classList.add('active')
      btnTest.disabled = false
      setStatus('Subscribed! You will now receive scheduled OneNote reminders.')

      if (isMobileUserAgent(navigator.userAgent)) {
        desktopNudge.classList.add('visible')
      }
    } catch (err) {
      setStatus(`Subscription error: ${err.message}`)
    }
  })

  // Test Push Notification
  btnTest.addEventListener('click', async () => {
    try {
      setStatus('Sending test reminder...')
      const base = getApiBase()
      const res = await fetch(`${base}/api/test-push`, { method: 'POST' })
      const data = await res.json()
      setStatus(`Test reminder sent to ${data.sentCount || 1} device(s)! Tap the notification to open OneNote.`)
    } catch (err) {
      setStatus(`Test push error: ${err.message}`)
    }
  })
}

if (typeof window !== 'undefined') {
  initApp()
}

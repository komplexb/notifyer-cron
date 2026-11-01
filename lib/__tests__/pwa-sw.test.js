const fs = require('fs')
const path = require('path')

describe('Ticket 06: PWA Manifest, Service Worker Deep Linking & Mobile Nudge', () => {
  test('pwa/manifest.json is valid and specifies standalone display and icons', () => {
    const manifestPath = path.resolve(__dirname, '../../pwa/manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

    expect(manifest.name).toBe('Notifyer V2')
    expect(manifest.display).toBe('standalone')
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2)
  })

  test('pwa/sw.js handles push and notificationclick events with oneNoteClientUrl deep-link', () => {
    const swPath = path.resolve(__dirname, '../../pwa/sw.js')
    const swCode = fs.readFileSync(swPath, 'utf8')

    const listeners = {}
    const mockOpenWindow = jest.fn().mockResolvedValue(undefined)
    const mockShowNotification = jest.fn().mockResolvedValue(undefined)

    const selfMock = {
      skipWaiting: jest.fn(),
      clients: {
        claim: jest.fn(),
        openWindow: mockOpenWindow
      },
      registration: {
        showNotification: mockShowNotification
      },
      addEventListener: (event, fn) => {
        listeners[event] = fn
      }
    }

    // Evaluate sw.js against selfMock
    const runSw = new Function('self', swCode)
    runSw(selfMock)

    expect(typeof listeners.push).toBe('function')
    expect(typeof listeners.notificationclick).toBe('function')

    // Simulate push event
    let waitPromise
    listeners.push({
      data: {
        json: () => ({
          title: '#mantras • Stay Present',
          body: 'Focus on the current breath.',
          data: {
            url: 'onenote:https://d.docs.live.net/abc/page',
            webUrl: 'https://onedrive.live.com/redir?page=1'
          }
        })
      },
      waitUntil: (p) => {
        waitPromise = p
      }
    })

    expect(mockShowNotification).toHaveBeenCalledWith(
      '#mantras • Stay Present',
      expect.objectContaining({
        body: 'Focus on the current breath.',
        data: {
          url: 'onenote:https://d.docs.live.net/abc/page',
          webUrl: 'https://onedrive.live.com/redir?page=1'
        }
      })
    )
    expect(waitPromise).toBeDefined()

    // Simulate notificationclick event -> should open oneNoteClientUrl first
    const closeMock = jest.fn()
    listeners.notificationclick({
      notification: {
        close: closeMock,
        data: {
          url: 'onenote:https://d.docs.live.net/abc/page',
          webUrl: 'https://onedrive.live.com/redir?page=1'
        }
      },
      waitUntil: (p) => {
        waitPromise = p
      }
    })

    expect(closeMock).toHaveBeenCalledTimes(1)
    expect(mockOpenWindow).toHaveBeenCalledWith('onenote:https://d.docs.live.net/abc/page')
  })

  test('pwa/sw.js falls back to webUrl if oneNoteClientUrl is absent', () => {
    const swPath = path.resolve(__dirname, '../../pwa/sw.js')
    const swCode = fs.readFileSync(swPath, 'utf8')

    const listeners = {}
    const mockOpenWindow = jest.fn().mockResolvedValue(undefined)
    const selfMock = {
      skipWaiting: jest.fn(),
      clients: { claim: jest.fn(), openWindow: mockOpenWindow },
      registration: { showNotification: jest.fn() },
      addEventListener: (event, fn) => {
        listeners[event] = fn
      }
    }

    const runSw = new Function('self', swCode)
    runSw(selfMock)

    listeners.notificationclick({
      notification: {
        close: jest.fn(),
        data: {
          url: '',
          webUrl: 'https://onedrive.live.com/redir?page=fallback'
        }
      },
      waitUntil: jest.fn()
    })

    expect(mockOpenWindow).toHaveBeenCalledWith('https://onedrive.live.com/redir?page=fallback')
  })
})

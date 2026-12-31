// A separate Chrome tab owns its own documents. Only a user-selected
// address comes back to the room. No shared cookies or automatic sharing.
let pendingPage = null,
  browserShares
const googleHome = 'https://www.google.com/'
function installedAndroid() {
  return !apk && /Android/i.test(navigator.userAgent) && matchMedia('(display-mode: standalone)').matches
}

function openChrome(url = googleHome) {
  if (apk) {
    commands = commands.filter((c) => !c.startsWith('C'))
    commands.push('C' + url)
    return
  }
  const link = document.createElement('a')
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.click()
}
function chromeUnavailable() {
  if (apk && !media && document.body.classList.contains('browsing')) {
    navigate(googleHome)
    toast('Chrome unavailable. Using the built-in browser.')
  }
}
function beginBrowsing() {
  if (pendingPage) {
    newTab()
    return reviewPage()
  }
  if (apk) return navigate(googleHome)
  newTab()
}
function reviewPage() {
  if (!pendingPage || media || dialog.open || !online) return
  const page = pendingPage
  modal(
    'Open ' + new URL(page).hostname + '?',
    'Preview this address in Vave. Your friend won’t see it until you choose to share.',
    'Open page',
    () => {
      if (media || page !== pendingPage || !session) return
      pendingPage = null
      navigate(page)
    },
  )
  const address = document.createElement('p')
  address.className = 'reviewAddress'
  address.textContent = page
  $('details').append(address)
  dialog.addEventListener(
    'close',
    () => {
      if (pendingPage === page) pendingPage = null
    },
    { once: true },
  )
}
function receiveBrowserLink(value) {
  if (apk && netflixLink(value)) return window.vaveNetflixShare(value)
  const page = usableSource(value)
  if (!page || isNetflixSite(page) || new URL(page).origin === location.origin)
    return toast('Choose a public HTTPS website or video link.')
  pendingPage = page
  if (online && !media && !dialog.open) reviewPage()
  else toast('Link received. Tap Chrome in your room to review it.')
}
function initBrowser() {
  $('chrome').onclick = beginBrowsing
  $('useAndroid').onclick = requestAndroidBrowser
  $('browseWeb').onclick = () => {
    if (apk) return navigate(googleHome)
    $('url').focus()
    hint('Enter an HTTPS website or video address above, or use Search videos.')
  }
  $('searchClips').onclick = () => {
    const term = $('url').value.trim()
    if (!term) {
      $('url').focus()
      return hint('Enter a search term above, then tap Search videos.')
    }
    searchVideos(term)
  }
  $('siteHome').onclick = () => newTab()
  $('browserTip').textContent = apk
    ? 'Browse right inside Vave. Play any video and tap Share video, or choose from detected Videos.'
    : navigator.mediaDevices?.getDisplayMedia
      ? 'Enter a website or video address above. Sites that block embedding can still be shared with Share tab and audio.'
      : 'Enter a website or video address above. For sites that block embedding, use a public video link or the Vave Android app.'
  if (apk) return
  if ('BroadcastChannel' in window) {
    browserShares = new BroadcastChannel('vave-browser-share')
    browserShares.onmessage = ({ data }) => {
      if (data === 'reviewing' && !session && pendingPage) {
        pendingPage = null
        toast('Return to your open Vave room to review the page.')
      } else if (
        session &&
        !media &&
        document.body.classList.contains('browsing') &&
        typeof data === 'string' &&
        data.startsWith('https://')
      ) {
        receiveBrowserLink(data)
        browserShares.postMessage('reviewing')
      }
    }
  }
  if (!location.hash.startsWith('#website=')) return
  const raw = location.hash.slice(9)
  history.replaceState(null, '', location.pathname)
  try {
    const page = usableSource(decodeURIComponent(raw))
    if (!page) throw Error()
    receiveBrowserLink(page)
    if (!session) browserShares?.postMessage(page)
  } catch {
    toast('Invalid website address.')
  }
}

// The Android browser can inspect a playing HTML5 element even when the
// mobile PWA cannot inspect its cross-origin frame. Transfer just this seat
// with a one-use ticket. Neither the room token nor the page goes to chat.
let handoffRequest, handoffPage
function requestAndroidBrowser() {
  if (apk || media || !online || !sitePage || location.origin !== defaultServer) return
  handoffRequest = { id: siteRequest, page: sitePage }
  if (!send({ type: 'prepare-browser', id: siteRequest })) toast('Reconnect to your room and try again.')
}
function showAndroidLink(message) {
  const request = handoffRequest
  if (
    apk ||
    !request ||
    message.id !== request.id ||
    request.page !== sitePage ||
    media ||
    dialog.open ||
    !session ||
    !/^[\w-]{24}$/.test(message.ticket)
  )
    return
  handoffRequest = null
  modal(
    'Continue in Vave for Android?',
    'Requires Vave APK 0.12 or newer. The app will ask before moving your room and chat. The page opens privately so you can play it and tap Share video. This link expires in one minute.',
    'Stay here',
  )
  const link = document.createElement('a')
  link.id = 'androidBrowserLink'
  link.className = 'primary'
  link.textContent = 'Open Vave Android'
  link.href =
    'intent://browser/' +
    session.code +
    '/' +
    message.ticket +
    '?page=' +
    encodeURIComponent(request.page) +
    '#Intent;scheme=vave;package=app.vave;end'
  $('details').append(link)
  const timer = setTimeout(() => {
    if (link.isConnected && dialog.open) dialog.close()
  }, 60000)
  dialog.addEventListener(
    'close',
    () => {
      clearTimeout(timer)
      link.remove()
    },
    { once: true },
  )
}

function receiveAndroidRoom(uri) {
  if (!apk || base !== defaultServer || session || intent || dialog.open)
    return toast('Use the default server and close any other Vave room first.')
  try {
    const target = new URL(uri)
    const parts = /^\/([A-Z2-9]{6})\/([\w-]{24})$/.exec(target.pathname)
    const page = usableSource(target.searchParams.get('page'))
    if (
      target.protocol !== 'vave:' ||
      target.host !== 'browser' ||
      !parts ||
      !page ||
      target.username ||
      target.password
    )
      throw Error()
    const [, code, ticket] = parts
    modal(
      'Move room ' + code + ' here?',
      'Only continue if you requested this move in Vave. This will close the room on the web and open ' +
        new URL(page).hostname +
        ' in this app.',
      'Move room',
      () => {
        if (session || intent) return
        handoffPage = page
        begin({ type: 'browser-transfer', code, ticket })
      },
    )
  } catch {
    toast('Invalid room transfer. Request a new link in Vave.')
  }
}

// Shared atproto OAuth for opposite.city. One client for the whole site, so
// signing in on any page signs you in on all of them (the session lives in
// this browser's storage for opposite.city, never on a server of ours).
//
// Load with <script src="/shared/oauth.js"></script>. Everything hangs off
// window.atpOAuth. Sign-in opens your own server's page in a popup, so the
// page you were on keeps its state; if the popup is blocked it falls back to
// a full-page trip that returns here.

import { BrowserOAuthClient } from '@atproto/oauth-client-browser'

const SLOPFLAG = ['artist', 'clip', 'creature', 'journal', 'kit', 'performance',
  'project', 'render', 'review', 'score', 'sound'].map((c) => 'city.opposite.slopflag.' + c)

// Band-space permissions can only be asked for once the space type's definition
// (lexicon) is published and found by DNS: _lexicon.opposite.city and
// _lexicon.band.opposite.city TXT "did=<band did>", plus com.atproto.lexicon.schema
// records in that account. Until then Bluesky refuses any sign-in that asks for
// them ("Unable to retrieve space declarations"), so they stay out. Flip this,
// rebuild, and add the two space lines to oauth/client-metadata.json together.
export const SPACES_READY = false
export const SPACE_SCOPE = [
  'space:city.opposite.band?authority=*&collection=city.opposite.band.note',
  'space:city.opposite.band?manage=create&manage=update&manage=delete',
]
export const SCOPE = [
  'atproto',
  'blob:*/*',
  'repo?' + ['app.bsky.feed.post', 'city.opposite.take', 'city.opposite.idiophone.capture']
    .map((c) => 'collection=' + c).join('&') + '&action=create',
  'repo?' + SLOPFLAG.map((c) => 'collection=' + c).join('&') + '&action=create&action=update',
  'repo?collection=com.atproto.lexicon.schema&action=create&action=update',
  ...(SPACES_READY ? SPACE_SCOPE : []),
].join(' ')

const LOCAL = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
const CALLBACK = LOCAL
  ? `http://127.0.0.1:${location.port}/oauth/`
  : 'https://opposite.city/oauth/'
const CLIENT_ID = LOCAL
  ? 'http://localhost?' + new URLSearchParams({ redirect_uri: CALLBACK, scope: SCOPE })
  : 'https://opposite.city/oauth/client-metadata.json'
const RETURN_KEY = 'oc-oauth-return'

let client, session = null, info = null
const listeners = new Set()

function loadClient() {
  client ??= BrowserOAuthClient.load({
    clientId: CLIENT_ID,
    handleResolver: 'https://bsky.social',
    responseMode: 'query',
  })
  return client
}

async function describe(s) {
  let handle = s.did, pds = ''
  try { pds = String((await s.getTokenInfo()).aud || '').replace(/\/$/, '') } catch {}
  try {
    const r = await s.fetchHandler('/xrpc/com.atproto.repo.describeRepo?repo=' + encodeURIComponent(s.did))
    if (r.ok) handle = (await r.json()).handle || handle
  } catch {}
  return { did: s.did, handle, pds, host: pds, oauth: true }
}

async function adopt(s) {
  session = s
  info = s ? await describe(s) : null
  for (const fn of listeners) { try { fn(info) } catch {} }
  return info
}

// Restores the last session on this site, or finishes a sign-in when this
// page is the callback. Resolves to {did, handle, pds} or null.
const ready = (async () => {
  try {
    const c = await loadClient()
    const r = await c.init()
    if (r?.session) await adopt(r.session)
    // a full-page trip (popup was blocked) comes back to the page it left
    if (r && 'state' in r && location.pathname.startsWith('/oauth/')) {
      let back = null
      try { back = sessionStorage.getItem(RETURN_KEY); sessionStorage.removeItem(RETURN_KEY) } catch {}
      if (back && back.startsWith('/') && !back.startsWith('//')) location.replace(back)
    }
  } catch (e) {
    console.warn('sign-in could not be restored:', e?.message || e)
  }
  return info
})()

async function signIn(handle) {
  handle = String(handle || '').trim().replace(/^@/, '')
  if (!handle) throw new Error('your handle, please')
  const c = await loadClient()
  try {
    return await adopt(await c.signInPopup(handle, { scope: SCOPE }))
  } catch (e) {
    const msg = String(e?.message || e)
    if (!/popup|window/i.test(msg)) throw e
    try { sessionStorage.setItem(RETURN_KEY, location.pathname + location.search + location.hash) } catch {}
    await c.signInRedirect(handle, { scope: SCOPE })
  }
}

async function signOut() {
  if (session) { try { await (await loadClient()).revoke(session.did) } catch {} }
  await adopt(null)
}

function need() {
  if (!session) throw new Error('sign in first')
  return session
}

// Calls an XRPC method on your own server, signed for you.
async function call(nsid, { method = 'GET', params, body, type } = {}) {
  const s = need()
  const q = params ? '?' + new URLSearchParams(params) : ''
  const init = { method, headers: {} }
  if (body !== undefined) {
    const raw = body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)
    init.body = raw ? body : JSON.stringify(body)
    init.headers['content-type'] = type || (raw ? (body.type || 'application/octet-stream') : 'application/json')
  }
  const r = await s.fetchHandler('/xrpc/' + nsid + q, init)
  const j = await r.json().catch(() => ({}))
  if (!r.ok) {
    const e = new Error(j.message || j.error || 'the server answered ' + r.status)
    e.status = r.status; e.error = j.error
    throw e
  }
  return j
}

const api = {
  SCOPE,
  SPACES_READY,
  ready,
  signIn,
  signOut,
  get session() { return info },
  get oauthSession() { return session },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  call,
  createRecord: (collection, record, rkey) => call(
    rkey ? 'com.atproto.repo.putRecord' : 'com.atproto.repo.createRecord',
    { method: 'POST', body: { repo: need().did, collection, record, ...(rkey ? { rkey } : {}) } }),
  putRecord: (collection, rkey, record) => call('com.atproto.repo.putRecord',
    { method: 'POST', body: { repo: need().did, collection, rkey, record } }),
  uploadBlob: async (blob, type) => (await call('com.atproto.repo.uploadBlob',
    { method: 'POST', body: blob, type })).blob,
}

window.atpOAuth = api
export default api

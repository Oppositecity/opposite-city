// SPACES — Opposite City's console for atproto permissioned spaces.
// First space: "nobodys-in-the-band", a memberspace whose member list is never published.

import auth, { SPACES_READY } from './oauth.js'
import { Client, l } from '@atproto/lex'
import {
  SpaceClient,
  SpaceManager,
  MemberspacePolicyManager,
  listSpaces,
  memberspace,
} from '@atproto/lex-space'

// ---- the space type ----------------------------------------------------
const NS = 'city.opposite.band'
const NOTE = `${NS}.note`
const BAND_KEY = 'nobodys-in-the-band'

const note = l.record(
  'tid',
  NOTE,
  l.object({
    text: l.string({ maxGraphemes: 3000, maxLength: 30000 }),
    createdAt: l.string({ format: 'datetime' }),
  }),
)
const band = { main: l.space('any', NS, [note]) }

// ---- dom helpers -------------------------------------------------------
const $ = (s) => document.querySelector(s)
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props)
  for (const k of kids) n.append(k)
  return n
}
const say = (msg) => { $('#status').textContent = msg }
const show = (id, on) => { $(id).hidden = !on }

// ---- sign-in (shared with every opposite.city page) ----------------------
let client, me

async function boot() {
  const who = await auth.ready
  if (!who) return showSignedOut()
  client = new Client(auth.oauthSession)
  me = who.did
  await showSignedIn()
}

function showSignedOut() {
  show('#out', true); show('#in', false)
  say('')
}

$('#signin').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const handle = $('#handle').value.trim().replace(/^@/, '')
  if (!handle) return
  say('opening your server…')
  try {
    const who = await auth.signIn(handle)
    if (!who) return
    client = new Client(auth.oauthSession); me = who.did
    await showSignedIn()
  } catch (e) { say('could not sign in: ' + e.message) }
})

$('#signout').addEventListener('click', async () => {
  await auth.signOut()
  location.replace(location.pathname)
})

// ---- signed in ---------------------------------------------------------
let space, manager

async function showSignedIn() {
  show('#out', false); show('#in', true)
  $('#who').textContent = await handleOf(me)
  if (!SPACES_READY) return showSetup()

  const param = new URLSearchParams(location.search).get('space')
  const uri = param || await findOwnBand()

  if (!uri) {
    show('#nospace', true); show('#space', false)
    say('')
    return
  }
  await openBand(uri)
}

async function findOwnBand() {
  const { spaces } = await client.call(listSpaces, { spaceType: NS, spaceDid: me })
  const hit = spaces.find((s) => String(s.space ?? s).endsWith('/' + BAND_KEY))
  return hit ? String(hit.space ?? hit) : null
}

$('#create').addEventListener('click', async () => {
  say('making the space…')
  try {
    const s = await SpaceClient.createSpace(client.agent, band, {
      skey: BAND_KEY,
      // nobody's in the band: the member list is never published
      policy: memberspace.policy.$build({ publishMembers: false, publishPolicy: false }),
    })
    await openBand(String(s.uri))
  } catch (e) { say('could not make it: ' + e.message) }
})

async function openBand(uri) {
  space = SpaceClient.openSpace(band, uri, { agent: client.agent })
  try { await space.authorize() }
  catch (e) {
    show('#nospace', false); show('#space', false)
    say('this space has not let you in (' + (e.error || e.message) + ')')
    return
  }
  show('#nospace', false); show('#space', true)
  $('#uri').textContent = uri
  const link = new URL(location.pathname, location.href)
  link.searchParams.set('space', uri)
  $('#invite').href = link.href

  const authority = uri.split('/')[1]
  const isOwner = authority === me
  show('#members', isOwner)
  if (isOwner) {
    manager = await SpaceManager.open(client.agent, uri, { policies: [MemberspacePolicyManager] })
    await drawMembers()
  }
  await drawNotes()
  say('')
}

// ---- before spaces can open: publish the band's definitions ----------------
const BAND_DID = 'did:plc:srqsjbfm2sfyhqvzfyl3as2t'
const LEXICONS = {
  'city.opposite.band': { lexicon: 1, id: 'city.opposite.band', defs: { main: {
    type: 'space', key: 'any', description: "A band's private room. Members are never published.",
    collections: ['city.opposite.band.note'] } } },
  'city.opposite.band.note': { lexicon: 1, id: 'city.opposite.band.note', defs: { main: {
    type: 'record', key: 'tid', record: { type: 'object', required: ['text', 'createdAt'], properties: {
      text: { type: 'string', maxLength: 30000, maxGraphemes: 3000 },
      createdAt: { type: 'string', format: 'datetime' } } } } } },
}
async function txt(name) {
  try {
    const r = await fetch('https://dns.google/resolve?type=TXT&name=' + name)
    return ((await r.json()).Answer || []).map((a) => a.data.replace(/"/g, '')).join(' ')
  } catch { return '' }
}
async function published(nsid) {
  try {
    const r = await fetch('https://public.api.bsky.app/xrpc/com.atproto.repo.getRecord?repo=' + BAND_DID +
      '&collection=com.atproto.lexicon.schema&rkey=' + nsid)
    return r.ok
  } catch { return false }
}
async function showSetup() {
  show('#nospace', false); show('#space', false); show('#setup', true)
  const dns = await Promise.all(['_lexicon.opposite.city', '_lexicon.band.opposite.city'].map(txt))
  const dnsOk = dns.every((t) => t.includes('did=' + BAND_DID))
  const recs = await Promise.all(Object.keys(LEXICONS).map(published))
  const recOk = recs.every(Boolean)
  $('#dns').textContent = dnsOk ? 'done' : 'not yet'
  $('#recs').textContent = recOk ? 'done' : 'not yet'
  show('#publish', !recOk && me === BAND_DID)
  show('#notband', !recOk && me !== BAND_DID)
  $('#setupnext').textContent = dnsOk && recOk
    ? 'both are done. the room opens with the next update to this page.'
    : ''
  say('')
}
$('#publish').addEventListener('click', async () => {
  say('publishing…')
  try {
    for (const [nsid, doc] of Object.entries(LEXICONS))
      await auth.putRecord('com.atproto.lexicon.schema', nsid, { $type: 'com.atproto.lexicon.schema', ...doc })
    await showSetup()
  } catch (e) { say('could not publish: ' + e.message) }
})

// ---- members -----------------------------------------------------------
async function drawMembers() {
  const list = $('#memberlist')
  list.replaceChildren()
  let n = 0
  for await (const m of manager.members()) {
    n++
    const row = el('li', {}, el('span', { textContent: await handleOf(m.did) + ' ' }))
    const rm = el('button', { type: 'button', textContent: 'remove' })
    rm.onclick = async () => {
      say('removing…')
      await manager.removeMembers([m.did])
      await drawMembers(); say('')
    }
    row.append(rm)
    list.append(row)
  }
  $('#count').textContent = n === 0 ? 'nobody' : n === 1 ? 'one person' : `${n} people`
}

$('#add').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const input = $('#addhandle').value.trim().replace(/^@/, '')
  if (!input) return
  say('looking them up…')
  try {
    const did = input.startsWith('did:') ? input : await resolve(input)
    await manager.putMembers([{ did, read: true, write: true }])
    $('#addhandle').value = ''
    await drawMembers(); say('')
  } catch (e) { say('could not add: ' + e.message) }
})

// ---- notes -------------------------------------------------------------
async function drawNotes() {
  const list = $('#notes')
  list.replaceChildren()
  const rows = []
  try {
    for await (const { repo, collection, record, valid } of space.allRecords()) {
      if (!valid || collection !== NOTE) continue
      rows.push({ repo, ...record })
    }
  } catch (e) { say('could not read the space: ' + e.message) }
  rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  for (const r of rows) {
    list.append(el('li', {},
      el('p', { className: 'who', textContent: await handleOf(r.repo) }),
      el('p', { textContent: r.text }),
    ))
  }
  if (!rows.length) list.append(el('li', { className: 'who', textContent: 'nothing said yet' }))
}

$('#say').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const text = $('#text').value.trim()
  if (!text) return
  say('writing…')
  try {
    await space.create(note.$build({ text, createdAt: new Date().toISOString() }))
    $('#text').value = ''
    await drawNotes(); say('')
  } catch (e) { say('could not write: ' + e.message) }
})

// ---- identity ----------------------------------------------------------
const handles = new Map()
async function resolve(handle) {
  const r = await fetch('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=' + encodeURIComponent(handle))
  if (!r.ok) throw new Error('no account called ' + handle)
  return (await r.json()).did
}
async function handleOf(did) {
  if (handles.has(did)) return handles.get(did)
  let h = did
  try {
    const r = await fetch('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=' + encodeURIComponent(did))
    if (r.ok) h = '@' + (await r.json()).handle
  } catch {}
  handles.set(did, h)
  return h
}

boot().catch((e) => say('something broke: ' + e.message))

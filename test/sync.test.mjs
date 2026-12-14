import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const secret = randomBytes(24).toString('hex')
const kosync = {
  'x-auth-user': 'reader',
  'x-auth-key': createHash('md5').update(secret).digest('hex'),
  accept: 'application/vnd.koreader.v1+json'
}
const bearer = { authorization: 'Bearer ' + secret }
const bundle = await build({ entryPoints: [config.main], write: false, format: 'esm',
  platform: 'node', bundle: true })
function server(password) {
  return new Miniflare(convertV4MiniflareOptions({ cf: false,
    modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    bindings: { SYNC_USERNAME: 'reader', SYNC_PASSWORD: password },
    d1Databases: ['DB'], ratelimits: { FAILED_AUTH: { namespace_id: "754911", simple: config.ratelimits[0].simple } }
  }))
}
const mf = server(secret)
after(() => mf.dispose())
async function call(path, headers = kosync, body, runtime = mf) {
  const res = await runtime.dispatchFetch('https://example.org' + path, {
    headers, method: body === undefined ? 'GET' : 'PUT',
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  assert.equal(res.headers.get('Cache-Control'), 'no-store')
  return { status: res.status, data: await res.json() }
}
const doc = 'a'.repeat(32)
const base = '/syncs/progress'
const read = base + '/' + doc
const ext = '/v1/progress/' + doc
const record = { document: doc, progress: '/body/DocFragment[2]/body/p/text().12',
  percentage: 0.25, device: 'Reader', device_id: 'one' }
const precise = { ...record, sha256: 'b'.repeat(64), anchor: 'AQID', expected_revision: 0 }

test('health and discovery are public, registration disabled, auth schemes isolated', async () => {
  assert.equal((await call('/healthcheck', {})).status, 200)
  assert.equal((await call('/v1/capabilities', {})).data.protocol, 'lokri-sync')
  const registration = await mf.dispatchFetch('https://example.org/users/create', { method: 'POST' })
  assert.equal(registration.status, 403)
  await registration.text()
  assert.equal((await call('/users/auth')).status, 200)
  assert.equal((await call(read, {})).status, 401)
  assert.equal((await call(read, { ...kosync, 'x-auth-user': 'other' })).status, 401)
  assert.equal((await call(ext, kosync)).status, 401)
  assert.equal((await call(read, bearer)).status, 401)
  assert.equal((await call(ext, bearer)).status, 404)
  assert.deepEqual((await call(read)).data, {})
})

test('fail closed with empty secrets', async () => {
  const empty = server('')
  try { assert.equal((await call(read, {}, undefined, empty)).status, 503) }
  finally { await empty.dispose() }
})

test('reject malformed payloads and large requests before writing', async () => {
  for (const bad of ['{', [], { ...record, percentage: 2 }, { ...record, document: 'bad' },
    { ...record, device_id: '' }, { ...record, progress: ' ' }]) {
    assert.equal((await call(base, kosync, bad)).status, 400)
  }
  assert.equal((await call(base, kosync, 'x'.repeat(17000))).status, 413)
  assert.equal((await call(ext, bearer, record)).status, 400)
  assert.equal((await call(ext, bearer, { ...precise, document: 'c'.repeat(32) })).status, 400)
})

test('compare-and-set serializes simultaneous creates and updates', async () => {
  for (const expected_revision of [0, 1]) {
    const results = await Promise.all([0, 1].map(i =>
      call(ext, bearer, { ...precise, expected_revision, percentage: i })))
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  }
  const { data } = await call(ext, bearer)
  assert.equal(data.revision, 2)
  assert.equal(data.anchor, precise.anchor)
  const standard = await call(read)
  assert.equal(standard.data.progress, precise.progress)
  assert.ok(!('anchor' in standard.data))
})

test('KOReader updates invalidate old anchor and stale clients cannot overwrite them', async () => {
  const updated = { ...record, progress: '42', percentage: 0, metadata: { title: 'Ignored' } }
  assert.equal((await call(base, kosync, updated)).status, 200)
  const { data } = await call(ext, bearer)
  assert.equal(data.progress, '42')
  assert.equal(data.revision, 3)
  assert.equal(data.anchor, null)
  assert.equal(data.sha256, null)
  assert.ok(!('metadata' in data))
  assert.ok(data.timestamp > 0)
  assert.equal((await call(ext, bearer, { ...precise, expected_revision: 2 })).status, 409)
  assert.equal((await call(read)).data.percentage, 0)
})

test('incremental feed pages by global revision and only retains latest snapshots', async () => {
  await call(base, kosync, { ...record, document: 'd'.repeat(32) })
  const first = (await call('/v1/changes?limit=1', bearer)).data
  assert.equal(first.has_more, true)
  assert.equal(first.cursor, 3)
  const next = (await call('/v1/changes?since=3', bearer)).data
  assert.equal(next.cursor, 4)
  assert.equal(next.items.length, 1)
  assert.equal(next.has_more, false)
  assert.equal((await call('/v1/changes?since=-1', bearer)).status, 400)
  assert.equal((await call('/v1/changes?limit=51', bearer)).status, 400)
})

test('repeated rejected logins are throttled without blocking valid clients', async () => {
  let result
  for (let i = 0; i < 22; i++) result = await call(read, {})
  assert.equal(result.status, 429)
  assert.equal((await call(read)).status, 200)
})

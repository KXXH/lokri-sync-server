import { createHash, timingSafeEqual } from 'node:crypto'
import { changes, get, initialize, put, type Entry, type Row } from './storage'

const MAX_BODY = 16 * 1024
const documentPattern = /^[a-f0-9]{32}$/i

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function equal(value: string, expected: string) {
  const hash = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(hash(value), hash(expected))
}

async function authorize(request: Request, env: Env, extended: boolean) {
  if (!env.SYNC_USERNAME?.trim() || !env.SYNC_PASSWORD || env.SYNC_PASSWORD.length < 16) {
    return json({ message: 'Configure sync credentials' }, 503)
  }
  const headers = request.headers
  if (extended) {
    if (equal(headers.get('authorization') ?? '', 'Bearer ' + env.SYNC_PASSWORD)) return
  } else {
    const key = createHash('md5').update(env.SYNC_PASSWORD).digest('hex')
    const userOK = equal(headers.get('x-auth-user') ?? '', env.SYNC_USERNAME)
    const keyOK = equal(headers.get('x-auth-key') ?? '', key)
    if (userOK && keyOK) return
  }
  const { success } = await env.FAILED_AUTH.limit({
    key: request.headers.get('cf-connecting-ip') ?? 'local'
  })
  return success ? json({ code: 2001, message: 'Unauthorized' }, 401)
    : json({ message: 'Too many attempts' }, 429)
}

class Invalid extends Error {
  constructor(readonly status = 400) { super() }
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new Invalid(413)
  const reader = request.body?.getReader()
  if (!reader) throw new Invalid()
  const bytes = new Uint8Array(MAX_BODY)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > MAX_BODY) {
      await reader.cancel()
      throw new Invalid(413)
    }
    bytes.set(value, size)
    size += value.length
  }
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size)))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch { /* Reject malformed JSON without echoing input. */ }
  throw new Invalid()
}

function field(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\x00-\x1f\x7f]/.test(value)) throw new Invalid()
  return value
}

function numberParam(value: string) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Invalid()
  return Number(value)
}

function entry(data: Record<string, unknown>, pathID?: string): Entry {
  const document = field(data.document ?? pathID, 32).toLowerCase()
  if (!documentPattern.test(document) || (pathID && document !== pathID)) throw new Invalid()
  const percentage = data.percentage
  if (typeof percentage !== 'number' || !(percentage >= 0 && percentage <= 1)) throw new Invalid()
  const anchor = pathID && data.anchor != null ? field(data.anchor, 4096) : null
  const sha256 = pathID && data.sha256 != null ? field(data.sha256, 64).toLowerCase() : null
  if ((anchor && !sha256) || (sha256 && !/^[a-f0-9]{64}$/.test(sha256))) throw new Invalid()
  return {
    document, percentage, anchor, sha256,
    progress: field(data.progress, 4096),
    device: field(data.device, 128),
    device_id: field(data.device_id, 128)
  }
}

function standard(row: Row) {
  const { document, progress, percentage, device, device_id, timestamp } = row
  return { document, progress, percentage, device, device_id, timestamp }
}

async function route(request: Request, env: Env) {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, '')
  const method = request.method
  if (path === '/healthcheck' && method === 'GET') return json({ state: 'OK' })
  if (path === '/users/create') return json({ message: 'Registration disabled' }, 403)
  if (path === '/v1/capabilities' && method === 'GET') {
    return json({ protocol: 'lokri-sync', version: 1,
      features: ['kosync', 'precise-anchor', 'revision', 'incremental-sync'] })
  }

  const extended = path.startsWith('/v1/')
  const denied = await authorize(request, env, extended)
  if (denied) return denied
  if (path === '/users/auth' && method === 'GET') return json({ authorized: 'OK' })

  const match = /^\/(syncs|v1)\/progress\/([0-9a-fA-F]{32})$/.exec(path)
  const id = match?.[2].toLowerCase()
  if (method === 'GET' && path === '/v1/changes') {
    const since = numberParam(url.searchParams.get('since') ?? '0')
    const limit = numberParam(url.searchParams.get('limit') ?? '25')
    if (limit < 1 || limit > 50) throw new Invalid()
    await initialize(env.DB)
    return json(await changes(env.DB, since, limit))
  }
  if (method === 'GET' && id) {
    await initialize(env.DB)
    const row = await get(env.DB, id)
    if (!row) return extended ? json({ revision: 0 }, 404) : json({})
    return json(extended ? row : standard(row))
  }
  if (method === 'PUT' && (path === '/syncs/progress' || (extended && id))) {
    const data = await readBody(request)
    const input = entry(data, id)
    const expected = extended ? data.expected_revision : null
    if (extended && (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0)) {
      throw new Invalid()
    }
    await initialize(env.DB)
    const row = await put(env.DB, input, expected as number | null)
    if (!row) return json({ message: 'Revision conflict' }, 409)
    return json(extended ? row : { document: row.document, timestamp: row.timestamp })
  }
  return json({ message: 'Not found' }, 404)
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env)
    } catch (error) {
      if (error instanceof Invalid) return json({ message: 'Invalid request' }, error.status)
      return json({ message: 'Service unavailable' }, 503)
    }
  }
} satisfies ExportedHandler<Env>

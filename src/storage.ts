export interface Entry {
  document: string
  progress: string
  percentage: number
  device: string
  device_id: string
  sha256: string | null
  anchor: string | null
}

export interface Row extends Entry {
  revision: number
  timestamp: number
}

// Only cache successful schema initialization for the current binding.
const ready = new WeakMap<D1Database, Promise<unknown>>()

export async function initialize(db: D1Database) {
  if (!ready.has(db)) {
    ready.set(db, db.prepare(`CREATE TABLE IF NOT EXISTS progress (
      document TEXT PRIMARY KEY NOT NULL,
      progress TEXT NOT NULL,
      percentage REAL NOT NULL CHECK (percentage BETWEEN 0 AND 1),
      device TEXT NOT NULL,
      device_id TEXT NOT NULL,
      sha256 TEXT,
      anchor TEXT,
      revision INTEGER UNIQUE NOT NULL,
      timestamp INTEGER NOT NULL
    )`).run())
  }
  try {
    await ready.get(db)
  } catch (error) {
    ready.delete(db)
    throw error
  }
}

export function get(db: D1Database, document: string) {
  return db.prepare('SELECT * FROM progress WHERE document = ?').bind(document).first<Row>()
}

// D1 serializes writes. Allocate a global cursor and check the previous
// per-document revision inside the same statement. Rows are never deleted.
export function put(db: D1Database, entry: Entry, expected: number | null) {
  const { document, progress, percentage, device, device_id, sha256, anchor } = entry
  const next = '(SELECT COALESCE(MAX(revision), 0) + 1 FROM progress)'
  if (expected !== null && expected > 0) {
    return db.prepare(`UPDATE progress SET
      progress = ?, percentage = ?, device = ?, device_id = ?, sha256 = ?, anchor = ?,
      revision = ${next}, timestamp = unixepoch()
      WHERE document = ? AND revision = ? RETURNING *`)
      .bind(progress, percentage, device, device_id, sha256, anchor, document, expected).first<Row>()
  }
  // Standard KOSync has no revision. Its updates clear any previous extension data.
  const conflict = expected === 0 ? 'NOTHING' : `UPDATE SET
    progress = excluded.progress, percentage = excluded.percentage,
    device = excluded.device, device_id = excluded.device_id,
    sha256 = NULL, anchor = NULL,
    revision = excluded.revision, timestamp = excluded.timestamp`
  return db.prepare(`INSERT INTO progress
    (document, progress, percentage, device, device_id, sha256, anchor, revision, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?, ${next}, unixepoch())
    ON CONFLICT(document) DO ${conflict} RETURNING *`)
    .bind(document, progress, percentage, device, device_id, sha256, anchor).first<Row>()
}

export async function changes(db: D1Database, since: number, limit: number) {
  const { results } = await db.prepare(
    'SELECT * FROM progress WHERE revision > ? ORDER BY revision LIMIT ?'
  ).bind(since, limit + 1).all<Row>()
  const items = results.slice(0, limit)
  return { items, cursor: items.at(-1)?.revision ?? since, has_more: results.length > limit }
}

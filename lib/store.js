import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function loadKey(dir, databasePath) {
  const path = join(dir, 'secret.key')
  if (!existsSync(path) && !existsSync(databasePath)) {
    const temporary = join(dir, `.key-${randomUUID()}`)
    writeFileSync(temporary, randomBytes(32), { flag: 'wx', mode: 0o600 })
    try {
      linkSync(temporary, path)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    } finally {
      unlinkSync(temporary)
    }
  }
  if (!existsSync(path)) throw new Error('数据库缺少 data/secret.key，请从备份恢复密钥。')
  const key = readFileSync(path)
  if (key.length !== 32) throw new Error('data/secret.key 长度无效。')
  return key
}

export function openStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'relays.sqlite')
  const key = loadKey(dir, path)
  const db = new DatabaseSync(path)
  chmodSync(path, 0o600)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS relays (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      webhook TEXT NOT NULL,
      secret TEXT NOT NULL,
      allowlist TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS relay_signing (
      relay_id TEXT PRIMARY KEY REFERENCES relays(id) ON DELETE CASCADE,
      secret TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      previous_secret TEXT,
      previous_expires_at INTEGER,
      revision INTEGER NOT NULL DEFAULT 1
    ) STRICT;
  `)

  function seal(value, context) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(context))
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
  }

  function unseal(value, context) {
    const bytes = Buffer.from(value, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
  }

  function sealSecret(secret, id) {
    return secret ? seal(secret, `${id}:secret`) : ''
  }

  function describe(row) {
    return {
      id: row.id,
      name: row.name,
      path: `/hook/${row.token}`,
      allowlist: JSON.parse(row.allowlist),
      signatureEnabled: Boolean(row.signature_enabled),
      inboundSigningEnabled: Boolean(row.inbound_enabled),
      createdAt: row.created_at,
    }
  }

  const summary = `id, token, name, allowlist, created_at, secret != '' AS signature_enabled,
    (SELECT enabled FROM relay_signing WHERE relay_id = relays.id) AS inbound_enabled`
  const list = db.prepare(`SELECT ${summary} FROM relays ORDER BY created_at DESC, id DESC`)
  const byToken = db.prepare('SELECT * FROM relays WHERE token = ?')
  const byId = db.prepare('SELECT * FROM relays WHERE id = ?')
  const insert = db.prepare(`
    INSERT INTO relays (id, token, name, webhook, secret, allowlist, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${summary}
  `)
  const update = db.prepare(`
    UPDATE relays SET name = coalesce(?, name), webhook = coalesce(?, webhook),
      secret = coalesce(?, secret), allowlist = coalesce(?, allowlist)
    WHERE id = ? RETURNING ${summary}
  `)
  const remove = db.prepare('DELETE FROM relays WHERE id = ?')
  const signingById = db.prepare('SELECT * FROM relay_signing WHERE relay_id = ?')
  const generateSigning = db.prepare(`
    INSERT INTO relay_signing (relay_id, secret)
    SELECT id, ? FROM relays WHERE id = ?
    ON CONFLICT (relay_id) DO UPDATE SET secret = relay_signing.secret
    RETURNING *
  `)
  const rotateSigning = db.prepare(`
    UPDATE relay_signing SET secret = ?, previous_secret = CASE WHEN ? IS NOT NULL THEN secret END,
      previous_expires_at = ?, revision = revision + 1
    WHERE relay_id = ? AND revision = ? RETURNING *
  `)
  const enableSigning = db.prepare(`
    UPDATE relay_signing SET enabled = ?, revision = revision + 1
    WHERE relay_id = ? AND revision = ? RETURNING *
  `)
  const revokePreviousSigning = db.prepare(`
    UPDATE relay_signing SET previous_secret = NULL, previous_expires_at = NULL, revision = revision + 1
    WHERE relay_id = ? AND revision = ? RETURNING *
  `)

  function newInboundSecret(id) {
    return seal(randomBytes(32).toString('base64url'), `${id}:inbound-signing`)
  }

  function signingDetails(row) {
    return {
      enabled: Boolean(row?.enabled),
      secret: row ? unseal(row.secret, `${row.relay_id}:inbound-signing`) : null,
      previousExpiresAt: row?.previous_expires_at > Date.now() ? row.previous_expires_at : null,
      revision: row?.revision ?? 0,
    }
  }

  return {
    list: () => list.all().map(describe),
    byToken: (token) => byToken.get(token),
    byId: (id) => byId.get(id),
    create(changes) {
      const id = randomUUID()
      const row = insert.get(id, randomBytes(24).toString('base64url'), changes.name,
        seal(changes.webhook, `${id}:webhook`), sealSecret(changes.secret, id),
        JSON.stringify(changes.allowlist ?? []), new Date().toISOString())
      return describe(row)
    },
    update(id, changes) {
      const row = update.get(changes.name ?? null,
        changes.webhook === undefined ? null : seal(changes.webhook, `${id}:webhook`),
        changes.secret === undefined ? null : sealSecret(changes.secret, id),
        changes.allowlist === undefined ? null : JSON.stringify(changes.allowlist), id)
      return row ? describe(row) : null
    },
    remove: (id) => remove.run(id).changes > 0,
    signing: {
      read: (id) => signingDetails(signingById.get(id)),
      generate(id) {
        const row = generateSigning.get(newInboundSecret(id), id)
        return row ? signingDetails(row) : null
      },
      rotate(id, revision, graceSeconds) {
        const expires = graceSeconds ? Date.now() + graceSeconds * 1000 : null
        const row = rotateSigning.get(newInboundSecret(id), expires, expires, id, revision)
        return row ? signingDetails(row) : null
      },
      setEnabled(id, revision, enabled) {
        const row = enableSigning.get(Number(enabled), id, revision)
        return row ? signingDetails(row) : null
      },
      revokePrevious(id, revision) {
        const row = revokePreviousSigning.get(id, revision)
        return row ? signingDetails(row) : null
      },
      acceptedSecrets(id) {
        const row = signingById.get(id)
        if (!row?.enabled) return []
        const context = `${id}:inbound-signing`
        const secrets = [unseal(row.secret, context)]
        if (row.previous_expires_at > Date.now()) secrets.push(unseal(row.previous_secret, context))
        return secrets
      },
    },
    credentials(row) {
      return {
        webhook: unseal(row.webhook, `${row.id}:webhook`),
        secret: row.secret ? unseal(row.secret, `${row.id}:secret`) : null,
      }
    },
    close: () => db.close(),
  }
}

import { readFile } from 'node:fs/promises'
import { randomBytes, timingSafeEqual, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import pg from 'pg'

const derive = (password, salt) => promisify(scrypt)(password, salt, 64,
  { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })

export async function hash(password) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await derive(password, salt)).toString('hex')
}

export async function matches(password, encoded) {
  const [salt, expected] = encoded.split(':')
  return timingSafeEqual(await derive(password, salt), Buffer.from(expected, 'hex'))
}

export function database(connectionString) {
  if (!connectionString) throw Error('DATABASE_URL is required')
  const pool = new pg.Pool({ connectionString, max: 6, connectionTimeoutMillis: 8000 })
  pool.on('error', () => console.error('Database connection lost'))
  return {
    query: (sql, args) => pool.query(sql, args),
    async transaction(work) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    },
    end: () => pool.end()
  }
}

export async function setup(db, env) {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await db.transaction(async tx => {
    for (const statement of sql.split(';')) {
      if (statement.trim()) await tx.query(statement)
    }
    const demoAccounts = [
      ['Nexus Corporate Services','admin@nexus.example','Admin',env.ADMIN_PASSWORD],
      ['Meridian Studio','billing@meridian.example','Client',env.CLIENT_PASSWORD],
      ['Atlas Partners','billing@atlas.example','Client',env.ATLAS_PASSWORD]
    ]
    // Claim each reset once, in the same transaction as the password updates.
    // A restart must never undo a password chosen later in the portal.
    const reset = env.DEMO_RESET_ID && (await tx.query(
      'INSERT INTO demo_password_resets(reset_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING reset_id',
      [env.DEMO_RESET_ID]
    )).rows.length > 0
    if (reset) {
      const passwords = demoAccounts.map(row => row[3])
      if (new Set(passwords).size !== passwords.length ||
          passwords.some(p => !p || p.length < 16 || p.length > 180))
        throw Error('A demo reset requires three distinct passwords of 16 to 180 characters')
    }
    for (const [name,email,role,password] of demoAccounts) {
      const {rows:[account]} = await tx.query('SELECT id,role FROM accounts WHERE email=$1 FOR UPDATE',[email])
      if (account) {
        if (reset) {
          if (account.role !== role) throw Error('Unexpected demo account role')
          await tx.query('UPDATE accounts SET password_hash=$1 WHERE id=$2',[await hash(password),account.id])
          await tx.query('DELETE FROM sessions WHERE owner_id=$1',[account.id])
        }
        continue
      }
      if (!password && role === 'Client') continue
      if (!password || password.length < 16) throw Error('Initial passwords must be at least 16 characters')
      await tx.query('INSERT INTO accounts(name,email,role,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [name,email,role,await hash(password)])
    }
    await tx.query('DELETE FROM sessions WHERE expires <= now()')
  })
}

export const invoiceQuery = `
  SELECT i.id, i.number, i.client_id, a.email, a.name, i.description, i.cents,
         i.issued, i.due::text AS due, i.status, i.paid_at,
         r.pdf IS NOT NULL AS ready, r.sent_at
  FROM invoices i JOIN accounts a ON a.id=i.client_id
  LEFT JOIN receipts r ON r.invoice_id=i.id`

export function error(status, message) {
  return Object.assign(new Error(message), { status, safe: true })
}

export function today() {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(new Date())
}

import express from 'express'
import { formatShortCode, generateShortCode, normalizeShortCode } from '../web/src/short-code.mjs'
import { validateReports, validateVisit } from '../web/src/referral.mjs'
import { verifyApproval } from '../web/src/verify-approval.mjs'

export function addVisitSync(app, pool) {
  const origin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000'
  let schema
  const ensureSchema = () => schema ??= pool.query(`
    CREATE TABLE IF NOT EXISTS demo_synced_visits (
      id uuid PRIMARY KEY,
      approval text NOT NULL,
      visit jsonb NOT NULL,
      reports jsonb NOT NULL,
      synced_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS demo_referral_codes (
      visit_id uuid PRIMARY KEY REFERENCES demo_synced_visits(id),
      code text NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
    )
  `).catch(error => {
    schema = undefined
    throw error
  })

  async function issueCode(id) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const inserted = await pool.query(
        'INSERT INTO demo_referral_codes (visit_id, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING code, expires_at',
        [id, generateShortCode()],
      )
      if (inserted.rowCount) return inserted.rows[0]
      const existing = await pool.query('SELECT code, expires_at FROM demo_referral_codes WHERE visit_id = $1', [id])
      if (existing.rowCount) return existing.rows[0]
    }
    throw Error('Unable to allocate referral code')
  }

  app.post('/api/referrals/open', express.json({ limit: '1kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const code = typeof req.body?.code === 'string' ? normalizeShortCode(req.body.code) : null
    if (!code) return res.status(400).json({ error: 'Enter the 12-character referral code.' })
    if (!pool) return res.status(503).json({ error: 'Referral lookup unavailable' })
    try {
      await ensureSchema()
      const result = await pool.query(`
        SELECT v.visit, v.approval AS signature, c.expires_at AS "expiresAt"
        FROM demo_referral_codes c JOIN demo_synced_visits v ON v.id = c.visit_id
        WHERE c.code = $1 AND c.expires_at > now()
      `, [code])
      if (!result.rowCount) return res.status(404).json({ error: 'Referral code not found or expired' })
      return res.json(result.rows[0])
    } catch (error) {
      console.error('Referral lookup database error', error.code ?? 'unknown')
      return res.status(503).json({ error: 'Referral lookup unavailable' })
    }
  })

  app.post('/api/visits/sync', express.json({ limit: '12mb' }), async (req, res) => {
    if (!pool) return res.status(503).json({ error: 'Database unavailable' })
    let visit, signature, reports
    try {
      const body = req.body
      validateVisit(body)
      signature = body.signature
      if (signature.length > 1800 || body.visit.issuer.length > 180 ||
          !await verifyApproval(body.visit, signature, origin)) throw Error('Invalid approval')
      reports = await validateReports(body.visit, body.reportData)
      const { id, createdAt, patient, summary, issuer, doctor, details } = body.visit
      visit = { id, createdAt, patient, summary, issuer, doctor, details, reports: body.visit.reports }
    } catch {
      return res.status(400).json({ error: 'Invalid visit approval or reports' })
    }

    try {
      await ensureSchema()
      const values = [visit.id, signature, JSON.stringify(visit), JSON.stringify(reports)]
      const result = await pool.query(`
        INSERT INTO demo_synced_visits (id, approval, visit, reports)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `, values)
      if (!result.rowCount) {
        const existing = await pool.query(
          'SELECT id FROM demo_synced_visits WHERE id = $1 AND approval = $2', values.slice(0, 2),
        )
        if (!existing.rowCount) return res.status(409).json({ error: 'Visit ID already used' })
      }
      const { code, expires_at } = await issueCode(visit.id)
      return res.json({ id: visit.id, referralCode: formatShortCode(code), expiresAt: expires_at })
    } catch (error) {
      console.error('Visit sync database error', error.code ?? 'unknown')
      return res.status(503).json({ error: 'Database unavailable' })
    }
  })
}

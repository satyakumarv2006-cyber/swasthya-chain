import express from 'express'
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
    )
  `).catch(error => {
    schema = undefined
    throw error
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
      return res.json({ id: visit.id })
    } catch (error) {
      console.error('Visit sync database error', error.code ?? 'unknown')
      return res.status(503).json({ error: 'Database unavailable' })
    }
  })
}

import express from 'express'
import pg from 'pg'
import { addGmailVerification } from './gmail-verification.mjs'
import { addAnchorVerification } from './anchors.mjs'
import { addVisitSync } from './visit-sync.mjs'
import { fileURLToPath } from 'node:url'

const app = express()
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  : null

app.get('/api/health', async (_req, res) => {
  if (!pool) return res.json({ api: 'ok', database: 'not configured' })
  try {
    await pool.query('SELECT 1')
    res.json({ api: 'ok', database: 'ok' })
  } catch {
    res.status(503).json({ api: 'ok', database: 'unavailable' })
  }
})

addVisitSync(app, pool)
addAnchorVerification(app, pool)
addGmailVerification(app)

app.use(express.static(fileURLToPath(new URL('../web/dist/', import.meta.url))))
app.listen(process.env.PORT || 3000, '0.0.0.0')

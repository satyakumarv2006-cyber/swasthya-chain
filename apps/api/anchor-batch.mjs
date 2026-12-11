import { randomBytes } from 'node:crypto'
import { Contract, Wallet } from 'ethers'
import pg from 'pg'
import { amoyProvider, ensureAnchorSchema, registryAbi, registryAddress } from './anchors.mjs'
import { buildMerkleTree, visitCommitment } from '../web/src/merkle.mjs'

async function prepareBatch(db, address) {
  const pending = await db.query(
    'SELECT root, tx_hash FROM demo_anchor_batches WHERE registry = $1 AND NOT confirmed ORDER BY created_at LIMIT 1', [address],
  )
  if (pending.rowCount) return pending.rows[0]

  const { rows } = await db.query(`
    SELECT v.id, v.visit, v.approval
    FROM demo_synced_visits v LEFT JOIN demo_anchor_proofs p ON v.id = p.visit_id AND p.registry = $1
    WHERE p.visit_id IS NULL ORDER BY v.synced_at, v.id LIMIT 64
  `, [address])
  if (!rows.length) return
  const salts = rows.map(() => randomBytes(32).toString('hex'))
  const leaves = await Promise.all(rows.map((row, index) => visitCommitment(row.visit, row.approval, salts[index])))
  const { root, proofs } = await buildMerkleTree(leaves)
  await db.query('BEGIN')
  try {
    await db.query('INSERT INTO demo_anchor_batches (root, registry) VALUES ($1, $2)', [root, address])
    for (const [index, row] of rows.entries()) {
      await db.query(`
        INSERT INTO demo_anchor_proofs (visit_id, registry, root, salt, proof)
        VALUES ($1, $2, $3, $4, $5)
      `, [row.id, address, root, salts[index], JSON.stringify(proofs[index])])
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
  return { root, tx_hash: null }
}

async function anchorBatch(db, provider, registry, batch) {
  let txHash = batch.tx_hash
  if (await registry.anchoredAtBlock(batch.root) === 0n) {
    const previous = txHash ? await provider.getTransaction(txHash) : null
    const receipt = previous ? await provider.getTransactionReceipt(txHash) : null
    const tx = previous && !receipt ? previous : await registry.anchor(batch.root)
    txHash = tx.hash
    await db.query('UPDATE demo_anchor_batches SET tx_hash = $2 WHERE root = $1', [batch.root, txHash])
    console.log('Anchor transaction:', txHash)
    if (!(await tx.wait(1, 120_000))?.status) throw Error('Anchor is not confirmed')
  }
  if (await registry.anchoredAtBlock(batch.root) === 0n) throw Error('Registry did not confirm this root')
  await db.query('UPDATE demo_anchor_batches SET confirmed = true WHERE root = $1', [batch.root])
  console.log('Confirmed Amoy root:', batch.root)
  if (txHash) console.log('Explorer: https://amoy.polygonscan.com/tx/' + txHash)
}

if (!process.env.DATABASE_URL || !process.env.AMOY_PRIVATE_KEY) throw Error('Set DATABASE_URL and AMOY_PRIVATE_KEY')
const address = registryAddress()
const provider = amoyProvider()
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
try {
  const registry = new Contract(address, registryAbi, new Wallet(process.env.AMOY_PRIVATE_KEY, provider))
  const db = await pool.connect()
  try {
    await db.query('SELECT pg_advisory_lock(8060402)')
    await ensureAnchorSchema(db)
    const batch = await prepareBatch(db, address)
    if (batch) await anchorBatch(db, provider, registry, batch)
    else console.log('No unanchored visits.')
  } finally {
    db.release(true)
  }
} finally {
  provider.destroy()
  await pool.end()
}

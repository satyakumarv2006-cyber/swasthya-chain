import express from 'express'
import { Contract, JsonRpcProvider, Network, getAddress } from 'ethers'

export const registryAbi = [
  'function anchor(bytes32 root)',
  'function anchoredAtBlock(bytes32 root) view returns (uint256)',
]
export const amoyChainId = 80002

export function amoyProvider() {
  if (!process.env.AMOY_RPC_URL) throw Error('Set AMOY_RPC_URL')
  return new JsonRpcProvider(process.env.AMOY_RPC_URL, Network.from(amoyChainId))
}

export function registryAddress() {
  if (!process.env.AMOY_REGISTRY_ADDRESS) throw Error('Set AMOY_REGISTRY_ADDRESS')
  return getAddress(process.env.AMOY_REGISTRY_ADDRESS)
}

export async function ensureAnchorSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS demo_anchor_batches (
      root text PRIMARY KEY,
      registry text NOT NULL,
      tx_hash text,
      confirmed boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS demo_anchor_proofs (
      visit_id uuid NOT NULL,
      registry text NOT NULL,
      root text NOT NULL REFERENCES demo_anchor_batches(root),
      salt text NOT NULL,
      proof jsonb NOT NULL,
      PRIMARY KEY (visit_id, registry)
    )
  `)
}

export function addAnchorVerification(app, pool) {
  let schema
  let provider
  app.post('/api/anchors/verify', express.json({ limit: '4kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const { id, signature } = req.body ?? {}
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
        typeof signature !== 'string' || !signature || signature.length > 1800) {
      return res.sendStatus(400)
    }
    if (!pool || !process.env.AMOY_RPC_URL || !process.env.AMOY_REGISTRY_ADDRESS) {
      return res.json({ status: 'unconfigured' })
    }
    try {
      const address = registryAddress()
      await (schema ??= ensureAnchorSchema(pool).catch(error => {
        schema = undefined
        throw error
      }))
      const result = await pool.query(`
        SELECT b.root, b.tx_hash, p.salt, p.proof
        FROM demo_anchor_proofs p
        JOIN demo_anchor_batches b ON b.root = p.root
        JOIN demo_synced_visits v ON v.id = p.visit_id
        WHERE p.visit_id = $1 AND v.approval = $2 AND p.registry = $3
      `, [id, signature, address])
      const batch = result.rows[0]
      if (!batch) return res.json({ status: 'pending' })
      provider ??= amoyProvider()
      const registry = new Contract(address, registryAbi, provider)
      if (await registry.anchoredAtBlock(batch.root) === 0n) return res.json({ status: 'pending' })
      return res.json({
        status: 'anchored', root: batch.root, salt: batch.salt, proof: batch.proof, txHash: batch.tx_hash,
      })
    } catch {
      return res.status(503).json({ status: 'unavailable' })
    }
  })
}

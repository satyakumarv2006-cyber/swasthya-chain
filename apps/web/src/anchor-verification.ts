import { verifyMerkleProof, visitCommitment } from './merkle.mjs'

type AnchorResult = { status: string; txHash?: string }

export async function checkAnchor(visit: Parameters<typeof visitCommitment>[0], signature: string): Promise<AnchorResult> {
  const response = await fetch('/api/anchors/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: visit.id, signature }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) return { status: 'unavailable' }
  const result = await response.json()
  if (result.status !== 'anchored') return { status: result.status }
  const leaf = await visitCommitment(visit, signature, result.salt)
  if (!await verifyMerkleProof(leaf, result.proof, result.root)) return { status: 'invalid' }
  return {
    status: 'anchored',
    txHash: /^0x[0-9a-f]{64}$/i.test(result.txHash) ? result.txHash : undefined,
  }
}

import { visitBytes } from './referral.mjs'

const encoder = new TextEncoder()
const hash = async value => '0x' + Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', value)),
  byte => byte.toString(16).padStart(2, '0'),
).join('')

export async function visitCommitment(visit, approval, salt) {
  if (!/^[0-9a-f]{64}$/.test(salt)) throw Error('Invalid commitment salt')
  return hash(encoder.encode(JSON.stringify(['swc:leaf:1', salt, new TextDecoder().decode(visitBytes(visit)), approval])))
}

const isHash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value)

function pair(left, right) {
  return hash(encoder.encode('swc:node:1:' + [left, right].sort().join(':')))
}

export async function buildMerkleTree(leaves) {
  if (!leaves.length || !leaves.every(isHash)) throw Error('Invalid Merkle leaves')
  const levels = [leaves]
  while (levels.at(-1).length > 1) {
    const level = levels.at(-1)
    const pairs = []
    for (let index = 0; index < level.length; index += 2) {
      pairs.push(pair(level[index], level[index + 1] ?? level[index]))
    }
    levels.push(await Promise.all(pairs))
  }

  return {
    root: levels.at(-1)[0],
    proofs: leaves.map((_, index) => levels.slice(0, -1).map(level => {
      const sibling = level[index ^ 1] ?? level[index]
      index = Math.floor(index / 2)
      return sibling
    })),
  }
}

export async function verifyMerkleProof(leaf, proof, root) {
  if (!isHash(leaf) || !isHash(root) || !Array.isArray(proof) || proof.length > 32 || !proof.every(isHash)) return false
  let current = leaf
  for (const sibling of proof) current = await pair(current, sibling)
  return current === root
}

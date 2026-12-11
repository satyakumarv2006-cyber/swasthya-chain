const encoder = new TextEncoder()
const decoder = new TextDecoder()
const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' }
const keyAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' }

export function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
}

export const generateIssuer = () => crypto.subtle.generateKey(keyAlgorithm, false, ['sign', 'verify'])
export const exportIssuer = async key => encode(await crypto.subtle.exportKey('spki', key))
export const importIssuer = value => crypto.subtle.importKey('spki', decode(value), keyAlgorithm, true, ['verify'])

function visitBytes(visit) {
  return encoder.encode(JSON.stringify([1, visit.id, visit.createdAt, visit.patient, visit.summary, visit.issuer]))
}

export async function signVisit(visit, key) {
  return { visit, signature: encode(await crypto.subtle.sign(signatureAlgorithm, key, visitBytes(visit))) }
}

export function verifyVisit(record, key) {
  return crypto.subtle.verify(signatureAlgorithm, key, decode(record.signature), visitBytes(record.visit))
}

async function transferKey(code, usages) {
  const bytes = decode(code.trim())
  if (bytes.length !== 16) throw Error('Enter the transfer code displayed by the sending device.')
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, usages)
}

export async function createReferral(record) {
  const code = encode(crypto.getRandomValues(new Uint8Array(16)))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await transferKey(code, ['encrypt'])
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(record)))
  return { code, payload: ['swc1', encode(iv), encode(ciphertext)].join('.') }
}

export async function openReferral(payload, code) {
  const parts = payload.split('.')
  if (payload.length > 2200 || parts.length !== 3 || parts[0] !== 'swc1') {
    throw Error('Scan a SwasthyaChain visit QR.')
  }
  let plaintext
  try {
    const key = await transferKey(code, ['decrypt'])
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(parts[1]) }, key, decode(parts[2]))
  } catch {
    throw Error('Could not unlock this referral. Check the transfer code and scan again.')
  }
  const { visit, signature } = JSON.parse(decoder.decode(plaintext))
  if (!visit || typeof signature !== 'string' ||
      !['id', 'createdAt', 'patient', 'summary', 'issuer'].every(field => typeof visit[field] === 'string') ||
      !/^[0-9a-f-]{36}$/i.test(visit.id) || !Number.isFinite(Date.parse(visit.createdAt)) ||
      !visit.patient.trim() || visit.patient.length > 40 || !visit.summary.trim() || visit.summary.length > 120) {
    throw Error('The referral contains an invalid visit.')
  }
  return { visit, signature }
}

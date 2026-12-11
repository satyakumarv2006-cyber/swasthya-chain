import { decode, encode, importIssuer, visitBytes } from './referral.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const hash = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

function rawSignature(der) {
  if (der.length < 8 || der[0] !== 48 || der[1] !== der.length - 2) throw Error('Invalid passkey signature.')
  const raw = new Uint8Array(64)
  let offset = 2
  for (const destination of [0, 32]) {
    const length = der[offset + 1]
    if (der[offset] !== 2 || length < 1 || length > 33 || offset + 2 + length > der.length) {
      throw Error('Invalid passkey signature.')
    }
    const integer = der.subarray(offset + 2, offset + 2 + length)
    if (length === 33 && integer[0] !== 0) throw Error('Invalid passkey signature.')
    const bytes = length === 33 ? integer.subarray(1) : integer
    raw.set(bytes, destination + 32 - bytes.length)
    offset += 2 + length
  }
  if (offset !== der.length) throw Error('Invalid passkey signature.')
  return raw
}

export async function verifyApproval(visit, signature, origin) {
  if (!visit.doctor) return false
  return verifyPasskeyAssertion(visit.issuer, signature, origin, await hash(visitBytes(visit)))
}

export async function verifyPasskeyAssertion(issuer, signature, origin, challenge) {
  const [version, auth, client, signed, ...extra] = signature.split('.')
  if (version !== 'passkey1' || !auth || !client || !signed || extra.length) return false
  const authData = decode(auth)
  const clientData = decode(client)
  const data = JSON.parse(decoder.decode(clientData))
  const rpHash = await hash(encoder.encode(new URL(origin).hostname))
  if (authData.length < 37 || (authData[32] & 5) !== 5 ||
      !rpHash.every((byte, index) => authData[index] === byte) ||
      data.type !== 'webauthn.get' || data.origin !== origin || data.crossOrigin === true ||
      data.challenge !== encode(challenge)) return false
  const message = new Uint8Array(authData.length + 32)
  message.set(authData)
  message.set(await hash(clientData), authData.length)
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importIssuer(issuer),
    rawSignature(decode(signed)), message)
}

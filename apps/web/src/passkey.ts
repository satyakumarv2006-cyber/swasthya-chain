import { decode, encode, importIssuer, visitBytes } from './referral.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const hash = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

export async function registerDoctor(name: string, phone: string, registration: string) {
  const credential = await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rp: { name: 'SwasthyaChain', id: location.hostname },
    user: { id: crypto.getRandomValues(new Uint8Array(32)), name: registration, displayName: name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
    attestation: 'none',
  } }) as PublicKeyCredential | null
  const publicKey = (credential?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey()
  if (!credential || !publicKey) throw Error('This device could not create a supported passkey.')
  return { name, phone, registration, id: encode(credential.rawId), issuer: encode(publicKey) }
}

export type Doctor = Awaited<ReturnType<typeof registerDoctor>>

export async function approveVisit(visit: Parameters<typeof visitBytes>[0], doctor: Doctor) {
  const credential = await navigator.credentials.get({ publicKey: {
    challenge: await hash(visitBytes(visit)),
    rpId: location.hostname,
    allowCredentials: [{ type: 'public-key', id: decode(doctor.id) }],
    userVerification: 'required',
  } }) as PublicKeyCredential | null
  if (!credential || encode(credential.rawId) !== doctor.id) throw Error('Use the enrolled doctor passkey.')
  const response = credential.response as AuthenticatorAssertionResponse
  const signature = ['passkey1', encode(response.authenticatorData), encode(response.clientDataJSON),
    encode(response.signature)].join('.')
  if (!await verifyApproval(visit, signature)) throw Error('Visit approval could not be verified.')
  return { visit, signature }
}

function rawSignature(der: Uint8Array) {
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

export async function verifyApproval(visit: Parameters<typeof visitBytes>[0], signature: string) {
  const [version, auth, client, signed, ...extra] = signature.split('.')
  if (version !== 'passkey1' || !auth || !client || !signed || extra.length || !visit.doctor) return false
  const authData = decode(auth)
  const clientData = decode(client)
  const data = JSON.parse(decoder.decode(clientData))
  const rpHash = await hash(encoder.encode(location.hostname))
  if (authData.length < 37 || (authData[32] & 5) !== 5 ||
      !rpHash.every((byte, index) => authData[index] === byte) ||
      data.type !== 'webauthn.get' || data.origin !== location.origin || data.crossOrigin === true ||
      data.challenge !== encode(await hash(visitBytes(visit)))) return false
  const message = new Uint8Array(authData.length + 32)
  message.set(authData)
  message.set(await hash(clientData), authData.length)
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importIssuer(visit.issuer),
    rawSignature(decode(signed)), message)
}

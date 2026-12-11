import { decode, encode, visitBytes } from './referral.mjs'

import { verifyApproval as verifyAtOrigin, verifyPasskeyAssertion } from './verify-approval.mjs'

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

async function requestAssertion(doctor: Doctor, challenge: Uint8Array<ArrayBuffer>) {
  const credential = await navigator.credentials.get({ publicKey: {
    challenge,
    rpId: location.hostname,
    allowCredentials: [{ type: 'public-key', id: decode(doctor.id) }],
    userVerification: 'required',
  } }) as PublicKeyCredential | null
  if (!credential || encode(credential.rawId) !== doctor.id) throw Error('Use the enrolled doctor passkey.')
  const response = credential.response as AuthenticatorAssertionResponse
  return ['passkey1', encode(response.authenticatorData), encode(response.clientDataJSON),
    encode(response.signature)].join('.')
}

export async function unlockDoctor(doctor: Doctor) {
  const challenge = crypto.getRandomValues(new Uint8Array(32))
  const signature = await requestAssertion(doctor, challenge)
  if (!await verifyPasskeyAssertion(doctor.issuer, signature, location.origin, challenge)) {
    throw Error('Doctor passkey could not be verified.')
  }
}

export async function approveVisit(visit: Parameters<typeof visitBytes>[0], doctor: Doctor) {
  const signature = await requestAssertion(doctor, await hash(visitBytes(visit)))
  if (!await verifyApproval(visit, signature)) throw Error('Visit approval could not be verified.')
  return { visit, signature }
}

export function verifyApproval(visit: Parameters<typeof visitBytes>[0], signature: string) {
  return verifyAtOrigin(visit, signature, location.origin)
}

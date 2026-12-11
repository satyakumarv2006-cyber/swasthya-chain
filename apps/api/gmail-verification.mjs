import express from 'express'
import { createPublicKey, randomBytes, verify } from 'node:crypto'

const googleKeysUrl = 'https://www.googleapis.com/oauth2/v3/certs'
const nonceCookie = 'swc_gmail_nonce'
const nonceLifetime = 5 * 60

export function verifyGoogleCredential(token, keys, clientId, nonce, now = Math.floor(Date.now() / 1000)) {
  const pieces = token.split('.')
  if (pieces.length !== 3 || pieces.some(piece => !/^[\w-]+$/.test(piece))) throw Error('Invalid Google credential')
  const [header, payload, signature] = pieces
  const metadata = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  const key = keys.find(key => key.kid === metadata.kid && key.kty === 'RSA' && key.use === 'sig')
  if (metadata.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(header + '.' + payload),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw Error('Invalid Google credential signature')
  }
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
      claims.aud !== clientId || (claims.azp && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub ||
      claims.email_verified !== true || typeof claims.email !== 'string' ||
      !/^[^@\s]+@gmail\.com$/i.test(claims.email)) throw Error('Google credential does not match this enrollment')
  return { email: claims.email }
}

export function addGmailVerification(app) {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const origin = new URL(process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').origin
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: origin.startsWith('https:'), path: '/api/doctor/gmail' }
  const challenges = new Map()
  let keyCache

  async function getKeys() {
    if (keyCache?.until > Date.now()) return keyCache.keys
    const response = await fetch(googleKeysUrl, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw Error('Google verification unavailable')
    const { keys } = await response.json()
    if (!Array.isArray(keys)) throw Error('Google verification unavailable')
    const seconds = Number(/(?:^|,\s*)max-age=(\d+)/i.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 60)
    keyCache = { keys, until: Date.now() + seconds * 1000 }
    return keys
  }

  app.post('/api/doctor/gmail/challenge', (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (req.get('origin') !== origin) return res.sendStatus(403)
    if (!clientId) return res.status(503).json({ error: 'Gmail verification setup is pending.' })
    const now = Date.now()
    for (const [nonce, expiry] of challenges) {
      if (expiry <= now) challenges.delete(nonce)
    }
    if (challenges.size >= 1000) return res.status(429).json({ error: 'Try again in a few minutes.' })
    const nonce = randomBytes(32).toString('base64url')
    challenges.set(nonce, now + nonceLifetime * 1000)
    res.cookie(nonceCookie, nonce, { ...cookieOptions, maxAge: nonceLifetime * 1000 })
    return res.json({ clientId, nonce })
  })

  app.post('/api/doctor/gmail/verify', express.json({ limit: '8kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (!clientId || req.get('origin') !== origin) return res.sendStatus(403)
    const nonce = /(?:^|;\s*)swc_gmail_nonce=([\w-]{43})(?:;|$)/.exec(req.get('cookie') ?? '')?.[1]
    const token = req.body?.credential
    if (!nonce || !(challenges.get(nonce) > Date.now()) || typeof token !== 'string') {
      return res.status(400).json({ error: 'Verification expired. Start Gmail verification again.' })
    }
    try {
      const keys = await getKeys()
      if (!(challenges.get(nonce) > Date.now())) throw Error('Expired verification')
      const result = verifyGoogleCredential(token, keys, clientId, nonce)
      challenges.delete(nonce)
      res.clearCookie(nonceCookie, cookieOptions)
      return res.json(result)
    } catch {
      return res.status(400).json({ error: 'Could not verify this Gmail account. Try again with a Gmail address.' })
    }
  })
}

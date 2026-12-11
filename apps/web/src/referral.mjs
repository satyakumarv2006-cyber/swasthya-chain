const encoder = new TextEncoder()
const decoder = new TextDecoder()
const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' }
const keyAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' }

export function encode(bytes) {
  const view = new Uint8Array(bytes)
  let binary = ''
  for (let offset = 0; offset < view.length; offset += 8192) {
    binary += String.fromCharCode(...view.subarray(offset, offset + 8192))
  }
  return btoa(binary)
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
}

export const generateIssuer = () => crypto.subtle.generateKey(keyAlgorithm, false, ['sign', 'verify'])
export const exportIssuer = async key => encode(await crypto.subtle.exportKey('spki', key))
export const importIssuer = value => crypto.subtle.importKey('spki', decode(value), keyAlgorithm, true, ['verify'])

export function visitBytes(visit) {
  const fields = [visit.id, visit.createdAt, visit.patient, visit.summary, visit.issuer]
  if (visit.doctor !== undefined) return encoder.encode(JSON.stringify([3, ...fields, visit.details, visit.reports, visit.doctor]))
  if (visit.details === undefined) return encoder.encode(JSON.stringify([1, ...fields]))
  return encoder.encode(JSON.stringify([2, ...fields, visit.details, visit.reports]))
}

export async function signVisit(visit, key) {
  return { visit, signature: encode(await crypto.subtle.sign(signatureAlgorithm, key, visitBytes(visit))) }
}

export function verifyVisit(record, key) {
  return crypto.subtle.verify(signatureAlgorithm, key, decode(record.signature), visitBytes(record.visit))
}

const codeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function newTransferCode() {
  const symbols = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(symbols, value => codeAlphabet[value & 31]).join('').match(/.{4}/g).join('-')
}

async function transferKey(code, usages, legacy) {
  if (legacy) {
    const bytes = decode(code.trim())
    if (bytes.length !== 16) throw Error('Invalid transfer code.')
    return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, usages)
  }
  const normalized = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (normalized.length !== 16 || [...normalized].some(char => !codeAlphabet.includes(char))) {
    throw Error('Invalid transfer code.')
  }
  const key = await crypto.subtle.digest('SHA-256', encoder.encode('swasthya-transfer-v2:' + normalized))
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, usages)
}

export function isVisitQr(value) {
  return value.startsWith('swc2.') || value.startsWith('swc1.')
}

export function makeReferralCode(payload, code) {
  return payload + '~' + code.replaceAll('-', '')
}

export function readReferralCode(value) {
  const [payload, code, ...extra] = value.trim().split('~')
  if (extra.length || !/^swc2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(payload) ||
      payload.length > 2200 || !/^[0-9A-HJKMNP-TV-Z]{16}$/.test(code ?? '')) {
    throw Error('Paste the full referral code from the sending device.')
  }
  return { payload, code }
}

async function compress(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Response(stream).arrayBuffer()
}

async function decompress(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 16_384) throw Error('The visit is too large.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  return new Blob(chunks).arrayBuffer()
}

export const detailLabels = ['Prescription', 'Tablets and dosage', 'X-ray details', 'Blood test results', 'Blood pressure', 'Blood sugar', 'Other reports']
export const maxReportBytes = 2 * 1024 * 1024
export const maxReports = 4
const maxBundleLength = 16 * 1024 * 1024

function checkPdf(bytes) {
  if (bytes.length > maxReportBytes || decoder.decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw Error('Choose a PDF file of 2 MB or less.')
  }
}

export async function prepareReport(file, category) {
  if (file.size > maxReportBytes) throw Error('Each PDF must be 2 MB or less.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  checkPdf(bytes)
  const descriptor = [category, file.name.slice(0, 60), encode(await crypto.subtle.digest('SHA-256', bytes))]
  return { descriptor, data: encode(bytes) }
}

async function seal(value, code, prefix) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await transferKey(code, ['encrypt'], false)
  const json = encoder.encode(JSON.stringify(value))
  const bytes = prefix === 'swc2' ? await compress(json) : json
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)
  return [prefix, encode(iv), encode(ciphertext)].join('.')
}

export async function createReferral(record, reports = []) {
  const code = newTransferCode()
  const payload = await seal(record, code, 'swc2')
  if (payload.length > 2200) throw Error('The visit is too long for a QR. Shorten the text and attach detailed reports as PDFs.')
  const bundle = reports.length ? await seal({ record, reports }, code, 'swc-files2') : undefined
  return { code, payload, bundle }
}

export async function openReferral(payload, code) {
  const bundle = /^swc-files[12]\./.test(payload)
  if (payload.length > (bundle ? maxBundleLength : 2200)) throw Error('The referral is too large.')
  const parts = payload.split('.')
  if (parts.length !== 3 || !['swc1', 'swc2', 'swc-files1', 'swc-files2'].includes(parts[0])) {
    throw Error('Scan a SwasthyaChain visit QR or select an encrypted report file.')
  }
  let plaintext
  try {
    const key = await transferKey(code, ['decrypt'], parts[0].endsWith('1'))
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(parts[1]) }, key, decode(parts[2]))
  } catch {
    throw Error('Could not unlock this referral. Check the transfer code.')
  }
  const value = JSON.parse(decoder.decode(parts[0] === 'swc2' ? await decompress(plaintext) : plaintext))
  const { visit, signature } = bundle ? value.record : value
  validateVisit({ visit, signature })
  const reportData = bundle ? await validateReports(visit, value.reports) : undefined
  return { visit, signature, reportData }
}

export function validateVisit({ visit, signature }) {
  if (!visit || typeof signature !== 'string' ||
      !['id', 'createdAt', 'patient', 'summary', 'issuer'].every(field => typeof visit[field] === 'string') ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(visit.id) || !Number.isFinite(Date.parse(visit.createdAt)) ||
      !visit.patient.trim() || visit.patient.length > 40 || !visit.summary.trim() || visit.summary.length > 120) {
    throw Error('The referral contains an invalid visit.')
  }
  if (visit.doctor !== undefined && (typeof visit.doctor !== 'string' || !visit.doctor.trim() ||
      visit.doctor.length > 60 || !signature.startsWith('passkey1.'))) {
    throw Error('The visit contains invalid doctor approval.')
  }
  if (visit.details === undefined && visit.reports !== undefined) {
    throw Error('The referral contains unsigned report details.')
  }
  if (visit.details !== undefined &&
      (!Array.isArray(visit.details) || visit.details.length !== detailLabels.length ||
       !visit.details.every(item => typeof item === 'string' && item.length <= 80) ||
       !Array.isArray(visit.reports) || visit.reports.length > maxReports ||
       !visit.reports.every(item => Array.isArray(item) && item.length === 3 && detailLabels.includes(item[0]) &&
         typeof item[1] === 'string' && item[1].length <= 60 && /^[\w-]{43}$/.test(item[2])))) {
    throw Error('The referral contains invalid report details.')
  }
}

export async function validateReports(visit, reports) {
  if (!Array.isArray(reports) || reports.length !== (visit.reports?.length ?? 0)) {
    throw Error('The report file does not match the signed visit.')
  }
  return Promise.all(reports.map(async (data, index) => {
    if (typeof data !== 'string' || data.length > Math.ceil(maxReportBytes * 4 / 3)) {
      throw Error('Choose a PDF file of 2 MB or less.')
    }
    const bytes = decode(data)
    checkPdf(bytes)
    if (encode(await crypto.subtle.digest('SHA-256', bytes)) !== visit.reports[index][2]) {
      throw Error('A PDF does not match the signed visit.')
    }
    return data
  }))
}

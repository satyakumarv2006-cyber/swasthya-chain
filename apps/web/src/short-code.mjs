const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function normalizeShortCode(value) {
  const code = value.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return code.length === 12 && [...code].every(symbol => alphabet.includes(symbol)) ? code : null
}

export function formatShortCode(code) {
  return code.match(/.{4}/g).join('-')
}

export function generateShortCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => alphabet[byte & 31]).join('')
}

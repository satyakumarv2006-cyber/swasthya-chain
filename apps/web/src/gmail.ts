type GoogleIdentity = {
  initialize(options: { client_id: string; nonce: string; callback: (response: { credential: string }) => void }): void
  renderButton(element: HTMLElement, options: { theme: string; size: string }): void
}

const identity = () => (window as Window & { google?: { accounts: { id: GoogleIdentity } } }).google?.accounts.id

let scriptLoad: Promise<void> | undefined
function loadGoogle() {
  if (identity()) return Promise.resolve()
  return scriptLoad ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.onload = () => {
      if (identity()) resolve()
      else reject(Error('Google sign-in is unavailable.'))
    }
    script.onerror = () => {
      script.remove()
      reject(Error('Could not load Google sign-in. Check your connection.'))
    }
    document.head.append(script)
  }).catch(error => {
    scriptLoad = undefined
    throw error
  })
}

async function post(path: string, body?: object) {
  const response = await fetch(path, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || 'Gmail verification is unavailable.')
  return data
}

export async function showGmailButton(
  target: HTMLElement,
  verified: (email: string) => void,
  failed: (message: string) => void,
) {
  const [{ clientId, nonce }] = await Promise.all([post('/api/doctor/gmail/challenge'), loadGoogle()])
  if (!target.isConnected) return
  const google = identity()
  if (!google) throw Error('Google sign-in is unavailable.')
  google.initialize({
    client_id: clientId,
    nonce,
    callback: async ({ credential }) => {
      if (!target.isConnected) return
      try {
        const result = await post('/api/doctor/gmail/verify', { credential })
        if (target.isConnected) verified(result.email)
      } catch (error) {
        if (target.isConnected) failed(error instanceof Error ? error.message : 'Gmail verification failed.')
      }
    },
  })
  target.replaceChildren()
  google.renderButton(target, { theme: 'outline', size: 'large' })
}

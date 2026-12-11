import React, { useState } from 'react'
import { checkAnchor } from './anchor-verification'

const messages: Record<string, string> = {
  anchored: 'Verified on Polygon Amoy.',
  pending: 'Anchor pending.',
  unconfigured: 'Polygon Amoy verification setup is pending.',
  unavailable: 'Could not reach the verification service. Try again.',
  invalid: 'The Merkle proof does not match this visit.',
  offline: 'Connect to the internet to check Polygon Amoy.',
}

export function AnchorCheck({ visit, signature }: { visit: Parameters<typeof checkAnchor>[0]; signature: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof checkAnchor>>>()
  const [checking, setChecking] = useState(false)

  async function verify() {
    if (!navigator.onLine) {
      setResult({ status: 'offline' })
      return
    }
    setChecking(true)
    setResult(undefined)
    try {
      setResult(await checkAnchor(visit, signature))
    } catch {
      setResult({ status: 'unavailable' })
    } finally {
      setChecking(false)
    }
  }

  return <div className="report-field">
    <button type="button" onClick={verify} disabled={checking}>
      {checking ? 'Checking Polygon Amoy…' : 'Check Polygon Amoy anchor'}
    </button>
    {result && <span role="status">{messages[result.status] ?? messages.unavailable}</span>}
    {result?.txHash && <a href={'https://amoy.polygonscan.com/tx/' + result.txHash}
      target="_blank" rel="noreferrer">View transaction</a>}
  </div>
}

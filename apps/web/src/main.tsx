import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserQRCodeReader } from '@zxing/browser'
import QRCode from 'qrcode'
import { registerSW } from 'virtual:pwa-register'

registerSW()

function App() {
  const [camera, setCamera] = useState('')
  const [sample, setSample] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    QRCode.toDataURL('swasthya-chain:phase-1').then(setSample)
    navigator.serviceWorker?.ready.then(() => setReady(true))
  }, [])

  async function checkCamera() {
    try {
      setCamera('Point the camera at the sample QR on the other device.')
      const reader = new BrowserQRCodeReader()
      const controls = await reader.decodeFromConstraints(
        { video: { facingMode: 'environment' } },
        'sample-camera',
        (result, _error, scanner) => {
          if (!result) return
          scanner.stop()
          setCamera(result.getText() === 'swasthya-chain:phase-1'
            ? 'Sample QR scanned successfully.'
            : 'A QR was read. Scan the SwasthyaChain sample to finish the check.')
        },
      )
      window.setTimeout(() => controls.stop(), 30000)
    } catch {
      setCamera('Camera unavailable. Check permissions and use HTTPS.')
    }
  }

  return (
    <main style={{ maxWidth: 560, margin: '12vh auto', padding: 24, fontFamily: 'system-ui' }}>
      <h1>SwasthyaChain</h1>
      <p>{ready ? 'App cached. Try reopening in airplane mode.' : 'Offline cache is not active yet.'}</p>
      {sample && <img src={sample} width="160" height="160" alt="SwasthyaChain sample QR" />}
      <div><button onClick={checkCamera}>Scan sample QR</button></div>
      <video id="sample-camera" muted playsInline style={{ maxWidth: '100%' }} />
      <p role="status">{camera}</p>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)


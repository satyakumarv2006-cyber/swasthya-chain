import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser'
import QRCode from 'qrcode'
import { registerSW } from 'virtual:pwa-register'
import { createReferral, decode, detailLabels, maxReports, prepareReport, exportIssuer, generateIssuer, importIssuer, openReferral, signVisit, verifyVisit } from './referral.mjs'
import { runStore } from './store'
import './styles.css'

registerSW()

type Visit = { id: string; createdAt: string; patient: string; summary: string; issuer: string; details?: string[]; reports?: [string, string, string][] }
type Record = { visit: Visit; signature: string; reportData?: string[] }
type Device = { keys: CryptoKeyPair; issuer: string }
const pairingPrefix = 'swc-key1.'

async function loadDevice(): Promise<Device> {
  const stored = await runStore('settings', 'readonly', store => store.get('device'))
  if (stored) return stored
  const keys = await generateIssuer()
  const device = { keys, issuer: await exportIssuer(keys.publicKey) }
  try {
    await runStore('settings', 'readwrite', store => store.add(device, 'device'))
    return device
  } catch (error) {
    const existing = await runStore('settings', 'readonly', store => store.get('device'))
    if (existing) return existing
    throw error
  }
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function App() {
  const [ready, setReady] = useState(false)
  const [device, setDevice] = useState<Device>()
  const [pairing, setPairing] = useState('')
  const [patient, setPatient] = useState('Ramesh Demo')
  const [summary, setSummary] = useState('Demo follow-up at referral clinic.')
  const [details, setDetails] = useState<string[]>(() => detailLabels.map(() => ''))
  const [records, setRecords] = useState<Record[]>([])
  const [status, setStatus] = useState('')
  const [output, setOutput] = useState<{ code: string; image: string; bundle?: string }>()
  const [incoming, setIncoming] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const video = useRef<HTMLVideoElement>(null)

  async function refresh() {
    const visits = await runStore('visits', 'readonly', store => store.getAll()) as Record[]
    setRecords(visits.sort((a, b) => b.visit.createdAt.localeCompare(a.visit.createdAt)))
  }

  useEffect(() => {
    navigator.serviceWorker?.ready.then(() => setReady(true))
    loadDevice().then(async value => {
      setPairing(await QRCode.toDataURL(pairingPrefix + value.issuer, { width: 270 }))
      setDevice(value)
      await refresh()
    }).catch(() => setStatus('Local storage is unavailable. Check browser settings and reload.'))
  }, [])

  async function create(event: React.FormEvent) {
    event.preventDefault()
    if (!device || !patient.trim() || !summary.trim()) return
    const form = new FormData(event.currentTarget as HTMLFormElement)
    setBusy(true)
    setOutput(undefined)
    try {
      const selected = detailLabels.flatMap((category, index) => form.getAll('report-' + index)
        .filter((file): file is File => file instanceof File && file.name !== '')
        .map(file => ({ category, file })))
      if (selected.length > maxReports) throw Error('Choose up to four PDFs per visit.')
      const reports = await Promise.all(selected.map(({ file, category }) => prepareReport(file, category)))
      const visit = {
        id: crypto.randomUUID(), createdAt: new Date().toISOString(), patient: patient.trim(),
        summary: summary.trim(), issuer: device.issuer,
        details: details.map(value => value.trim()),
        reports: reports.map(report => report.descriptor),
      }
      const record = await signVisit(visit, device.keys.privateKey)
      const reportData = reports.map(report => report.data)
      const { payload, code, bundle } = await createReferral(record, reportData)
      const image = await QRCode.toDataURL(payload, { width: 460, errorCorrectionLevel: 'M' })
      await runStore('visits', 'readwrite', store => store.add({ ...record, reportData }))
      await refresh()
      setOutput({ code, image, bundle })
      setStatus('Visit signed and saved on this device.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not create the visit.')
    } finally {
      setBusy(false)
    }
  }

  async function scan(mode: 'pair' | 'visit') {
    if (!video.current) return
    setIncoming('')
    setCode('')
    setScanning(true)
    setStatus('Point the camera at the QR on the other device.')
    let timer: number | undefined
    let completed = false
    try {
      const reader = new BrowserQRCodeReader()
      const controls = await reader.decodeFromConstraints(
        { video: { facingMode: 'environment' } }, video.current,
        (result, _error, scanner: IScannerControls) => {
          if (!result) return
          window.clearTimeout(timer)
          scanner.stop()
          setScanning(false)
          completed = true
          const value = result.getText()
          if (mode === 'visit') {
            if (!value.startsWith('swc1.')) return setStatus('Scan the signed visit QR.')
            setIncoming(value)
            setStatus('QR read. Enter the transfer code to unlock and verify it.')
            return
          }
          if (!value.startsWith(pairingPrefix) || value.length > 200) {
            return setStatus('Scan the clinician’s pairing QR.')
          }
          const issuer = value.slice(pairingPrefix.length)
          importIssuer(issuer).then(key =>
            runStore('settings', 'readwrite', store => store.put(key, 'issuer:' + issuer)),
          ).then(() => setStatus('Clinician trusted on this device.'))
            .catch(() => setStatus('Could not save that clinician’s public key.'))
        },
      )
      if (!completed) timer = window.setTimeout(() => {
        controls.stop()
        setScanning(false)
        setStatus('Scan timed out. Tap the scan button to try again.')
      }, 30000)
    } catch {
      setScanning(false)
      setStatus('Camera unavailable. Allow camera access on the HTTPS app and try again.')
    }
  }

  async function selectBundle(file?: File) {
    if (!file) return
    setIncoming('')
    setCode('')
    try {
      if (file.size > 16 * 1024 * 1024) throw Error('The report file is too large.')
      const payload = await file.text()
      if (!payload.startsWith('swc-files1.')) throw Error('Choose a SwasthyaChain report file.')
      setIncoming(payload)
      setStatus('Report file selected. Enter its transfer code to verify and save.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not read the report file.')
    }
  }

  async function receive(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const record = await openReferral(incoming, code) as Record
      const key = record.visit.issuer === device?.issuer ? device.keys.publicKey :
        await runStore('settings', 'readonly', store => store.get('issuer:' + record.visit.issuer))
      if (!key) throw Error('Pair with the sending clinician before importing their visit.')
      if (!await verifyVisit(record, key)) throw Error('The visit signature is invalid.')
      try {
        await runStore('visits', 'readwrite', store => store.add(record))
        await refresh()
        setStatus('Signature verified. Visit saved on this device.')
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'ConstraintError') throw error
        if (record.reportData) {
          const existing = await runStore('visits', 'readonly', store => store.get(record.visit.id)) as Record
          if (existing.signature !== record.signature) throw Error('The report file conflicts with the saved visit.')
          await runStore('visits', 'readwrite', store => store.put(record))
          await refresh()
          setStatus('Signature verified. PDFs added to the existing visit.')
        } else {
          setStatus('Signature verified. This visit is already saved.')
        }
      }
      setIncoming('')
      setCode('')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not import this visit.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header>
        <p className="cache">{ready ? 'Offline cache ready' : 'Preparing offline cache…'}</p>
        <h1>SwasthyaChain</h1>
        <p>Use synthetic patient data for this demo.</p>
      </header>
      <section>
        <h2>Pair a clinician</h2>
        <details>
          <summary>Show this device’s pairing QR</summary>
          {pairing && <img src={pairing} alt="Clinician pairing QR" />}
        </details>
        <p>Scan the pairing QR directly from the clinician’s device.</p>
        <button disabled={!device || scanning || busy} onClick={() => scan('pair')}>Scan clinician key</button>
      </section>
      <section>
        <h2>Create a demo visit</h2>
        <form onSubmit={create}>
          <label>Patient name <input required maxLength={40} value={patient} onChange={e => setPatient(e.target.value)} /></label>
          <label>Referral summary <textarea required maxLength={120} value={summary} onChange={e => setSummary(e.target.value)} /></label>
          <fieldset>
            <legend>Prescription and reports</legend>
            <p>Add brief findings to the QR and attach detailed PDF files separately. Up to four PDFs, 2 MB each.</p>
            {detailLabels.map((label: string, index: number) => <div className="report-field" key={label}>
              <label>{label}
                <textarea rows={2} maxLength={80} value={details[index]} onChange={event =>
                  setDetails(values => values.map((value, position) => position === index ? event.target.value : value))
                } />
              </label>
              <label>{label} PDF (optional)
                <input type="file" name={'report-' + index} accept=".pdf,application/pdf" multiple />
              </label>
            </div>)}
          </fieldset>
          <button disabled={!device || scanning || busy}>Sign visit and generate QR</button>
        </form>
        {output && <div className="referral">
          <img src={output.image} alt="Encrypted signed visit QR" />
          <p>Share this transfer code directly with the receiving clinician.</p>
          <code>{output.code}</code>
          {output.bundle && <p><button type="button" onClick={() =>
            download(new Blob([output.bundle!], { type: 'application/octet-stream' }), 'visit-reports.swc')
          }>Download encrypted report file</button></p>}
        </div>}
      </section>
      <section>
        <h2>Receive a visit</h2>
        <button disabled={!device || scanning || busy} onClick={() => scan('visit')}>Scan signed visit</button>
        <label>Or open an encrypted report file
          <input type="file" accept=".swc" disabled={!device || scanning || busy} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            void selectBundle(file)
          }} />
        </label>
        <video ref={video} hidden={!scanning} muted playsInline />
        {incoming && <form onSubmit={receive}>
          <label>Transfer code <input required autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} /></label>
          <button disabled={busy}>Verify and save</button>
        </form>}
      </section>
      {status && <p role="status">{status}</p>}
      <section>
        <h2>Visits on this device</h2>
        {records.length === 0 ? <p>No visits saved.</p> : <ul>{records.map(({ visit, reportData }) => <li key={visit.id}>
          <strong>{visit.patient}</strong>
          <div>{visit.summary}</div>
          {detailLabels.map((label: string, index: number) => {
            const value = visit.details?.[index]
            const files = visit.reports?.map(([category, name], position) => ({ category, name, position }))
              .filter(file => file.category === label)
            if (!value && !files?.length) return null
            return <div className="report-field" key={label}>
              <strong>{label}</strong>
              {value && <div>{value}</div>}
              {files?.map(({ name, position }) => {
                const data = reportData?.[position]
                return data ? <button key={position} type="button" onClick={() =>
                  download(new Blob([decode(data)], { type: 'application/pdf' }), name)
                }>Download {name}</button> : <div key={position}>{name} · import the report file to open</div>
              })}
            </div>
          })}
          <time dateTime={visit.createdAt}>{new Date(visit.createdAt).toLocaleString()}</time>
        </li>)}</ul>}
      </section>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

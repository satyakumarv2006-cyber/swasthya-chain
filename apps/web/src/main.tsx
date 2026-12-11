import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser'
import QRCode from 'qrcode'
import { registerSW } from 'virtual:pwa-register'
import { createReferral, decode, isVisitQr, makeReferralCode, readReferralCode, detailLabels, maxReports, prepareReport, importIssuer, openReferral, verifyVisit } from './referral.mjs'
import { approveVisit, registerDoctor, unlockDoctor, verifyApproval, type Doctor } from './passkey'
import { normalizeShortCode } from './short-code.mjs'
import { showGmailButton } from './gmail'
import { runStore } from './store'
import { syncPendingVisits, type SyncState } from './sync'
import { AnchorCheck } from './AnchorCheck'
import './styles.css'

registerSW()

type Visit = { id: string; createdAt: string; patient: string; summary: string; issuer: string; doctor?: string; details?: string[]; reports?: [string, string, string][] }
type DoctorProfile = Doctor & { verifiedEmail?: string }
type Record = { visit: Visit; signature: string; reportData?: string[]; syncState?: SyncState; shortCode?: string; expiresAt?: string }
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
  const [doctor, setDoctor] = useState<Doctor>()
  const [profiles, setProfiles] = useState<DoctorProfile[]>([])
  const [selectedProfile, setSelectedProfile] = useState('')
  const [registering, setRegistering] = useState(false)
  const [verifiedEmail, setVerifiedEmail] = useState('')
  const [gmailReady, setGmailReady] = useState(false)
  const gmailButton = useRef<HTMLDivElement>(null)
  const [doctorUnlocked, setDoctorUnlocked] = useState(false)
  const [profileReady, setProfileReady] = useState(false)
  const [screen, setScreen] = useState<'home' | 'doctor' | 'viewer'>(() =>
    location.hash === '#doctor' ? 'doctor' : location.hash === '#viewer' ? 'viewer' : 'home',
  )
  const [viewed, setViewed] = useState<Record>()
  const [formVersion, setFormVersion] = useState(0)
  const [patient, setPatient] = useState('')
  const [summary, setSummary] = useState('')
  const [details, setDetails] = useState<string[]>(() => detailLabels.map(() => ''))
  const [records, setRecords] = useState<Record[]>([])
  const [status, setStatus] = useState('')
  const [output, setOutput] = useState<{ image: string; visitId: string; referralCode: string }>()
  const activeVisit = records.find(record => record.visit.id === output?.visitId)
  const [pastedReferral, setPastedReferral] = useState('')
  const [incoming, setIncoming] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const lastReferral = useRef<{ code: string; record: Record; expiresAt: number } | undefined>(undefined)
  const syncing = useRef(false)
  const qrDialog = useRef<HTMLDialogElement>(null)
  const video = useRef<HTMLVideoElement>(null)

  function openScreen(next: 'home' | 'doctor' | 'viewer') {
    if (next !== 'doctor') {
      setVerifiedEmail('')
      setGmailReady(false)
      setRegistering(false)
    }
    if (next !== 'viewer') lastReferral.current = undefined
    history.replaceState(null, '', next === 'home' ? location.pathname + location.search : '#' + next)
    setScreen(next)
  }

  function resetDoctorForm() {
    setPatient('')
    setSummary('')
    setDetails(detailLabels.map(() => ''))
    setOutput(undefined)
    setFormVersion(version => version + 1)
    setStatus('')
  }

  function resetViewer() {
    setViewed(undefined)
    setIncoming('')
    setCode('')
    setPastedReferral('')
    setStatus('')
  }

  async function refresh() {
    const visits = await runStore('visits', 'readonly', store => store.getAll()) as Record[]
    setRecords(visits.sort((a, b) => b.visit.createdAt.localeCompare(a.visit.createdAt)))
  }

  async function syncVisits() {
    if (!navigator.onLine || syncing.current) return
    syncing.current = true
    try {
      await syncPendingVisits()
    } catch {
      // Network interruptions leave pending visits queued for the next attempt.
    } finally {
      syncing.current = false
      await refresh().catch(() => setStatus('Could not read saved visits.'))
    }
  }

  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'visible') void syncVisits()
    }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    const interval = window.setInterval(resume, 30_000)
    resume()
    return () => {
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
      window.clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    navigator.serviceWorker?.ready.then(() => setReady(true))
    Promise.all([
      runStore('settings', 'readonly', store => store.get('doctor')),
      runStore('settings', 'readonly', store => store.getAll(IDBKeyRange.bound('doctor:', 'doctor;'))),
    ]).then(async ([legacy, enrolled]) => {
      const available = legacy ? [legacy, ...enrolled] : enrolled
      setProfiles(available)
      setSelectedProfile(available[0]?.id ?? '')
      await refresh()
    }).catch(() => setStatus('Local storage is unavailable. Check browser settings and reload.'))
      .finally(() => setProfileReady(true))
  }, [])

  async function startGmailVerification() {
    const target = gmailButton.current
    if (!target) return
    setBusy(true)
    setStatus('')
    setGmailReady(false)
    try {
      await showGmailButton(target, email => {
        setVerifiedEmail(email)
        setStatus('')
      }, message => {
        target.replaceChildren()
        setGmailReady(false)
        setStatus(message)
      })
      setGmailReady(true)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Gmail verification failed.')
    } finally {
      setBusy(false)
    }
  }

  async function enroll(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    const phone = String(form.get('phone')).trim()
    const registration = String(form.get('registration')).trim()
    if (!name || !phone || !registration || !verifiedEmail) return
    if (profiles.some(profile => profile.verifiedEmail?.toLowerCase() === verifiedEmail.toLowerCase())) {
      setStatus('This Gmail address already has a doctor profile on this device. Use passkey sign-in.')
      return
    }
    setBusy(true)
    try {
      const profile = { ...await registerDoctor(name, phone, registration), verifiedEmail }
      await runStore('settings', 'readwrite', store => store.add(profile, 'doctor:' + verifiedEmail.toLowerCase()))
      setProfiles(current => [...current, profile])
      setSelectedProfile(profile.id)
      setRegistering(false)
      setVerifiedEmail('')
      setGmailReady(false)
      setDoctor(profile)
      setDoctorUnlocked(true)
      setStatus('Demo doctor passkey registered on this device.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Doctor enrollment failed.')
    } finally {
      setBusy(false)
    }
  }

  async function signIn() {
    const profile = profiles.find(item => item.id === selectedProfile)
    if (!profile) return
    setBusy(true)
    try {
      await unlockDoctor(profile)
      setDoctor(profile)
      setDoctorUnlocked(true)
      setStatus('')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not unlock Doctor Workspace.')
    } finally {
      setBusy(false)
    }
  }

  function logout() {
    setDoctorUnlocked(false)
    setDoctor(undefined)
    setRegistering(false)
    resetDoctorForm()
    openScreen('doctor')
  }

  async function create(event: React.FormEvent) {
    event.preventDefault()
    if (!doctor || !doctorUnlocked || !patient.trim() || !summary.trim()) return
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
        summary: summary.trim(), issuer: doctor.issuer, doctor: doctor.name,
        details: details.map(value => value.trim()),
        reports: reports.map(report => report.descriptor),
      }
      const record = await approveVisit(visit, doctor)
      const reportData = reports.map(report => report.data)
      const { payload, code } = await createReferral(record)
      const referralCode = makeReferralCode(payload, code)
      const image = await QRCode.toDataURL(referralCode, { scale: 8, margin: 4, errorCorrectionLevel: 'M' })
      await runStore('visits', 'readwrite', store => store.add({ ...record, reportData, syncState: 'pending' }))
      await refresh()
      setOutput({ image, visitId: visit.id, referralCode })
      setStatus('Visit signed, saved, and queued for sync.')
      void syncVisits()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not create the visit.')
    } finally {
      setBusy(false)
    }
  }

  async function scan() {
    if (!video.current) return
    setViewed(undefined)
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
          if (value.includes('~')) {
            void receiveCode(value)
            return
          }
          if (!isVisitQr(value)) return setStatus('Scan the signed visit QR.')
          setIncoming(value)
          setStatus('QR read. Enter the transfer code to open the visit.')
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

  async function receiveCode(value: string) {
    try {
      const { payload, code: unlockCode } = readReferralCode(value)
      await receive(payload, unlockCode)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Invalid referral code.')
    }
  }

  async function showVerifiedRecord(record: Record) {
    const valid = record.signature.startsWith('passkey1.')
      ? await verifyApproval(record.visit, record.signature)
      : await verifyVisit(record, await importIssuer(record.visit.issuer))
    if (!valid) throw Error('The visit signature is invalid.')
    setViewed(current => current?.signature === record.signature && !record.reportData ? current : record)
    setStatus('Device signature verified.')
    setIncoming('')
    setCode('')
    setPastedReferral('')
  }

  async function receive(payload: string, unlockCode: string) {
    setBusy(true)
    try {
      await showVerifiedRecord(await openReferral(payload, unlockCode) as Record)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not open this visit.')
    } finally {
      setBusy(false)
    }
  }

  async function openEnteredCode(value: string) {
    setViewed(undefined)
    setIncoming('')
    setCode('')
    if (value.trim().startsWith('swc2.')) {
      await receiveCode(value)
      return
    }
    const lookupCode = normalizeShortCode(value)
    if (!lookupCode) {
      setStatus('Enter the 12-character referral code.')
      return
    }
    if (!navigator.onLine) {
      const cached = lastReferral.current
      if (cached?.code === lookupCode && cached.expiresAt > Date.now()) {
        try {
          await showVerifiedRecord(cached.record)
        } catch {
          lastReferral.current = undefined
          setStatus('Could not verify the cached referral. Scan the QR to try again.')
        }
      } else {
        setStatus('This short code needs a first lookup online. Scan the QR or paste the full offline code.')
      }
      return
    }
    setBusy(true)
    setViewed(undefined)
    setStatus('Looking up the referral…')
    try {
      const response = await fetch('/api/referrals/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: lookupCode }),
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status === 404) throw Error('Referral code not found or expired.')
      if (!response.ok) throw Error('Could not look up the referral. Try again or scan the QR.')
      const record = await response.json() as Record
      await showVerifiedRecord(record)
      const expiresAt = Date.parse(record.expiresAt ?? '')
      if (expiresAt > Date.now()) lastReferral.current = { code: lookupCode, record, expiresAt }
    } catch (error) {
      setStatus(error instanceof TypeError ? 'Could not connect. Try again or scan the QR.' :
        error instanceof Error ? error.message : 'Could not open this referral.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header>
        <p className="cache">{ready ? 'Offline cache ready' : 'Preparing offline cacheâ€¦'}</p>
        <h1>SwasthyaChain</h1>
        <p>Use synthetic patient data for this demo.</p>
      </header>
      {screen === 'home' && <nav aria-label="Choose a workspace">
        <div className="qr-actions">
          <button type="button" onClick={() => openScreen('doctor')}>Doctor Workspace</button>
          <button type="button" onClick={() => openScreen('viewer')}>View Medical Record</button>
        </div>
      </nav>}
      {screen !== 'home' && <button disabled={busy || scanning} onClick={() => {
        resetViewer()
        resetDoctorForm()
        setDoctorUnlocked(false)
        openScreen('home')
      }}>Back to home</button>}
      {screen === 'doctor' && profileReady && registering && <section>
        <h2>Register a demo doctor</h2>
        <button type="button" disabled={busy} onClick={() => {
          setRegistering(false)
          setVerifiedEmail('')
          setGmailReady(false)
          setStatus('')
        }}>Back to doctor access</button>
        {verifiedEmail ? <p>Verified Gmail: {verifiedEmail}</p> : <>
          {!gmailReady && <button type="button" disabled={busy} onClick={startGmailVerification}>Verify Gmail</button>}
          <div ref={gmailButton} />
        </>}
        <form onSubmit={enroll}>
          <label>Doctor name <input name="name" required maxLength={60} /></label>
          <label>Phone number <input name="phone" type="tel" required maxLength={24} /></label>
          <label>Medical registration number <input name="registration" required maxLength={40} /></label>
          <button disabled={busy || scanning || !verifiedEmail}>Register with passkey</button>
        </form>
      </section>}
      {screen === 'doctor' && profileReady && !doctorUnlocked && !registering && <section>
        <h2>Doctor Workspace</h2>
        {profiles.length > 0 && <>
          {profiles.length > 1 && <label>Doctor profile
            <select value={selectedProfile} disabled={busy} onChange={event => setSelectedProfile(event.target.value)}>
              {profiles.map(profile => <option key={profile.id} value={profile.id}>
                {profile.name} · {profile.registration}
              </option>)}
            </select>
          </label>}
          <button disabled={busy} onClick={signIn}>Sign in with passkey</button>
        </>}
        <button type="button" disabled={busy} onClick={() => {
          setStatus('')
          setRegistering(true)
        }}>New registration</button>
      </section>}
      {screen === 'doctor' && doctor && doctorUnlocked && <section>
        <h2>Create a demo visit</h2>
        <p>{doctor.name}</p>
        <button type="button" disabled={busy} onClick={logout}>Log out</button>
        {!output && <form key={formVersion} onSubmit={create}>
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
          <button disabled={busy}>Approve and generate referral</button>
        </form>}
        {output && <div className="referral">
          <img src={output.image} alt="Encrypted signed visit QR" />
          {activeVisit?.shortCode ? (
            <p>Online referral code <strong><code>{activeVisit.shortCode}</code></strong></p>
          ) : activeVisit?.syncState === 'rejected' ? (
            <p>Upload rejected. Share the QR to open this visit.</p>
          ) : (
            <p>The online referral code will appear after sync. You can share the QR now.</p>
          )}
          <p>Share the QR or referral code privately.</p>
          <div className="qr-actions">
            <button type="button" onClick={() => qrDialog.current?.showModal()}>Enlarge QR</button>
          </div>
          <details>
            <summary>Full offline referral code</summary>
            <button type="button" onClick={async () => {
              try {
                await navigator.clipboard.writeText(output.referralCode)
                setStatus('Referral code copied.')
              } catch {
                setStatus('Copy unavailable. Select the full referral code below.')
              }
            }}>Copy referral code</button>
            <textarea aria-label="Full referral code" readOnly value={output.referralCode}
              onFocus={event => event.currentTarget.select()} />
          </details>
          <dialog ref={qrDialog} className="qr-dialog">
            <form method="dialog"><button>Close QR</button></form>
            <img src={output.image} alt="Enlarged encrypted visit QR" />
          </dialog>
          <p><button type="button" onClick={resetDoctorForm}>Clear recent patient details</button></p>
        </div>}
      </section>}
      {screen === 'viewer' && <section>
        <h2>View Medical Record</h2>
        <p>Doctor identity is unverified in this demo.</p>
        <button disabled={scanning || busy} onClick={scan}>Scan signed visit</button>
        <details>
          <summary>Enter a referral code</summary>
          <form onSubmit={event => {
          event.preventDefault()
          void openEnteredCode(pastedReferral)
        }}>
          <label>Referral code
            <input autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={2250}
              placeholder="XXXX-XXXX-XXXX" required value={pastedReferral}
              onChange={event => setPastedReferral(event.target.value)} />
          </label>
          <button disabled={scanning || busy}>Open referral</button>
        </form>
        </details>
        <video ref={video} hidden={!scanning} muted playsInline />
        {incoming && <form onSubmit={event => { event.preventDefault(); void receive(incoming, code) }}>
          <label>Transfer code <input required autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} /></label>
          <button disabled={busy || scanning}>Open record</button>
        </form>}
      </section>}
      {status && <p role="status">{status}</p>}
      {(screen === 'doctor' && doctor && doctorUnlocked || screen === 'viewer' && viewed) && <section>
        <h2>{screen === 'doctor' ? 'Visits on this device' : 'Medical record'}</h2>
        {screen === 'viewer' && <button disabled={busy || scanning} onClick={resetViewer}>View another record</button>}
        <ul>{(screen === 'viewer' ? (viewed ? [viewed] : []) : records.filter(record => record.syncState && record.visit.issuer === doctor?.issuer))
          .map(({ visit, signature, reportData, syncState, shortCode, expiresAt }) => <li key={visit.id}>
          <strong>{visit.patient}</strong>
          <div>{visit.summary}</div>
          {syncState && <div>{{
            pending: 'Waiting to sync',
            synced: 'Synced to cloud',
            rejected: 'Upload rejected',
          }[syncState]}</div>}
          {shortCode && expiresAt && Date.parse(expiresAt) > Date.now() &&
            <div>Online referral code <code>{shortCode}</code></div>}
          {visit.doctor && <div>Submitted by {visit.doctor}</div>}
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
                }>Download {name}</button> : <div key={position}>{name} Â· import the report file to open</div>
              })}
            </div>
          })}
          {screen === 'viewer' && <AnchorCheck key={signature} visit={visit} signature={signature} />}
          <time dateTime={visit.createdAt}>{new Date(visit.createdAt).toLocaleString()}</time>
        </li>)}</ul>
      </section>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

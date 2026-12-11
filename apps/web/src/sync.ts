import { runStore } from './store'
import { normalizeShortCode } from './short-code.mjs'

export type SyncState = 'pending' | 'synced' | 'rejected'

export async function syncPendingVisits() {
  const records = await runStore('visits', 'readonly', store => store.getAll())
  for (const record of records) {
    if (record.syncState !== 'pending') continue
    const response = await fetch('/api/visits/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visit: record.visit, signature: record.signature, reportData: record.reportData }),
      signal: AbortSignal.timeout(60_000),
    })
    if ([400, 409, 413].includes(response.status)) {
      await runStore('visits', 'readwrite', store => store.put({ ...record, syncState: 'rejected' }))
      continue
    }
    if (!response.ok) return
    const { id, referralCode, expiresAt } = await response.json()
    if (id !== record.visit.id || typeof referralCode !== 'string' ||
        !normalizeShortCode(referralCode) || !Number.isFinite(Date.parse(expiresAt))) return
    await runStore('visits', 'readwrite', store => store.put({ ...record, syncState: 'synced', shortCode: referralCode, expiresAt }))
  }
}

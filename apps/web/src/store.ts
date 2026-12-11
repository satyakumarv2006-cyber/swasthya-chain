const db = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('swasthya-demo', 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('settings')
    request.result.createObjectStore('visits', { keyPath: 'visit.id' })
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

export async function runStore<T>(
  name: 'settings' | 'visits',
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const connection = await db
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(name, mode)
    const request = operation(transaction.objectStore(name))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })
}

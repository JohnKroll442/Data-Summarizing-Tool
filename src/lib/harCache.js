/**
 * IndexedDB-backed cache for parsed HAR captures.
 *
 * Mirrors [csvCache.js](./csvCache.js): same `openDb`/`withStore` helpers and
 * the same resolve-on-failure contract so private-browsing / unavailable
 * IndexedDB degrades to "no cache" rather than crashing. Kept in a SEPARATE
 * database from the CSV cache because the payloads and lifecycles differ.
 *
 * We persist only the DERIVED artifacts (model, rows, widgetNames,
 * perfLogEvents) — never the raw ~GB HAR, which is discarded right after parse.
 * One record holds the whole recent ring:
 *   { recentHars: [meta...], bundlesById: { [id]: bundle } }
 *   meta   = { id, fileName, fileSize, uploadedAt, callCount, batchCount }
 *   bundle = { model, rows, widgetNames, perfLogEvents, fileName, fileSize }
 *
 * Surface:
 *   loadHarCache(): Promise<{ recentHars, bundlesById } | null>
 *   saveHarCache(payload): Promise<void>
 *   clearHarCache(): Promise<void>
 */

const DB_NAME = 'harDataCache'
const STORE_NAME = 'kv'
const KEY = 'v1'

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('open failed'))
    req.onblocked = () => reject(new Error('open blocked'))
  })
}

function withStore(mode, run) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode)
        const store = tx.objectStore(STORE_NAME)
        let result
        tx.oncomplete = () => {
          db.close()
          resolve(result)
        }
        tx.onerror = () => {
          db.close()
          reject(tx.error ?? new Error('tx failed'))
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error ?? new Error('tx aborted'))
        }
        try {
          const req = run(store)
          if (req && 'onsuccess' in req) {
            req.onsuccess = () => { result = req.result }
          }
        } catch (err) {
          reject(err)
        }
      })
  )
}

export function loadHarCache() {
  return withStore('readonly', (store) => store.get(KEY))
    .then((value) => value ?? null)
    .catch(() => null)
}

export function saveHarCache(payload) {
  return withStore('readwrite', (store) => store.put(payload, KEY))
    .then(() => undefined)
    .catch(() => undefined)
}

export function clearHarCache() {
  return withStore('readwrite', (store) => store.delete(KEY))
    .then(() => undefined)
    .catch(() => undefined)
}

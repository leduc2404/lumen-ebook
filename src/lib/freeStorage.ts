import {
  Bytes,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore'
import {
  deleteObject,
  getBlob,
  getDownloadURL,
  ref as storageRef,
  uploadBytesResumable,
  type FirebaseStorage,
} from 'firebase/storage'
import { extensionForFormat, mimeTypeForFormat } from '@/lib/formats'
import type { BookFormat } from '@/lib/types'

export type CloudStorageProvider = 'firestore' | 'supabase' | 'firebase'

export const FIRESTORE_CHUNK_SCHEME = 'firestore-chunk://'
export const FIRESTORE_STORAGE_PREFIX = 'firestore://'
export const SUPABASE_STORAGE_PREFIX = 'supabase://'

/** 680 KiB binary chunks stay comfortably below Firestore's 1 MiB document ceiling. */
const FIRESTORE_CHUNK_BYTES = 680 * 1024
/** Reasonable single-file cap for free Spark Firestore chunk storage (~120 chunks). */
const MAX_FIRESTORE_PDF_BYTES = 80 * 1024 * 1024
const CHUNK_CONCURRENCY = 4

interface ChunkManifestDoc {
  ownerId: string
  chunkSize: number
  chunkCount: number
  totalBytes: number
  contentType: string
  updatedAt: number
}

interface SupabaseConfig {
  url: string
  anonKey: string
  bucket: string
}

function readSupabaseConfig(): SupabaseConfig | null {
  const env = import.meta.env as Record<string, string | undefined>
  const url = (env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  const anonKey = (env.VITE_SUPABASE_ANON_KEY ?? '').trim()
  const bucket = (env.VITE_SUPABASE_BUCKET ?? 'lumen-books').trim() || 'lumen-books'
  if (!url || !anonKey) return null
  return { url, anonKey, bucket }
}

export function isSupabaseConfigured(): boolean {
  return readSupabaseConfig() !== null
}

/**
 * Resolves the active free/configured storage provider for newly uploaded PDFs.
 * - `'supabase'` when `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` are set (1 GB free, CDN URLs).
 * - `'firestore'` by default on Firebase Spark free tier (no billing card, no 7-day sleep).
 * - `'firebase'` only if `VITE_STORAGE_PROVIDER=firebase` is explicitly requested (Blaze plan).
 */
export function getActiveStorageProvider(): CloudStorageProvider {
  const env = import.meta.env as Record<string, string | undefined>
  const explicit = (env.VITE_STORAGE_PROVIDER ?? 'auto').trim().toLowerCase()
  if (explicit === 'firebase') return 'firebase'
  if (explicit === 'supabase') {
    if (isSupabaseConfigured()) return 'supabase'
    return 'firestore'
  }
  if (explicit === 'firestore') return 'firestore'
  return isSupabaseConfigured() ? 'supabase' : 'firestore'
}

export function isFirestoreChunkUri(value?: string | null): boolean {
  return Boolean(
    value &&
      (value.startsWith(FIRESTORE_CHUNK_SCHEME) || value.startsWith(FIRESTORE_STORAGE_PREFIX)),
  )
}

function stripFirestorePrefix(uri: string): string {
  if (uri.startsWith(FIRESTORE_CHUNK_SCHEME)) {
    return uri.slice(FIRESTORE_CHUNK_SCHEME.length)
  }
  if (uri.startsWith(FIRESTORE_STORAGE_PREFIX)) {
    return uri.slice(FIRESTORE_STORAGE_PREFIX.length)
  }
  return uri
}

function parseDocSegments(docPath: string): [string, ...string[]] {
  const clean = docPath.replace(/^\/+|\/+$/g, '')
  const parts = clean.split('/').filter(Boolean)
  if (parts.length < 2 || parts.length % 2 !== 0) {
    throw new Error('Đường dẫn tài liệu Firestore không hợp lệ.')
  }
  return parts as [string, ...string[]]
}

async function runPool<T>(
  count: number,
  concurrency: number,
  worker: (index: number) => Promise<T>,
): Promise<T[]> {
  const results = new Array<T>(count)
  let nextIndex = 0
  const runners = Array.from({ length: Math.min(concurrency, count) }, async () => {
    while (nextIndex < count) {
      const idx = nextIndex
      nextIndex += 1
      results[idx] = await worker(idx)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * Lightweight 1-read check verifying whether intact chunks already exist in Firestore
 * for `storageOrCloudUri` without re-uploading every PDF slice.
 */
export async function hasIntactFirestoreChunks(
  firestore: Firestore,
  storageOrCloudUri: string,
  expectedBytes: number,
): Promise<boolean> {
  if (!isFirestoreChunkUri(storageOrCloudUri)) return false
  try {
    const docPath = stripFirestorePrefix(storageOrCloudUri)
    const parts = parseDocSegments(docPath)
    const manifestSnap = await getDoc(doc(collection(firestore, ...parts, 'chunks'), 'manifest'))
    if (!manifestSnap.exists()) return false
    const manifest = manifestSnap.data() as Partial<ChunkManifestDoc>
    return (
      Number(manifest.totalBytes ?? 0) === expectedBytes &&
      Number(manifest.chunkCount ?? 0) > 0
    )
  } catch {
    return false
  }
}

/**
 * Deletes every document inside `<docPath>/chunks` in Firestore batches.
 */
export async function deleteFirestoreChunks(
  firestore: Firestore,
  storageOrCloudUri: string,
): Promise<void> {
  const docPath = stripFirestorePrefix(storageOrCloudUri)
  const parts = parseDocSegments(docPath)
  const chunksCol = collection(firestore, ...parts, 'chunks')
  const snap = await getDocs(chunksCol)
  if (snap.empty) return

  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = writeBatch(firestore)
    for (const d of snap.docs.slice(i, i + 400)) {
      batch.delete(d.ref)
    }
    await batch.commit()
  }
}

/**
 * Uploads a PDF blob as raw binary `Bytes` chunks into Firestore (`.../chunks/{manifest,c_*}`).
 * Works on the 100% free Firebase Spark plan without a billing card or extra service.
 */
export async function uploadChunksToFirestore(
  blob: Blob,
  docPath: string,
  ownerId: string,
  firestore: Firestore,
  onProgress?: (percent: number) => void,
): Promise<{ storagePath: string; cloudUrl: string }> {
  if (blob.size <= 0) {
    throw new Error('Tệp PDF trống nên không thể tải lên.')
  }
  if (blob.size > MAX_FIRESTORE_PDF_BYTES) {
    throw new Error(
      'Tệp PDF vượt quá giới hạn 80 MB của lưu trữ miễn phí Firestore. Hãy cấu hình Supabase Storage miễn phí trong .env hoặc chọn tệp nhỏ hơn.',
    )
  }

  const parts = parseDocSegments(docPath)
  const chunksCol = collection(firestore, ...parts, 'chunks')
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / FIRESTORE_CHUNK_BYTES))

  // Remove stale tail chunks if the PDF was replaced by a smaller version.
  const existingManifest = await getDoc(doc(chunksCol, 'manifest')).catch(() => null)
  const prevCount = existingManifest?.exists()
    ? Number((existingManifest.data() as Partial<ChunkManifestDoc>).chunkCount ?? 0)
    : 0

  let uploadedBytes = 0
  onProgress?.(1)

  await runPool(chunkCount, CHUNK_CONCURRENCY, async (index) => {
    const start = index * FIRESTORE_CHUNK_BYTES
    const end = Math.min(bytes.byteLength, start + FIRESTORE_CHUNK_BYTES)
    const slice = bytes.subarray(start, end)
    await setDoc(doc(chunksCol, `c_${index}`), {
      ownerId,
      index,
      size: slice.byteLength,
      data: Bytes.fromUint8Array(slice),
    })
    uploadedBytes += slice.byteLength
    onProgress?.(Math.min(96, Math.max(2, Math.round((uploadedBytes / bytes.byteLength) * 96))))
  })

  const manifest: ChunkManifestDoc = {
    ownerId,
    chunkSize: FIRESTORE_CHUNK_BYTES,
    chunkCount,
    totalBytes: bytes.byteLength,
    contentType: blob.type || 'application/pdf',
    updatedAt: Date.now(),
  }
  await setDoc(doc(chunksCol, 'manifest'), manifest)

  if (prevCount > chunkCount) {
    const batch = writeBatch(firestore)
    for (let i = chunkCount; i < prevCount; i += 1) {
      batch.delete(doc(chunksCol, `c_${i}`))
    }
    await batch.commit().catch(() => undefined)
  }

  onProgress?.(100)
  const normalizedPath = parts.join('/')
  return {
    storagePath: `${FIRESTORE_STORAGE_PREFIX}${normalizedPath}`,
    cloudUrl: `${FIRESTORE_CHUNK_SCHEME}${normalizedPath}`,
  }
}

export async function downloadChunksFromFirestore(
  uri: string,
  firestore: Firestore,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  const docPath = stripFirestorePrefix(uri)
  const parts = parseDocSegments(docPath)
  const chunksCol = collection(firestore, ...parts, 'chunks')

  const manifestSnap = await getDoc(doc(chunksCol, 'manifest'))
  if (!manifestSnap.exists()) {
    throw new Error('Không tìm thấy dữ liệu tệp PDF trên đám mây.')
  }
  const manifest = manifestSnap.data() as Partial<ChunkManifestDoc>
  const chunkCount = Number(manifest.chunkCount ?? 0)
  const totalBytes = Number(manifest.totalBytes ?? 0)
  if (!Number.isFinite(chunkCount) || chunkCount <= 0) {
    throw new Error('Dữ liệu PDF đám mây không hợp lệ hoặc chưa tải lên hoàn tất.')
  }

  let received = 0
  onProgress?.(2)

  const chunkBuffers = await runPool(chunkCount, CHUNK_CONCURRENCY, async (index) => {
    const snap = await getDoc(doc(chunksCol, `c_${index}`))
    if (!snap.exists()) {
      throw new Error(`Thiếu phần dữ liệu #${index + 1} của tệp PDF trên đám mây.`)
    }
    const raw = (snap.data() as { data?: Bytes }).data
    if (!raw || typeof raw.toUint8Array !== 'function') {
      throw new Error(`Phần dữ liệu #${index + 1} bị hỏng.`)
    }
    const uint8 = new Uint8Array(raw.toUint8Array())
    received += uint8.byteLength
    if (totalBytes > 0) {
      onProgress?.(Math.min(99, Math.round((received / totalBytes) * 100)))
    } else {
      onProgress?.(Math.min(99, Math.round(((index + 1) / chunkCount) * 100)))
    }
    return uint8
  })

  onProgress?.(100)
  return new Blob(chunkBuffers, { type: manifest.contentType || 'application/pdf' })
}

/* ------------------------------------------------------------------ */
/* Supabase Storage (optional 1 GB free object storage, no card)      */
/* ------------------------------------------------------------------ */

function encodeStorageSegments(objectPath: string) {
  return objectPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

async function uploadToSupabase(
  blob: Blob,
  uid: string,
  bookId: string,
  config: SupabaseConfig,
  format?: BookFormat | null,
  onProgress?: (percent: number) => void,
): Promise<{ storagePath: string; cloudUrl: string }> {
  const ext = extensionForFormat(format)
  const contentType = blob.type || mimeTypeForFormat(format)
  const objectPath = `users/${uid}/books/${bookId}${ext}`
  const encodedPath = encodeStorageSegments(objectPath)
  const uploadEndpoint = `${config.url}/storage/v1/object/${encodeURIComponent(config.bucket)}/${encodedPath}`

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', uploadEndpoint, true)
    xhr.setRequestHeader('apikey', config.anonKey)
    xhr.setRequestHeader('Authorization', `Bearer ${config.anonKey}`)
    xhr.setRequestHeader('x-upsert', 'true')
    xhr.setRequestHeader('Content-Type', contentType)

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)))
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve()
        return
      }
      if (xhr.status === 413) {
        reject(new Error('Tệp PDF vượt quá giới hạn 50 MB/tệp của Supabase Free tier.'))
        return
      }
      reject(
        new Error(
          `Supabase Storage trả về mã ${xhr.status}. Hãy kiểm tra tên bucket "${config.bucket}" và Storage Policy (anon INSERT/SELECT).`,
        ),
      )
    }
    xhr.onerror = () => {
      reject(new Error('Không kết nối được tới Supabase Storage.'))
    }
    xhr.send(blob)
  })

  const cloudUrl = `${config.url}/storage/v1/object/public/${encodeURIComponent(config.bucket)}/${encodedPath}`
  return {
    storagePath: `${SUPABASE_STORAGE_PREFIX}${config.bucket}/${objectPath}`,
    cloudUrl,
  }
}

async function deleteFromSupabase(storagePath: string): Promise<void> {
  const config = readSupabaseConfig()
  if (!config) return
  const withoutPrefix = storagePath.slice(SUPABASE_STORAGE_PREFIX.length)
  const slashIdx = withoutPrefix.indexOf('/')
  if (slashIdx <= 0) return
  const bucket = withoutPrefix.slice(0, slashIdx)
  const objectPath = withoutPrefix.slice(slashIdx + 1)

  await fetch(`${config.url}/storage/v1/object/${encodeURIComponent(bucket)}`, {
    method: 'DELETE',
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${config.anonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prefixes: [objectPath] }),
  }).catch(() => undefined)
}

/* ------------------------------------------------------------------ */
/* HTTP Blob Fetch + Unified Router                                    */
/* ------------------------------------------------------------------ */

export async function fetchHttpBlobWithProgress(
  url: string,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  let response: Response
  try {
    response = await fetch(url)
  } catch {
    throw new Error('Không tải được tệp PDF từ đám mây. Hãy kiểm tra kết nối mạng hoặc CORS.')
  }
  if (!response.ok) throw new Error('Không thể tải tệp PDF từ đám mây.')

  const total = Number(response.headers.get('content-length') || 0)
  if (!response.body || !total || !onProgress) {
    const blob = await response.blob()
    onProgress?.(100)
    return blob
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let received = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(new Uint8Array(value))
      received += value.byteLength
      onProgress(Math.min(99, Math.round((received / total) * 100)))
    }
  }
  onProgress(100)
  return new Blob(chunks, {
    type: response.headers.get('content-type') || 'application/octet-stream',
  })
}

export async function uploadPdfToFreeCloud(params: {
  blob: Blob
  uid: string
  bookId: string
  title: string
  fileName: string
  format?: BookFormat | null
  firestore: Firestore
  storage: FirebaseStorage
  onProgress?: (percent: number) => void
}): Promise<{ storagePath: string; cloudUrl: string }> {
  const provider = getActiveStorageProvider()

  if (provider === 'supabase') {
    const config = readSupabaseConfig()
    if (config) {
      return uploadToSupabase(
        params.blob,
        params.uid,
        params.bookId,
        config,
        params.format,
        params.onProgress,
      )
    }
  }

  if (provider === 'firebase') {
    const ext = extensionForFormat(params.format)
    const contentType = params.blob.type || mimeTypeForFormat(params.format)
    const path = `users/${params.uid}/books/${params.bookId}${ext}`
    const fileRef = storageRef(params.storage, path)
    const uploadTask = uploadBytesResumable(fileRef, params.blob, {
      contentType,
      customMetadata: {
        title: params.title.slice(0, 120),
        fileName: params.fileName.slice(0, 120),
      },
    })
    await new Promise<void>((resolve, reject) => {
      uploadTask.on(
        'state_changed',
        (snapshot) => {
          if (snapshot.totalBytes > 0) {
            params.onProgress?.(
              Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100),
            )
          }
        },
        reject,
        () => resolve(),
      )
    })
    const cloudUrl = await getDownloadURL(fileRef)
    return { storagePath: path, cloudUrl }
  }

  return uploadChunksToFirestore(
    params.blob,
    `users/${params.uid}/books/${params.bookId}`,
    params.uid,
    params.firestore,
    params.onProgress,
  )
}

export async function downloadPdfFromFreeCloud(params: {
  storagePath?: string | null
  cloudUrl?: string | null
  firestore: Firestore | null
  storage: FirebaseStorage | null
  onProgress?: (percent: number) => void
}): Promise<Blob> {
  const chunkUri = isFirestoreChunkUri(params.cloudUrl)
    ? params.cloudUrl
    : isFirestoreChunkUri(params.storagePath)
      ? params.storagePath
      : null

  if (chunkUri) {
    if (!params.firestore) throw new Error('Chưa cấu hình Firestore để tải tệp PDF.')
    return downloadChunksFromFirestore(chunkUri, params.firestore, params.onProgress)
  }

  let url = params.cloudUrl || ''
  if (
    !url &&
    params.storagePath &&
    !params.storagePath.startsWith(SUPABASE_STORAGE_PREFIX) &&
    params.storage
  ) {
    url = await getDownloadURL(storageRef(params.storage, params.storagePath))
  }
  if (!url && !params.storagePath) throw new Error('missing-file')

  try {
    if (!url) throw new Error('missing-url')
    return await fetchHttpBlobWithProgress(url, params.onProgress)
  } catch (err) {
    if (
      params.storage &&
      params.storagePath &&
      !params.storagePath.startsWith(SUPABASE_STORAGE_PREFIX)
    ) {
      const blob = await getBlob(storageRef(params.storage, params.storagePath))
      params.onProgress?.(100)
      return blob
    }
    throw err
  }
}

export async function deletePdfFromFreeCloud(params: {
  storagePath?: string | null
  firestore: Firestore | null
  storage: FirebaseStorage | null
}): Promise<void> {
  const path = params.storagePath
  if (!path) return

  if (isFirestoreChunkUri(path)) {
    if (params.firestore) {
      await deleteFirestoreChunks(params.firestore, path).catch(() => undefined)
    }
    return
  }

  if (path.startsWith(SUPABASE_STORAGE_PREFIX)) {
    await deleteFromSupabase(path)
    return
  }

  if (params.storage) {
    await deleteObject(storageRef(params.storage, path)).catch(() => undefined)
  }
}

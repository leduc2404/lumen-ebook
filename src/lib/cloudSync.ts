import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  setDoc,
  updateDoc,
} from 'firebase/firestore'
import {
  computeBlobSha256,
  computeStringDigest,
  db,
  findLocalReusableBlob,
  getAiProfilesForOwner,
  getBookFile,
  getBooksForOwner,
  getSyncStateValue,
  LOCAL_OWNER,
  migrateLocalAiProfilesToOwner,
  saveBookFile,
  setSyncStateValue,
} from '@/lib/db'
import { getFirebaseServices } from '@/lib/firebase'
import {
  deleteFirestoreChunks,
  deletePdfFromFreeCloud,
  downloadChunksFromFirestore,
  downloadPdfFromFreeCloud,
  fetchHttpBlobWithProgress,
  hasIntactFirestoreChunks,
  isFirestoreChunkUri,
  uploadChunksToFirestore,
  uploadPdfToFreeCloud,
} from '@/lib/freeStorage'
import type {
  AiConversation,
  AiModelProfile,
  Book,
  Bookmark,
  Highlight,
  ReadingSession,
  SharedBookRecord,
} from '@/lib/types'

/** Unambiguous Base58-style alphabet for compact, readable short share links. */
const SHORT_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ'

export function generateShortCode(length = 7) {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += SHORT_ALPHABET[bytes[i] % SHORT_ALPHABET.length]
  }
  return out
}

export function buildShortShareUrl(code: string) {
  const { origin, pathname } = window.location
  const cleanPath = pathname.endsWith('/') ? pathname : `${pathname}`
  return `${origin}${cleanPath}#/s/${code}`
}

interface CloudBookDoc {
  id: string
  ownerId: string
  format?: Book['format']
  title: string
  author: string
  fileName: string
  size: number
  pageCount: number
  cover: string
  accent: string
  tags: string[]
  favorite: number
  status: Book['status']
  progress: Book['progress']
  addedAt: number
  lastOpenedAt: number
  finishedAt: number | null
  language: string | null
  subject: string | null
  publisher?: string | null
  description?: string | null
  series?: string | null
  seriesIndex?: string | null
  comicMeta?: Book['comicMeta']
  insight: Book['insight']
  storagePath: string
  cloudUrl: string
  shareCode: string | null
  sharedAt: number | null
  contentHash?: string | null
  updatedAt: number
  bookmarks?: Bookmark[]
  highlights?: Highlight[]
  sessions?: ReadingSession[]
  aiConversations?: AiConversation[]
}

const AUTO_PULL_TTL_MS = 5 * 60 * 1000
const SHARE_CACHE_TTL_MS = 10 * 60 * 1000

async function computePayloadDigest(payload: CloudBookDoc): Promise<string> {
  return computeStringDigest(
    JSON.stringify({
      title: payload.title,
      author: payload.author,
      favorite: payload.favorite,
      status: payload.status,
      progress: {
        page: payload.progress.page,
        percent: Number(payload.progress.percent.toFixed(4)),
        scrollRatio: Number(payload.progress.scrollRatio.toFixed(4)),
      },
      tags: payload.tags,
      language: payload.language,
      subject: payload.subject,
      insight: payload.insight,
      storagePath: payload.storagePath,
      cloudUrl: payload.cloudUrl,
      shareCode: payload.shareCode,
      sharedAt: payload.sharedAt,
      contentHash: payload.contentHash ?? null,
      bookmarks: payload.bookmarks?.map((b) => `${b.id}:${b.page}:${b.label}`) ?? [],
      highlights:
        payload.highlights?.map((h) => `${h.id}:${h.page}:${h.color}:${h.note}`) ?? [],
      sessions: payload.sessions?.map((s) => `${s.id}:${s.seconds}`) ?? [],
      aiConversations:
        payload.aiConversations?.map((c) => `${c.id}:${c.updatedAt}:${c.messages.length}`) ?? [],
    }),
  )
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function bookToCloudDoc(
  book: Book,
  uid: string,
  storagePath: string,
  cloudUrl: string,
  bookmarks: Bookmark[],
  highlights: Highlight[],
  sessions: ReadingSession[],
  aiConversations: AiConversation[],
): CloudBookDoc {
  // Keep cover & nested sync payloads comfortably under Firestore's 1MB document ceiling.
  const safeCover = book.cover && book.cover.length < 320_000 ? book.cover : ''
  const compactConversations = aiConversations
    .slice(0, 6)
    .map((conv) => ({
      ...conv,
      messages: conv.messages.slice(-30).map((msg) => ({
        ...msg,
        content: msg.content.slice(0, 12_000),
      })),
    }))
  return stripUndefined({
    id: book.id,
    ownerId: uid,
    format: book.format ?? 'pdf',
    title: book.title,
    author: book.author,
    fileName: book.fileName,
    size: book.size,
    pageCount: book.pageCount,
    cover: safeCover,
    accent: book.accent,
    tags: book.tags ?? [],
    favorite: book.favorite ?? 0,
    status: book.status,
    progress: book.progress,
    addedAt: book.addedAt,
    lastOpenedAt: book.lastOpenedAt,
    finishedAt: book.finishedAt ?? null,
    language: book.language ?? null,
    subject: book.subject ?? null,
    publisher: book.publisher ?? null,
    description: book.description ?? null,
    series: book.series ?? null,
    seriesIndex: book.seriesIndex ?? null,
    comicMeta: book.comicMeta ?? null,
    insight: book.insight ?? null,
    storagePath,
    cloudUrl,
    shareCode: book.shareCode ?? null,
    sharedAt: book.sharedAt ?? null,
    contentHash: book.contentHash ?? null,
    updatedAt: Date.now(),
    bookmarks: bookmarks.slice(0, 200),
    highlights: highlights.slice(0, 400),
    sessions: sessions.slice(-180),
    aiConversations: compactConversations,
  })
}

export async function uploadBookToCloud(
  book: Book,
  uid: string,
  onProgress?: (percent: number) => void,
): Promise<Book> {
  const services = getFirebaseServices()
  if (!services) throw new Error('Chưa cấu hình Firebase.')

  // Always inspect local IndexedDB first (direct file, shared cache, hash/metadata match).
  const localMatch = await findLocalReusableBlob({
    bookId: book.id,
    contentHash: book.contentHash,
    fileName: book.fileName,
    size: book.size,
    shareCode: book.shareCode,
  })
  if (!localMatch) {
    if (book.cloudUrl && book.storagePath) return book
    throw new Error('Không tìm thấy tệp PDF cục bộ để tải lên.')
  }
  if (localMatch.sourceId !== book.id) {
    await saveBookFile(book.id, localMatch.blob)
  }

  const contentHash = localMatch.contentHash || book.contentHash || (await computeBlobSha256(localMatch.blob))
  if (book.contentHash !== contentHash) {
    await db.books.update(book.id, { contentHash }).catch(() => undefined)
  }

  // Skip PDF upload completely when this exact file hash is already confirmed in the cloud.
  if (
    book.cloudUrl &&
    book.storagePath &&
    book.cloudStatus === 'synced' &&
    book.syncedContentHash === contentHash
  ) {
    await syncBookMetaToCloud(book.id, uid).catch(() => undefined)
    onProgress?.(100)
    return (await db.books.get(book.id)) ?? { ...book, contentHash }
  }

  // 1-read integrity check: if chunks already exist in Firestore with identical byte count, reuse them.
  if (
    book.cloudUrl &&
    book.storagePath &&
    isFirestoreChunkUri(book.storagePath) &&
    (await hasIntactFirestoreChunks(services.firestore, book.storagePath, localMatch.blob.size))
  ) {
    const now = Date.now()
    await db.books.update(book.id, {
      ownerId: uid,
      cloudStatus: 'synced',
      contentHash,
      syncedContentHash: contentHash,
      updatedAt: now,
    })
    await syncBookMetaToCloud(book.id, uid).catch(() => undefined)
    onProgress?.(100)
    return (await db.books.get(book.id)) ?? { ...book, cloudStatus: 'synced', contentHash, syncedContentHash: contentHash }
  }

  await db.books.update(book.id, { cloudStatus: 'uploading' })

  try {
    const uploaded = await uploadPdfToFreeCloud({
      blob: localMatch.blob,
      uid,
      bookId: book.id,
      title: book.title,
      fileName: book.fileName,
      format: book.format ?? 'pdf',
      firestore: services.firestore,
      storage: services.storage,
      onProgress,
    })
    const { storagePath: path, cloudUrl } = uploaded

    if (book.storagePath && book.storagePath !== path) {
      await deletePdfFromFreeCloud({
        storagePath: book.storagePath,
        firestore: services.firestore,
        storage: services.storage,
      }).catch(() => undefined)
    }

    const [bookmarks, highlights, sessions, aiConversations] = await Promise.all([
      db.bookmarks.where('bookId').equals(book.id).toArray(),
      db.highlights.where('bookId').equals(book.id).toArray(),
      db.sessions.where('bookId').equals(book.id).toArray(),
      db.aiConversations.where('bookId').equals(book.id).toArray(),
    ])

    const now = Date.now()
    const nextBook: Book = { ...book, ownerId: uid, contentHash, updatedAt: now }
    const payload = bookToCloudDoc(
      nextBook,
      uid,
      path,
      cloudUrl,
      bookmarks,
      highlights,
      sessions,
      aiConversations.sort((a, b) => b.updatedAt - a.updatedAt),
    )
    const metaHash = await computePayloadDigest(payload)

    await setDoc(doc(services.firestore, 'users', uid, 'books', book.id), payload, {
      merge: true,
    })

    const patch: Partial<Book> = {
      ownerId: uid,
      cloudStatus: 'synced',
      storagePath: path,
      cloudUrl,
      contentHash,
      syncedContentHash: contentHash,
      syncedMetaHash: metaHash,
      updatedAt: now,
    }
    await db.books.update(book.id, patch)
    onProgress?.(100)
    return { ...nextBook, ...patch }
  } catch (error) {
    await db.books.update(book.id, { cloudStatus: 'error' })
    throw error
  }
}

export async function syncBookMetaToCloud(bookId: string, uid: string) {
  const services = getFirebaseServices()
  if (!services) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  const book = await db.books.get(bookId)
  if (!book || book.ownerId !== uid || !book.cloudUrl || !book.storagePath) return

  const [bookmarks, highlights, sessions, aiConversations] = await Promise.all([
    db.bookmarks.where('bookId').equals(bookId).toArray(),
    db.highlights.where('bookId').equals(bookId).toArray(),
    db.sessions.where('bookId').equals(bookId).toArray(),
    db.aiConversations.where('bookId').equals(bookId).toArray(),
  ])

  const payload = bookToCloudDoc(
    book,
    uid,
    book.storagePath,
    book.cloudUrl,
    bookmarks,
    highlights,
    sessions,
    aiConversations.sort((a, b) => b.updatedAt - a.updatedAt),
  )
  const digest = await computePayloadDigest(payload)
  if (book.syncedMetaHash && book.syncedMetaHash === digest) {
    return
  }

  await setDoc(doc(services.firestore, 'users', uid, 'books', book.id), payload, {
    merge: true,
  })
  await db.books.update(book.id, { syncedMetaHash: digest }).catch(() => undefined)
}

export async function pullCloudLibrary(
  uid: string,
  options: { force?: boolean } = {},
): Promise<number> {
  const services = getFirebaseServices()
  if (!services) return 0
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0

  const pullKey = `pull:${uid}`
  if (!options.force) {
    const rawLastPull = await getSyncStateValue(pullKey)
    const lastPullAt = rawLastPull ? Number(rawLastPull) : 0
    if (Number.isFinite(lastPullAt) && Date.now() - lastPullAt < AUTO_PULL_TTL_MS) {
      return 0
    }
  }

  const snapshot = await getDocs(collection(services.firestore, 'users', uid, 'books'))
  let addedCount = 0

  for (const item of snapshot.docs) {
    const remote = item.data() as CloudBookDoc
    if (!remote?.id) continue
    const local = await db.books.get(remote.id)

    // Always cross-check local IndexedDB first (even by contentHash or fileName+size across shelves)
    const reusable = await findLocalReusableBlob({
      bookId: remote.id,
      contentHash: remote.contentHash ?? local?.contentHash,
      fileName: remote.fileName,
      size: remote.size,
      shareCode: remote.shareCode ?? local?.shareCode,
    })
    if (reusable && reusable.sourceId !== remote.id) {
      await saveBookFile(remote.id, reusable.blob)
    }
    const hasLocalBlob = Boolean(reusable) || Boolean(await getBookFile(remote.id))
    const resolvedHash = reusable?.contentHash || remote.contentHash || local?.contentHash || null

    if (!local) {
      const book: Book = {
        id: remote.id,
        ownerId: uid,
        format: remote.format ?? 'pdf',
        title: remote.title,
        author: remote.author || 'Không rõ tác giả',
        fileName: remote.fileName || `${remote.title}.pdf`,
        size: remote.size || 0,
        pageCount: remote.pageCount || 1,
        cover: remote.cover || '',
        accent: remote.accent || '#6d5efc',
        tags: remote.tags ?? [],
        favorite: remote.favorite ?? 0,
        status: remote.status || 'unread',
        progress: remote.progress || { page: 0, percent: 0, scrollRatio: 0, updatedAt: 0 },
        addedAt: remote.addedAt || Date.now(),
        lastOpenedAt: remote.lastOpenedAt || 0,
        finishedAt: remote.finishedAt ?? null,
        language: remote.language ?? null,
        subject: remote.subject ?? null,
        publisher: remote.publisher ?? null,
        description: remote.description ?? null,
        series: remote.series ?? null,
        seriesIndex: remote.seriesIndex ?? null,
        comicMeta: remote.comicMeta ?? null,
        insight: remote.insight ?? null,
        cloudStatus: hasLocalBlob ? 'synced' : 'cloud-only',
        storagePath: remote.storagePath || null,
        cloudUrl: remote.cloudUrl || null,
        shareCode: remote.shareCode ?? null,
        sharedAt: remote.sharedAt ?? null,
        contentHash: resolvedHash,
        syncedContentHash: remote.contentHash ?? resolvedHash,
        updatedAt: remote.updatedAt || remote.addedAt || Date.now(),
      }
      await db.books.put(book)
      addedCount += 1
    } else {
      const remoteNewer = (remote.updatedAt ?? 0) > (local.updatedAt ?? 0)
      const remoteProgressNewer =
        (remote.progress?.updatedAt ?? 0) > (local.progress?.updatedAt ?? 0)
      await db.books.update(local.id, {
        ownerId: uid,
        cloudStatus: hasLocalBlob ? 'synced' : 'cloud-only',
        storagePath: remote.storagePath || local.storagePath || null,
        cloudUrl: remote.cloudUrl || local.cloudUrl || null,
        shareCode: remote.shareCode ?? local.shareCode ?? null,
        sharedAt: remote.sharedAt ?? local.sharedAt ?? null,
        contentHash: resolvedHash,
        syncedContentHash: remote.contentHash || local.syncedContentHash || resolvedHash,
        ...(remoteNewer
          ? {
              title: remote.title,
              author: remote.author,
              favorite: remote.favorite,
              status: remote.status,
              finishedAt: remote.finishedAt,
              updatedAt: remote.updatedAt,
            }
          : {}),
        ...(remoteProgressNewer && remote.progress ? { progress: remote.progress } : {}),
      })
    }

    // Merge remote bookmarks, highlights, reading sessions & AI conversations safely.
    if (Array.isArray(remote.bookmarks) && remote.bookmarks.length > 0) {
      await db.bookmarks.bulkPut(remote.bookmarks)
    }
    if (Array.isArray(remote.highlights) && remote.highlights.length > 0) {
      await db.highlights.bulkPut(remote.highlights)
    }
    if (Array.isArray(remote.sessions) && remote.sessions.length > 0) {
      for (const s of remote.sessions) {
        if (!s?.id) continue
        const existing = await db.sessions.get(s.id)
        if (!existing || (s.seconds ?? 0) > existing.seconds) {
          await db.sessions.put(s)
        }
      }
    }
    if (Array.isArray(remote.aiConversations) && remote.aiConversations.length > 0) {
      for (const conv of remote.aiConversations) {
        if (!conv?.id) continue
        const existing = await db.aiConversations.get(conv.id)
        if (!existing || (conv.updatedAt ?? 0) > existing.updatedAt) {
          await db.aiConversations.put(conv)
        }
      }
    }
  }

  // Also sync user's saved AI model profiles alongside books & reading progress.
  await pullCloudAiProfiles(uid).catch(() => undefined)
  await setSyncStateValue(pullKey, String(Date.now())).catch(() => undefined)

  return addedCount
}

export async function syncAiProfilesToCloud(uid: string) {
  const services = getFirebaseServices()
  if (!services || !uid || uid === LOCAL_OWNER) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  const profiles = await getAiProfilesForOwner(uid)
  const digest = await computeStringDigest(
    JSON.stringify(
      profiles.map((p) => ({
        id: p.id,
        name: p.name,
        endpoint: p.endpoint,
        apiKey: p.apiKey,
        model: p.model,
        targetLang: p.targetLang,
        temperature: p.temperature,
        topP: p.topP,
        maxTokens: p.maxTokens,
        isDefault: p.isDefault,
      })),
    ),
  )
  const digestKey = `aiProfilesDigest:${uid}`
  const prevDigest = await getSyncStateValue(digestKey)
  if (prevDigest && prevDigest === digest) return

  await setDoc(
    doc(services.firestore, 'users', uid, 'settings', 'aiProfiles'),
    stripUndefined({
      profiles,
      updatedAt: Date.now(),
    }),
    { merge: true },
  )
  await setSyncStateValue(digestKey, digest).catch(() => undefined)
}

export async function pullCloudAiProfiles(uid: string) {
  const services = getFirebaseServices()
  if (!services || !uid || uid === LOCAL_OWNER) return

  const ref = doc(services.firestore, 'users', uid, 'settings', 'aiProfiles')
  const snap = await getDoc(ref)
  const local = await getAiProfilesForOwner(uid)

  if (!snap.exists()) {
    await migrateLocalAiProfilesToOwner(uid)
    const afterMigrate = await getAiProfilesForOwner(uid)
    if (afterMigrate.length > 0) {
      await syncAiProfilesToCloud(uid)
    }
    return
  }

  const remoteData = snap.data() as { profiles?: AiModelProfile[] }
  const remoteList = Array.isArray(remoteData.profiles) ? remoteData.profiles : []
  const localMap = new Map(local.map((item) => [item.id, item]))

  for (const remote of remoteList) {
    if (!remote?.id || !remote.endpoint || !remote.model) continue
    const existing = localMap.get(remote.id)
    if (!existing || (remote.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
      await db.aiProfiles.put({
        ...remote,
        ownerId: uid,
      })
    }
  }
}

/**
 * Always checks every local store first (`db.files`, `shared-*` cache, SHA-256 hash matches,
 * identical `fileName + size`). Only downloads from cloud when absent everywhere locally.
 */
export async function ensureBookBlob(
  book: Book,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  const localMatch = await findLocalReusableBlob({
    bookId: book.id,
    contentHash: book.contentHash,
    fileName: book.fileName,
    size: book.size,
    shareCode: book.shareCode,
  })
  if (localMatch) {
    if (localMatch.sourceId !== book.id) {
      await saveBookFile(book.id, localMatch.blob)
    }
    const nextStatus = book.cloudUrl && book.storagePath ? 'synced' : 'local'
    if (book.cloudStatus !== nextStatus || book.contentHash !== localMatch.contentHash) {
      await db.books
        .update(book.id, {
          cloudStatus: nextStatus,
          contentHash: localMatch.contentHash,
        })
        .catch(() => undefined)
    }
    return localMatch.blob
  }

  const services = getFirebaseServices()
  const blob = await downloadPdfFromFreeCloud({
    storagePath: book.storagePath,
    cloudUrl: book.cloudUrl,
    firestore: services?.firestore ?? null,
    storage: services?.storage ?? null,
    onProgress,
  })
  const contentHash = await computeBlobSha256(blob)
  await saveBookFile(book.id, blob)
  await db.books.update(book.id, {
    cloudStatus: 'synced',
    contentHash,
    syncedContentHash: book.syncedContentHash || contentHash,
  })
  return blob
}

export async function fetchBlobWithProgress(
  url: string,
  onProgress?: (percent: number) => void,
): Promise<Blob> {
  if (isFirestoreChunkUri(url)) {
    const services = getFirebaseServices()
    if (!services) throw new Error('Chưa cấu hình Firebase để tải tệp PDF.')
    return downloadChunksFromFirestore(url, services.firestore, onProgress)
  }
  return fetchHttpBlobWithProgress(url, onProgress)
}

export async function deleteBookFromCloud(book: Book, uid: string) {
  const services = getFirebaseServices()
  if (!services) return

  const tasks: Promise<unknown>[] = [
    deleteDoc(doc(services.firestore, 'users', uid, 'books', book.id)).catch(() => undefined),
  ]
  if (book.storagePath) {
    tasks.push(
      deletePdfFromFreeCloud({
        storagePath: book.storagePath,
        firestore: services.firestore,
        storage: services.storage,
      }).catch(() => undefined),
    )
  }
  if (book.shareCode) {
    tasks.push(deleteDoc(doc(services.firestore, 'shares', book.shareCode)).catch(() => undefined))
    tasks.push(
      deleteFirestoreChunks(services.firestore, `shares/${book.shareCode}`).catch(() => undefined),
    )
    tasks.push(db.sharedCache.delete(book.shareCode).catch(() => undefined))
    tasks.push(db.files.delete(`shared-${book.shareCode}`).catch(() => undefined))
  }
  await Promise.all(tasks)
}

export async function migrateLocalBooksToAccount(
  uid: string,
  onProgress?: (done: number, total: number, title: string) => void,
) {
  const [localBooks, accountBooks] = await Promise.all([
    getBooksForOwner(LOCAL_OWNER),
    getBooksForOwner(uid),
  ])
  const accountHashes = new Map<string, Book>()
  for (const b of accountBooks) {
    if (b.contentHash) accountHashes.set(b.contentHash, b)
  }

  let uploaded = 0
  for (let i = 0; i < localBooks.length; i += 1) {
    const book = localBooks[i]
    onProgress?.(i, localBooks.length, book.title)

    const localMatch = await findLocalReusableBlob({
      bookId: book.id,
      contentHash: book.contentHash,
      fileName: book.fileName,
      size: book.size,
      shareCode: book.shareCode,
    })
    const hash = localMatch?.contentHash || book.contentHash || null
    const existingRemote = hash ? accountHashes.get(hash) : undefined

    // Cross-check: if the account already synced this exact PDF hash, ensure its local blob is intact and skip re-upload!
    if (existingRemote && existingRemote.cloudStatus === 'synced' && localMatch) {
      await saveBookFile(existingRemote.id, localMatch.blob)
      continue
    }

    await uploadBookToCloud(book, uid)
    if (hash) accountHashes.set(hash, book)
    uploaded += 1
  }
  await migrateLocalAiProfilesToOwner(uid).catch(() => undefined)
  await syncAiProfilesToCloud(uid).catch(() => undefined)
  onProgress?.(localBooks.length, localBooks.length, '')
  return uploaded
}

/* ------------------------------------------------------------------ */
/* Short Share Links (`#/s/{code}`)                                    */
/* ------------------------------------------------------------------ */

export async function createShareLink(
  book: Book,
  uid: string,
  ownerName: string,
  options: { allowDownload?: boolean; onUploadProgress?: (percent: number) => void } = {},
): Promise<{ code: string; url: string; record: SharedBookRecord }> {
  const services = getFirebaseServices()
  if (!services) throw new Error('Chưa cấu hình Firebase để tạo liên kết chia sẻ.')

  // Make sure the PDF exists in Cloud Storage first.
  let syncedBook = book
  const needsSyncUpload = !book.cloudUrl || !book.storagePath || book.cloudStatus !== 'synced'
  if (needsSyncUpload) {
    syncedBook = await uploadBookToCloud(book, uid, (percent) => {
      options.onUploadProgress?.(Math.round(percent * 0.65))
    })
  }
  if (!syncedBook.cloudUrl || !syncedBook.storagePath) {
    throw new Error('Không thể lấy đường dẫn lưu trữ đám mây cho cuốn sách này.')
  }

  let code = syncedBook.shareCode || ''
  if (!code) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateShortCode(7)
      const existing = await getDoc(doc(services.firestore, 'shares', candidate))
      if (!existing.exists()) {
        code = candidate
        break
      }
    }
    if (!code) code = generateShortCode(9)
  }

  let shareDownloadUrl = syncedBook.cloudUrl
  let shareStoragePath = syncedBook.storagePath
  let contentHash = syncedBook.contentHash ?? null

  // Keep private `users/{uid}/...` PDFs private by publishing public share chunks under `shares/{code}`.
  if (isFirestoreChunkUri(syncedBook.cloudUrl) || isFirestoreChunkUri(syncedBook.storagePath)) {
    const localMatch = await findLocalReusableBlob({
      bookId: syncedBook.id,
      contentHash: syncedBook.contentHash,
      fileName: syncedBook.fileName,
      size: syncedBook.size,
      shareCode: code,
    })
    const blob =
      localMatch?.blob ??
      (await downloadChunksFromFirestore(
        syncedBook.cloudUrl || syncedBook.storagePath,
        services.firestore,
      ))
    contentHash = localMatch?.contentHash || contentHash || (await computeBlobSha256(blob))

    const existingShareUri = `firestore://shares/${code}`
    const alreadyPublished =
      Boolean(syncedBook.shareCode) &&
      syncedBook.shareSyncedHash === contentHash &&
      (await hasIntactFirestoreChunks(services.firestore, existingShareUri, blob.size))

    if (alreadyPublished) {
      shareDownloadUrl = `firestore-chunk://shares/${code}`
      shareStoragePath = existingShareUri
      options.onUploadProgress?.(100)
    } else {
      const published = await uploadChunksToFirestore(
        blob,
        `shares/${code}`,
        uid,
        services.firestore,
        (percent) => {
          if (needsSyncUpload) {
            options.onUploadProgress?.(65 + Math.round(percent * 0.35))
          } else {
            options.onUploadProgress?.(percent)
          }
        },
      )
      shareDownloadUrl = published.cloudUrl
      shareStoragePath = published.storagePath
    }
  } else {
    options.onUploadProgress?.(100)
  }

  const now = Date.now()
  const existingShare = syncedBook.shareCode
    ? await getDoc(doc(services.firestore, 'shares', code)).catch(() => null)
    : null
  const existingViews = existingShare?.exists()
    ? Number((existingShare.data() as SharedBookRecord).views ?? 0)
    : 0

  const record: SharedBookRecord = stripUndefined({
    code,
    bookId: syncedBook.id,
    ownerId: uid,
    ownerName: ownerName || 'Người dùng Lumen',
    format: syncedBook.format ?? 'pdf',
    title: syncedBook.title,
    author: syncedBook.author,
    fileName: syncedBook.fileName,
    size: syncedBook.size,
    pageCount: syncedBook.pageCount,
    cover: syncedBook.cover && syncedBook.cover.length < 320_000 ? syncedBook.cover : '',
    accent: syncedBook.accent,
    tags: syncedBook.tags ?? [],
    series: syncedBook.series ?? null,
    seriesIndex: syncedBook.seriesIndex ?? null,
    comicMeta: syncedBook.comicMeta ?? null,
    downloadUrl: shareDownloadUrl,
    storagePath: shareStoragePath,
    contentHash,
    views: existingViews,
    createdAt: syncedBook.sharedAt ?? now,
    allowDownload: options.allowDownload ?? true,
  })

  await setDoc(doc(services.firestore, 'shares', code), record, { merge: true })
  await db.sharedCache
    .put({ code, bookId: syncedBook.id, contentHash, record, cachedAt: now })
    .catch(() => undefined)
  await db.books.update(syncedBook.id, {
    shareCode: code,
    sharedAt: record.createdAt,
    contentHash,
    shareSyncedHash: contentHash,
    updatedAt: now,
  })
  await syncBookMetaToCloud(syncedBook.id, uid).catch(() => undefined)

  return { code, url: buildShortShareUrl(code), record }
}

export async function revokeShareLink(book: Book, uid: string) {
  const services = getFirebaseServices()
  if (!services || !book.shareCode) return
  await Promise.all([
    deleteDoc(doc(services.firestore, 'shares', book.shareCode)).catch(() => undefined),
    deleteFirestoreChunks(services.firestore, `shares/${book.shareCode}`).catch(() => undefined),
    db.sharedCache.delete(book.shareCode).catch(() => undefined),
    db.files.delete(`shared-${book.shareCode}`).catch(() => undefined),
  ])
  await db.books.update(book.id, {
    shareCode: null,
    sharedAt: null,
    shareSyncedHash: null,
    updatedAt: Date.now(),
  })
  await syncBookMetaToCloud(book.id, uid).catch(() => undefined)
}

export async function cacheSharedBookBlob(record: SharedBookRecord, blob: Blob): Promise<void> {
  const contentHash = record.contentHash || (await computeBlobSha256(blob))
  const updatedRecord: SharedBookRecord = { ...record, contentHash }
  await Promise.all([
    db.files.put({ id: `shared-${record.code}`, blob }),
    db.sharedCache.put({
      code: record.code,
      bookId: record.bookId,
      contentHash,
      record: updatedRecord,
      cachedAt: Date.now(),
    }),
  ])
}

export async function fetchSharedBook(
  code: string,
  options: { force?: boolean } = {},
): Promise<SharedBookRecord | null> {
  const cleanCode = code.trim()
  if (!cleanCode) return null

  const cached = await db.sharedCache.get(cleanCode).catch(() => undefined)
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (
    cached &&
    !options.force &&
    (offline || Date.now() - cached.cachedAt < SHARE_CACHE_TTL_MS)
  ) {
    return cached.record
  }

  const services = getFirebaseServices()
  if (!services) return cached?.record ?? null

  const ref = doc(services.firestore, 'shares', cleanCode)
  const snap = await getDoc(ref)
  if (!snap.exists()) {
    await db.sharedCache.delete(cleanCode).catch(() => undefined)
    return null
  }

  const record = snap.data() as SharedBookRecord
  await db.sharedCache
    .put({
      code: cleanCode,
      bookId: record.bookId,
      contentHash: record.contentHash ?? null,
      record,
      cachedAt: Date.now(),
    })
    .catch(() => undefined)

  // Count view at most once per browser session to avoid redundant Firestore writes on refresh.
  try {
    const viewKey = `lumen.viewedShare.${cleanCode}`
    if (!window.sessionStorage.getItem(viewKey)) {
      window.sessionStorage.setItem(viewKey, '1')
      void updateDoc(ref, { views: increment(1) }).catch(() => undefined)
    }
  } catch {
    void updateDoc(ref, { views: increment(1) }).catch(() => undefined)
  }

  return record
}

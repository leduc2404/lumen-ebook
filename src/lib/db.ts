import Dexie, { type Table } from 'dexie'
import { getFirebaseServices } from '@/lib/firebase'
import { downloadPdfFromFreeCloud } from '@/lib/freeStorage'
import type {
  AiChatMessage,
  AiChatThread,
  AiConversation,
  AiModelProfile,
  Book,
  BookFile,
  Bookmark,
  DocumentInsight,
  Highlight,
  LocalAuditReport,
  ReadingSession,
  SharedCacheRecord,
  SyncStateRecord,
  TranslatedBlock,
  TranslatedPage,
} from '@/lib/types'
import { dateKey } from '@/lib/utils'

export const LOCAL_OWNER = 'local'

class LumenDatabase extends Dexie {
  books!: Table<Book, string>
  files!: Table<BookFile, string>
  bookmarks!: Table<Bookmark, string>
  highlights!: Table<Highlight, string>
  sessions!: Table<ReadingSession, string>
  translations!: Table<TranslatedPage, string>
  aiChats!: Table<AiChatThread, string>
  aiConversations!: Table<AiConversation, string>
  aiProfiles!: Table<AiModelProfile, string>
  sharedCache!: Table<SharedCacheRecord, string>
  syncState!: Table<SyncStateRecord, string>

  constructor() {
    super('lumen-reader')
    this.version(1).stores({
      books: 'id, title, author, fileName, status, favorite, addedAt, lastOpenedAt, *tags',
      files: 'id',
      bookmarks: 'id, bookId, page, [bookId+page], createdAt',
      highlights: 'id, bookId, page, [bookId+page], createdAt',
      sessions: 'id, bookId, date, updatedAt',
    })
    this.version(2)
      .stores({
        books:
          'id, ownerId, title, author, fileName, status, favorite, addedAt, lastOpenedAt, shareCode, *tags',
        files: 'id',
        bookmarks: 'id, bookId, page, [bookId+page], createdAt',
        highlights: 'id, bookId, page, [bookId+page], createdAt',
        sessions: 'id, bookId, date, updatedAt',
        translations: 'id, bookId, lang, page, [bookId+lang], [bookId+lang+page], updatedAt',
        aiChats: 'bookId, updatedAt',
      })
      .upgrade((tx) => {
        return tx
          .table('books')
          .toCollection()
          .modify((book: Book) => {
            if (!book.ownerId) book.ownerId = LOCAL_OWNER
            if (!book.cloudStatus) book.cloudStatus = 'local'
            if (!book.updatedAt) book.updatedAt = book.progress?.updatedAt || book.addedAt
          })
      })
    this.version(3).stores({
      books:
        'id, ownerId, title, author, fileName, status, favorite, addedAt, lastOpenedAt, shareCode, *tags',
      files: 'id',
      bookmarks: 'id, bookId, page, [bookId+page], createdAt',
      highlights: 'id, bookId, page, [bookId+page], createdAt',
      sessions: 'id, bookId, date, updatedAt',
      translations: 'id, bookId, lang, page, [bookId+lang], [bookId+lang+page], updatedAt',
      aiChats: 'bookId, updatedAt',
      aiProfiles: 'id, ownerId, isDefault, updatedAt',
    })
    this.version(4)
      .stores({
        books:
          'id, ownerId, title, author, fileName, status, favorite, addedAt, lastOpenedAt, shareCode, *tags',
        files: 'id',
        bookmarks: 'id, bookId, page, [bookId+page], createdAt',
        highlights: 'id, bookId, page, [bookId+page], createdAt',
        sessions: 'id, bookId, date, updatedAt',
        translations: 'id, bookId, lang, page, [bookId+lang], [bookId+lang+page], updatedAt',
        aiChats: 'bookId, updatedAt',
        aiConversations: 'id, bookId, updatedAt',
        aiProfiles: 'id, ownerId, isDefault, updatedAt',
      })
      .upgrade(async (tx) => {
        const legacyChats = (await tx.table('aiChats').toArray()) as AiChatThread[]
        const convTable = tx.table('aiConversations')
        for (const thread of legacyChats) {
          if (!thread?.bookId || !Array.isArray(thread.messages) || thread.messages.length === 0) {
            continue
          }
          const firstUser = thread.messages.find((m) => m.role === 'user')
          const title = deriveConversationTitle(firstUser?.content ?? '')
          await convTable.put({
            id: `legacy-${thread.bookId}`,
            bookId: thread.bookId,
            title,
            messages: thread.messages.slice(-80),
            createdAt: thread.messages[0]?.createdAt ?? thread.updatedAt ?? Date.now(),
            updatedAt: thread.updatedAt ?? Date.now(),
          } satisfies AiConversation)
        }
      })
    this.version(5).stores({
      books:
        'id, ownerId, contentHash, title, author, fileName, status, favorite, addedAt, lastOpenedAt, shareCode, *tags',
      files: 'id',
      bookmarks: 'id, bookId, page, [bookId+page], createdAt',
      highlights: 'id, bookId, page, [bookId+page], createdAt',
      sessions: 'id, bookId, date, updatedAt',
      translations: 'id, bookId, lang, page, [bookId+lang], [bookId+lang+page], updatedAt',
      aiChats: 'bookId, updatedAt',
      aiConversations: 'id, bookId, updatedAt',
      aiProfiles: 'id, ownerId, isDefault, updatedAt',
      sharedCache: 'code, bookId, contentHash, cachedAt',
      syncState: 'key, updatedAt',
    })
  }
}

export const db = new LumenDatabase()

export function bookOwner(book: Pick<Book, 'ownerId'>) {
  return book.ownerId || LOCAL_OWNER
}

export async function getBooksForOwner(ownerId: string) {
  const all = await db.books.toArray()
  return all.filter((book) => bookOwner(book) === ownerId)
}

export async function deleteBookDeep(bookId: string) {
  await db.transaction(
    'rw',
    [
      db.books,
      db.files,
      db.bookmarks,
      db.highlights,
      db.sessions,
      db.translations,
      db.aiChats,
      db.aiConversations,
    ],
    async () => {
      await Promise.all([
        db.books.delete(bookId),
        db.files.delete(bookId),
        db.bookmarks.where('bookId').equals(bookId).delete(),
        db.highlights.where('bookId').equals(bookId).delete(),
        db.sessions.where('bookId').equals(bookId).delete(),
        db.translations.where('bookId').equals(bookId).delete(),
        db.aiChats.delete(bookId),
        db.aiConversations.where('bookId').equals(bookId).delete(),
      ])
    },
  )
}

export async function toggleFavorite(book: Book) {
  await db.books.update(book.id, { favorite: book.favorite ? 0 : 1, updatedAt: Date.now() })
}

export async function markOpened(bookId: string, status: Book['status']) {
  const now = Date.now()
  await db.books.update(bookId, {
    lastOpenedAt: now,
    status: status === 'unread' ? 'reading' : status,
    updatedAt: now,
  })
}

export async function saveReadingProgress(
  bookId: string,
  page: number,
  percent: number,
  scrollRatio: number,
  extra?: { cfi?: string | null; chapterLabel?: string | null },
) {
  const clampedPercent = Math.min(1, Math.max(0, percent))

  await db.transaction('rw', db.books, async () => {
    const book = await db.books.get(bookId)
    if (!book) return

    const now = Date.now()
    const reachedEnd = page >= book.pageCount || clampedPercent >= 0.995
    const status: Book['status'] = reachedEnd
      ? 'finished'
      : book.status === 'finished'
        ? 'finished'
        : 'reading'

    await db.books.update(bookId, {
      progress: {
        page,
        percent: clampedPercent,
        scrollRatio: Math.min(1, Math.max(0, scrollRatio)),
        cfi: extra?.cfi !== undefined ? extra.cfi : (book.progress.cfi ?? null),
        chapterLabel:
          extra?.chapterLabel !== undefined
            ? extra.chapterLabel
            : (book.progress.chapterLabel ?? null),
        updatedAt: now,
      },
      status,
      finishedAt: reachedEnd ? (book.finishedAt ?? now) : book.finishedAt,
      updatedAt: now,
    })
  })
}

export async function addReadingTime(bookId: string, seconds: number) {
  const rounded = Math.round(seconds)
  if (rounded <= 0) return
  const date = dateKey()
  const id = `${bookId}:${date}`

  await db.transaction('rw', db.sessions, async () => {
    const existing = await db.sessions.get(id)
    await db.sessions.put({
      id,
      bookId,
      date,
      seconds: Math.min(86_400, (existing?.seconds ?? 0) + rounded),
      updatedAt: Date.now(),
    })
  })
}

export async function getBookFile(bookId: string) {
  return db.files.get(bookId)
}

export async function saveBookFile(bookId: string, blob: Blob) {
  await db.files.put({ id: bookId, blob })
}

export async function saveBookInsight(bookId: string, insight: DocumentInsight) {
  await db.books.update(bookId, { insight, updatedAt: Date.now() })
}

export async function downloadBook(book: Book) {
  const localMatch = await findLocalReusableBlob({
    bookId: book.id,
    contentHash: book.contentHash,
    fileName: book.fileName,
    size: book.size,
    shareCode: book.shareCode,
  })
  let blob: Blob | null = localMatch?.blob ?? null
  if (localMatch && localMatch.sourceId !== book.id) {
    await saveBookFile(book.id, localMatch.blob)
  }
  if (!blob && (book.cloudUrl || book.storagePath)) {
    const services = getFirebaseServices()
    try {
      blob = await downloadPdfFromFreeCloud({
        storagePath: book.storagePath,
        cloudUrl: book.cloudUrl,
        firestore: services?.firestore ?? null,
        storage: services?.storage ?? null,
      })
      await saveBookFile(book.id, blob)
    } catch {
      blob = null
    }
  }
  if (!blob) throw new Error('Không tìm thấy tệp PDF')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = book.fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function translationKey(bookId: string, lang: string, page: number) {
  return `${bookId}:${lang}:${page}`
}

export async function saveTranslatedPage(
  bookId: string,
  lang: string,
  page: number,
  blocks: TranslatedBlock[],
  model: string,
  mode: 'translate' | 'transform' = 'translate',
) {
  await db.translations.put({
    id: translationKey(bookId, lang, page),
    bookId,
    lang,
    page,
    blocks,
    mode,
    model,
    updatedAt: Date.now(),
  })
}

export async function getTranslatedPages(bookId: string, lang: string) {
  return db.translations.where('[bookId+lang]').equals([bookId, lang]).toArray()
}

export async function clearBookTranslations(bookId: string, lang?: string) {
  if (lang) {
    await db.translations.where('[bookId+lang]').equals([bookId, lang]).delete()
    return
  }
  await db.translations.where('bookId').equals(bookId).delete()
}

export function deriveConversationTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'Cuộc trò chuyện mới'
  return cleaned.length > 52 ? `${cleaned.slice(0, 52).trimEnd()}…` : cleaned
}

export async function getAiConversations(bookId: string): Promise<AiConversation[]> {
  const list = await db.aiConversations.where('bookId').equals(bookId).toArray()
  return list.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function saveAiConversation(conversation: AiConversation): Promise<AiConversation> {
  const trimmed: AiConversation = {
    ...conversation,
    title: conversation.title.trim() || deriveConversationTitle(
      conversation.messages.find((m) => m.role === 'user')?.content ?? '',
    ),
    messages: conversation.messages.slice(-80),
    updatedAt: Date.now(),
  }
  await db.aiConversations.put(trimmed)
  return trimmed
}

export async function deleteAiConversation(conversationId: string) {
  await db.aiConversations.delete(conversationId)
}

export async function clearBookAiConversations(bookId: string) {
  await Promise.all([
    db.aiConversations.where('bookId').equals(bookId).delete(),
    db.aiChats.delete(bookId),
  ])
}

export async function getAiChat(bookId: string) {
  return db.aiChats.get(bookId)
}

export async function saveAiChat(bookId: string, messages: AiChatMessage[]) {
  await db.aiChats.put({
    bookId,
    messages: messages.slice(-60),
    updatedAt: Date.now(),
  })
}

export async function clearAiChat(bookId: string) {
  await db.aiChats.delete(bookId)
}

export async function getAiProfilesForOwner(ownerId: string): Promise<AiModelProfile[]> {
  const list = await db.aiProfiles.where('ownerId').equals(ownerId).toArray()
  return list.sort((a, b) => b.isDefault - a.isDefault || b.updatedAt - a.updatedAt)
}

export async function saveAiProfile(profile: AiModelProfile): Promise<AiModelProfile> {
  await db.transaction('rw', db.aiProfiles, async () => {
    if (profile.isDefault === 1) {
      const siblings = await db.aiProfiles.where('ownerId').equals(profile.ownerId).toArray()
      for (const item of siblings) {
        if (item.id !== profile.id && item.isDefault === 1) {
          await db.aiProfiles.update(item.id, { isDefault: 0 })
        }
      }
    }
    await db.aiProfiles.put(profile)
  })
  return profile
}

export async function setActiveAiProfile(ownerId: string, profileId: string) {
  await db.transaction('rw', db.aiProfiles, async () => {
    const list = await db.aiProfiles.where('ownerId').equals(ownerId).toArray()
    for (const item of list) {
      const nextDefault = item.id === profileId ? 1 : 0
      if (item.isDefault !== nextDefault) {
        await db.aiProfiles.update(item.id, { isDefault: nextDefault, updatedAt: Date.now() })
      }
    }
  })
}

export async function deleteAiProfile(ownerId: string, profileId: string) {
  await db.transaction('rw', db.aiProfiles, async () => {
    const target = await db.aiProfiles.get(profileId)
    await db.aiProfiles.delete(profileId)
    if (target?.isDefault === 1) {
      const remaining = await db.aiProfiles.where('ownerId').equals(ownerId).toArray()
      remaining.sort((a, b) => b.updatedAt - a.updatedAt)
      if (remaining[0]) {
        await db.aiProfiles.update(remaining[0].id, { isDefault: 1 })
      }
    }
  })
}

export async function migrateLocalAiProfilesToOwner(targetOwnerId: string) {
  if (!targetOwnerId || targetOwnerId === LOCAL_OWNER) return
  const localProfiles = await db.aiProfiles.where('ownerId').equals(LOCAL_OWNER).toArray()
  if (localProfiles.length === 0) return
  const existing = await db.aiProfiles.where('ownerId').equals(targetOwnerId).toArray()
  const existingKeys = new Set(existing.map((p) => `${p.endpoint}|${p.model}`))
  let hasActive = existing.some((p) => p.isDefault === 1)

  for (const item of localProfiles) {
    const key = `${item.endpoint}|${item.model}`
    if (existingKeys.has(key)) continue
    await db.aiProfiles.put({
      ...item,
      id: `${targetOwnerId}-${item.id}`,
      ownerId: targetOwnerId,
      isDefault: !hasActive && item.isDefault === 1 ? 1 : 0,
      updatedAt: Date.now(),
    })
    if (!hasActive && item.isDefault === 1) hasActive = true
  }
}

export async function clearLibrary(ownerId?: string) {
  if (!ownerId) {
    await db.transaction(
      'rw',
      [
        db.books,
        db.files,
        db.bookmarks,
        db.highlights,
        db.sessions,
        db.translations,
        db.aiChats,
        db.aiConversations,
        db.sharedCache,
      ],
      async () => {
        await Promise.all([
          db.books.clear(),
          db.files.clear(),
          db.bookmarks.clear(),
          db.highlights.clear(),
          db.sessions.clear(),
          db.translations.clear(),
          db.aiChats.clear(),
          db.aiConversations.clear(),
          db.sharedCache.clear(),
        ])
      },
    )
    return
  }

  const books = await getBooksForOwner(ownerId)
  for (const book of books) {
    await deleteBookDeep(book.id)
  }
}

/* ------------------------------------------------------------------ */
/* Long-term local persistence, hashing & cross-checking engine        */
/* ------------------------------------------------------------------ */

function bytesToHex(buffer: ArrayBuffer): string {
  const view = new Uint8Array(buffer)
  let hex = ''
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0')
  }
  return hex
}

export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf)
    return bytesToHex(digest)
  }
  // Fallback FNV-1a mix if running in non-secure context without crypto.subtle.
  const view = new Uint8Array(buf)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const step = Math.max(1, Math.floor(view.length / 4096))
  for (let i = 0; i < view.length; i += step) {
    h1 ^= view[i]
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= view[view.length - 1 - i]
    h2 = Math.imul(h2, 0x01000193)
  }
  return `fb-${view.length.toString(16)}-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`
}

export async function computeStringDigest(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text)
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', encoded)
    return bytesToHex(digest)
  }
  let hash = 0x811c9dc5
  for (let i = 0; i < encoded.length; i += 1) {
    hash ^= encoded[i]
    hash = Math.imul(hash, 0x01000193)
  }
  return `fnv-${(hash >>> 0).toString(16)}-${encoded.length}`
}

export async function requestDurableLocalStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage) return false
  try {
    if (navigator.storage.persisted && (await navigator.storage.persisted())) {
      return true
    }
    if (navigator.storage.persist) {
      return await navigator.storage.persist()
    }
  } catch {
    return false
  }
  return false
}

export async function getLocalPersistenceStatus(): Promise<{
  supported: boolean
  persisted: boolean
}> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) {
    return { supported: false, persisted: false }
  }
  try {
    return { supported: true, persisted: await navigator.storage.persisted() }
  } catch {
    return { supported: false, persisted: false }
  }
}

export async function getSyncStateValue(key: string): Promise<string | null> {
  const row = await db.syncState.get(key)
  return row?.value ?? null
}

export async function setSyncStateValue(key: string, value: string): Promise<void> {
  await db.syncState.put({ key, value, updatedAt: Date.now() })
}

export interface LocalBlobMatch {
  blob: Blob
  sourceId: string
  contentHash: string
}

function isUsableLocalBlob(blob: Blob | undefined | null, expectedSize?: number): blob is Blob {
  if (!blob || blob.size <= 0) return false
  if (expectedSize && expectedSize > 0 && blob.size !== expectedSize) return false
  return true
}

/**
 * Checks every local store (exact book file, shared link cache, SHA-256 hash matches
 * across all books/accounts, and identical fileName+size) BEFORE hitting any cloud quota.
 */
export async function findLocalReusableBlob(params: {
  bookId?: string | null
  contentHash?: string | null
  fileName?: string | null
  size?: number
  shareCode?: string | null
}): Promise<LocalBlobMatch | null> {
  if (params.bookId) {
    const direct = await db.files.get(params.bookId)
    if (isUsableLocalBlob(direct?.blob, params.size)) {
      const contentHash = params.contentHash || (await computeBlobSha256(direct.blob))
      return { blob: direct.blob, sourceId: params.bookId, contentHash }
    }
  }

  if (params.shareCode) {
    const sharedKey = `shared-${params.shareCode}`
    const sharedFile = await db.files.get(sharedKey)
    if (isUsableLocalBlob(sharedFile?.blob, params.size)) {
      const contentHash = params.contentHash || (await computeBlobSha256(sharedFile.blob))
      return { blob: sharedFile.blob, sourceId: sharedKey, contentHash }
    }
  }

  if (params.contentHash) {
    const byHash = await db.books.where('contentHash').equals(params.contentHash).toArray()
    for (const candidate of byHash) {
      const candidateFile = await db.files.get(candidate.id)
      if (isUsableLocalBlob(candidateFile?.blob, params.size)) {
        return {
          blob: candidateFile.blob,
          sourceId: candidate.id,
          contentHash: params.contentHash,
        }
      }
    }

    const cachedShares = await db.sharedCache
      .where('contentHash')
      .equals(params.contentHash)
      .toArray()
    for (const entry of cachedShares) {
      const key = `shared-${entry.code}`
      const sharedFile = await db.files.get(key)
      if (isUsableLocalBlob(sharedFile?.blob, params.size)) {
        return { blob: sharedFile.blob, sourceId: key, contentHash: params.contentHash }
      }
    }
  }

  if (params.fileName && params.size && params.size > 0) {
    const sameNames = await db.books.where('fileName').equals(params.fileName).toArray()
    for (const candidate of sameNames) {
      if (candidate.size !== params.size) continue
      const candidateFile = await db.files.get(candidate.id)
      if (isUsableLocalBlob(candidateFile?.blob, params.size)) {
        const hash = candidate.contentHash || (await computeBlobSha256(candidateFile.blob))
        if (!candidate.contentHash) {
          await db.books.update(candidate.id, { contentHash: hash }).catch(() => undefined)
        }
        return { blob: candidateFile.blob, sourceId: candidate.id, contentHash: hash }
      }
    }
  }

  return null
}

/**
 * Audits and heals local IndexedDB consistency across `books`, `files`, and `sharedCache`
 * with zero network/cloud calls.
 */
export async function reconcileLocalLibrary(
  ownerId?: string,
  options: { cleanOrphans?: boolean } = {},
): Promise<LocalAuditReport> {
  const persisted = await requestDurableLocalStorage()
  const allBooks = await db.books.toArray()
  const targetBooks = ownerId ? allBooks.filter((b) => bookOwner(b) === ownerId) : allBooks
  const allFileKeys = await db.files.toCollection().primaryKeys()

  // Index existing local blobs by SHA-256 so missing copies in other accounts/entries can self-heal.
  const hashToBlob = new Map<string, { blob: Blob; hash: string }>()
  let hashesComputed = 0
  let restoredFromLocal = 0
  let statusesHealed = 0
  let intactLocalFiles = 0
  let missingLocalFiles = 0

  for (const book of allBooks) {
    const fileRecord = await db.files.get(book.id)
    if (isUsableLocalBlob(fileRecord?.blob)) {
      let hash = book.contentHash || ''
      if (!hash) {
        hash = await computeBlobSha256(fileRecord.blob)
        await db.books.update(book.id, { contentHash: hash })
        hashesComputed += 1
      }
      if (!hashToBlob.has(hash)) {
        hashToBlob.set(hash, { blob: fileRecord.blob, hash })
      }
    }
  }

  const cachedShares = await db.sharedCache.toArray()
  for (const share of cachedShares) {
    const fileRecord = await db.files.get(`shared-${share.code}`)
    if (isUsableLocalBlob(fileRecord?.blob)) {
      const hash = share.contentHash || (await computeBlobSha256(fileRecord.blob))
      if (!share.contentHash) {
        await db.sharedCache.update(share.code, { contentHash: hash })
      }
      if (!hashToBlob.has(hash)) {
        hashToBlob.set(hash, { blob: fileRecord.blob, hash })
      }
    }
  }

  for (const book of targetBooks) {
    const direct = await db.files.get(book.id)
    let hasBlob = isUsableLocalBlob(direct?.blob)

    if (!hasBlob) {
      const reused =
        (book.contentHash && hashToBlob.get(book.contentHash)) ||
        (await findLocalReusableBlob({
          bookId: book.id,
          contentHash: book.contentHash,
          fileName: book.fileName,
          size: book.size,
          shareCode: book.shareCode,
        }))

      if (reused) {
        const blob = 'blob' in reused ? reused.blob : null
        const hash = 'contentHash' in reused ? reused.contentHash : reused.hash
        if (blob) {
          await saveBookFile(book.id, blob)
          hasBlob = true
          restoredFromLocal += 1
          if (!book.contentHash && hash) {
            await db.books.update(book.id, { contentHash: hash })
            hashesComputed += 1
          }
        }
      }
    }

    if (hasBlob) {
      intactLocalFiles += 1
      const latestBook = (await db.books.get(book.id)) ?? book
      const hashMatched =
        Boolean(latestBook.contentHash) &&
        Boolean(latestBook.syncedContentHash) &&
        latestBook.contentHash === latestBook.syncedContentHash
      const expectedStatus =
        latestBook.cloudUrl && latestBook.storagePath
          ? latestBook.cloudStatus === 'error' && !hashMatched
            ? 'error'
            : 'synced'
          : 'local'

      if (
        latestBook.cloudStatus === 'uploading' ||
        (latestBook.cloudStatus === 'cloud-only' && hasBlob) ||
        (latestBook.cloudStatus === 'local' && expectedStatus === 'synced' && hashMatched)
      ) {
        await db.books.update(book.id, { cloudStatus: expectedStatus })
        statusesHealed += 1
      }
    } else {
      missingLocalFiles += 1
      if (book.cloudUrl && book.storagePath && book.cloudStatus !== 'cloud-only') {
        await db.books.update(book.id, { cloudStatus: 'cloud-only' })
        statusesHealed += 1
      }
    }
  }

  const validBookIds = new Set(allBooks.map((b) => b.id))
  const validShareFileIds = new Set(cachedShares.map((s) => `shared-${s.code}`))
  const orphanIds = allFileKeys.filter(
    (key) => !validBookIds.has(key) && !validShareFileIds.has(key),
  )

  let orphanBlobsCleaned = 0
  if (options.cleanOrphans && orphanIds.length > 0) {
    await db.files.bulkDelete(orphanIds)
    orphanBlobsCleaned = orphanIds.length
  }

  return {
    checkedBooks: targetBooks.length,
    persisted,
    intactLocalFiles,
    restoredFromLocal,
    hashesComputed,
    statusesHealed,
    orphanBlobsCleaned,
    missingLocalFiles,
  }
}

export interface LocalLibraryBackupPayload {
  version: 1
  exportedAt: number
  ownerId: string
  books: Book[]
  bookmarks: Bookmark[]
  highlights: Highlight[]
  sessions: ReadingSession[]
  aiConversations: AiConversation[]
  aiProfiles: AiModelProfile[]
}

export async function exportLocalLibraryBackup(
  ownerId: string,
): Promise<LocalLibraryBackupPayload> {
  const books = await getBooksForOwner(ownerId)
  const bookIds = new Set(books.map((b) => b.id))
  const [allBookmarks, allHighlights, allSessions, allConversations, aiProfiles] =
    await Promise.all([
      db.bookmarks.toArray(),
      db.highlights.toArray(),
      db.sessions.toArray(),
      db.aiConversations.toArray(),
      getAiProfilesForOwner(ownerId),
    ])

  return {
    version: 1,
    exportedAt: Date.now(),
    ownerId,
    books,
    bookmarks: allBookmarks.filter((item) => bookIds.has(item.bookId)),
    highlights: allHighlights.filter((item) => bookIds.has(item.bookId)),
    sessions: allSessions.filter((item) => bookIds.has(item.bookId)),
    aiConversations: allConversations.filter((item) => bookIds.has(item.bookId)),
    aiProfiles,
  }
}

export async function importLocalLibraryBackup(
  payload: LocalLibraryBackupPayload,
  targetOwnerId: string,
): Promise<{ booksRestored: number; profilesRestored: number }> {
  if (!payload || payload.version !== 1 || !Array.isArray(payload.books)) {
    throw new Error('Tệp sao lưu không đúng định dạng Lumen.')
  }

  let booksRestored = 0
  let profilesRestored = 0

  await db.transaction(
    'rw',
    [db.books, db.files, db.bookmarks, db.highlights, db.sessions, db.aiConversations, db.aiProfiles],
    async () => {
      for (const item of payload.books) {
        if (!item?.id) continue
        const existing = await db.books.get(item.id)
        const hasLocal = Boolean(await db.files.get(item.id))
        const nextUpdated = item.updatedAt ?? 0
        if (!existing || nextUpdated >= (existing.updatedAt ?? 0)) {
          await db.books.put({
            ...item,
            ownerId: targetOwnerId,
            cloudStatus: hasLocal ? (item.cloudUrl ? 'synced' : 'local') : item.cloudUrl ? 'cloud-only' : 'local',
          })
          booksRestored += 1
        }
      }

      if (Array.isArray(payload.bookmarks) && payload.bookmarks.length > 0) {
        await db.bookmarks.bulkPut(payload.bookmarks)
      }
      if (Array.isArray(payload.highlights) && payload.highlights.length > 0) {
        await db.highlights.bulkPut(payload.highlights)
      }
      if (Array.isArray(payload.sessions) && payload.sessions.length > 0) {
        for (const s of payload.sessions) {
          if (!s?.id) continue
          const existing = await db.sessions.get(s.id)
          if (!existing || s.seconds > existing.seconds) await db.sessions.put(s)
        }
      }
      if (Array.isArray(payload.aiConversations) && payload.aiConversations.length > 0) {
        for (const conv of payload.aiConversations) {
          if (!conv?.id) continue
          const existing = await db.aiConversations.get(conv.id)
          if (!existing || conv.updatedAt > existing.updatedAt) {
            await db.aiConversations.put(conv)
          }
        }
      }
      if (Array.isArray(payload.aiProfiles) && payload.aiProfiles.length > 0) {
        for (const prof of payload.aiProfiles) {
          if (!prof?.id) continue
          const existing = await db.aiProfiles.get(prof.id)
          if (!existing || prof.updatedAt > existing.updatedAt) {
            await db.aiProfiles.put({ ...prof, ownerId: targetOwnerId })
            profilesRestored += 1
          }
        }
      }
    },
  )

  return { booksRestored, profilesRestored }
}

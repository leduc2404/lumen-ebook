import { bookOwner, computeBlobSha256, db, LOCAL_OWNER, saveBookFile } from '@/lib/db'
import type { Book, ImportResult } from '@/lib/types'
import { isPdfFile, uid } from '@/lib/utils'

export async function importPdfFile(
  file: File,
  password?: string,
  ownerId = LOCAL_OWNER,
): Promise<ImportResult> {
  if (!isPdfFile(file)) {
    throw new Error('Chỉ hỗ trợ tệp PDF.')
  }

  const contentHash = await computeBlobSha256(file)
  const [sameNames, sameHashes] = await Promise.all([
    db.books.where('fileName').equals(file.name).toArray(),
    db.books.where('contentHash').equals(contentHash).toArray(),
  ])
  const existing =
    sameHashes.find((item) => bookOwner(item) === ownerId) ??
    sameNames.find((item) => item.size === file.size && bookOwner(item) === ownerId)

  if (existing) {
    const existingFile = await db.files.get(existing.id)
    if (!existingFile?.blob || existingFile.blob.size !== file.size) {
      await saveBookFile(existing.id, file)
    }
    if (!existing.contentHash) {
      await db.books.update(existing.id, { contentHash }).catch(() => undefined)
    }
    return { book: existing, duplicate: true }
  }

  // Lazy-load the PDF engine so the initial library screen never pays for pdf.js.
  const { extractPdfInfo, rememberBookPassword } = await import('@/lib/pdf')
  const info = await extractPdfInfo(file, password)
  const id = uid()
  const now = Date.now()

  const book: Book = {
    id,
    ownerId,
    title: info.title,
    author: info.author,
    fileName: file.name,
    size: file.size,
    pageCount: info.pageCount,
    cover: info.cover,
    accent: info.accent,
    tags: info.tags,
    favorite: 0,
    status: 'unread',
    progress: { page: 0, percent: 0, scrollRatio: 0, updatedAt: 0 },
    addedAt: now,
    lastOpenedAt: 0,
    finishedAt: null,
    language: info.language,
    subject: info.subject,
    insight: info.insight,
    cloudStatus: 'local',
    contentHash,
    updatedAt: now,
  }

  await db.transaction('rw', [db.books, db.files], async () => {
    await db.books.add(book)
    await db.files.add({ id, blob: file })
  })

  if (password) rememberBookPassword(id, password)

  return { book, duplicate: false }
}

export async function renameBook(bookId: string, title: string, author: string) {
  const nextTitle = title.trim()
  if (!nextTitle) throw new Error('Tên sách không được để trống.')
  await db.books.update(bookId, {
    title: nextTitle,
    author: author.trim() || 'Không rõ tác giả',
    updatedAt: Date.now(),
  })
}

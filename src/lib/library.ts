import { bookOwner, computeBlobSha256, db, LOCAL_OWNER, saveBookFile } from '@/lib/db'
import {
  bookCategory,
  detectBookFormat,
  isSupportedBookFile,
} from '@/lib/formats'
import type { Book, ImportResult } from '@/lib/types'
import { uid } from '@/lib/utils'

export async function importBookFile(
  file: File,
  password?: string,
  ownerId = LOCAL_OWNER,
): Promise<ImportResult> {
  if (!isSupportedBookFile(file)) {
    throw new Error(
      'Định dạng tệp chưa được hỗ trợ. Hỗ trợ: PDF, EPUB, Kindle (MOBI/AZW3/AZW/PRC), FB2 và Truyện tranh (CBZ/CBR/CBT/CB7).',
    )
  }

  const detectedFormat = await detectBookFormat(file, file.name)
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
    if (!existing.contentHash || !existing.format) {
      await db.books
        .update(existing.id, {
          contentHash: existing.contentHash || contentHash,
          format: existing.format || detectedFormat,
        })
        .catch(() => undefined)
    }
    return { book: existing, duplicate: true }
  }

  const id = uid()
  const now = Date.now()
  const category = bookCategory({ format: detectedFormat, fileName: file.name })
  let book: Book

  if (category === 'pdf') {
    // Lazy-load the PDF engine so the initial library screen never pays for pdf.js.
    const { extractPdfInfo, rememberBookPassword } = await import('@/lib/pdf')
    const info = await extractPdfInfo(file, password)
    book = {
      id,
      ownerId,
      format: 'pdf',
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
    if (password) rememberBookPassword(id, password)
  } else if (category === 'ebook') {
    const { extractEbookInfo } = await import('@/lib/ebook')
    const info = await extractEbookInfo(file, detectedFormat)
    book = {
      id,
      ownerId,
      format: info.format,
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
      publisher: info.publisher,
      description: info.description,
      series: info.series,
      seriesIndex: info.seriesIndex,
      insight: null,
      cloudStatus: 'local',
      contentHash,
      updatedAt: now,
    }
  } else {
    const { extractComicInfo } = await import('@/lib/comic')
    const info = await extractComicInfo(file, detectedFormat, password)
    book = {
      id,
      ownerId,
      format: info.format,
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
      publisher: info.publisher,
      description: info.description,
      series: info.series,
      seriesIndex: info.seriesIndex,
      comicMeta: info.comicMeta,
      insight: null,
      cloudStatus: 'local',
      contentHash,
      updatedAt: now,
    }
  }

  await db.transaction('rw', [db.books, db.files], async () => {
    await db.books.add(book)
    await db.files.add({ id, blob: file })
  })

  return { book, duplicate: false }
}

/** Backward-compatible alias. */
export const importPdfFile = importBookFile

export async function renameBook(bookId: string, title: string, author: string) {
  const nextTitle = title.trim()
  if (!nextTitle) throw new Error('Tên sách không được để trống.')
  await db.books.update(bookId, {
    title: nextTitle,
    author: author.trim() || 'Không rõ tác giả',
    updatedAt: Date.now(),
  })
}

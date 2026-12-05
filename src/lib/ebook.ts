import type { FoliateBook, FoliateMetadata, FoliateTocItem } from '@/lib/foliate/view.js'
import {
  renderImageBlobToCover,
  titleFromBookFileName,
} from '@/lib/formats'
import type { BookFormat, TocItem } from '@/lib/types'
import { cleanTitle } from '@/lib/utils'

export interface ExtractedEbookInfo {
  format: BookFormat
  title: string
  author: string
  publisher: string | null
  description: string | null
  series: string | null
  seriesIndex: string | null
  subject: string | null
  language: string | null
  pageCount: number
  cover: string
  accent: string
  tags: string[]
}

function pickLocalizedText(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['vi', 'vi-VN', 'en', 'en-US']) {
      if (typeof record[key] === 'string' && record[key].trim()) {
        return record[key].trim()
      }
    }
    for (const val of Object.values(record)) {
      if (typeof val === 'string' && val.trim()) return val.trim()
    }
  }
  return ''
}

function formatAuthor(author: FoliateMetadata['author']): string {
  if (!author) return 'Không rõ tác giả'
  const items = Array.isArray(author) ? author : [author]
  const names = items
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim()
      if (entry && typeof entry === 'object') return pickLocalizedText(entry.name)
      return ''
    })
    .filter(Boolean)
  return names.length > 0 ? names.join(', ') : 'Không rõ tác giả'
}

function formatLanguage(lang: FoliateMetadata['language']): string | null {
  if (!lang) return null
  if (Array.isArray(lang)) return lang.find((l) => typeof l === 'string' && l.trim())?.trim() ?? null
  return typeof lang === 'string' && lang.trim() ? lang.trim() : null
}

function formatSubjects(subjects: FoliateMetadata['subject']): string[] {
  if (!Array.isArray(subjects)) return []
  const list = subjects
    .map((s) => (typeof s === 'string' ? s.trim() : s?.name?.trim() ?? ''))
    .filter((s) => s.length > 0 && s.length <= 42)
  return Array.from(new Set(list)).slice(0, 6)
}

function stripHtmlTags(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Checks if a Kindle/MOBI PDB file has PalmDOC encryption (DRM) enabled.
 * Record 0 offset +12 (uint16 big-endian): 0 = none, 1 = old Mobipocket DRM, 2 = Amazon DRM.
 */
async function checkKindleDrm(blob: Blob): Promise<{ encrypted: boolean; isKf8: boolean }> {
  try {
    const header = new DataView(await blob.slice(0, Math.min(256, blob.size)).arrayBuffer())
    if (header.byteLength < 86) return { encrypted: false, isKf8: false }
    const numRecords = header.getUint16(76, false)
    if (numRecords < 1) return { encrypted: false, isKf8: false }
    const record0Offset = header.getUint32(78, false)
    if (record0Offset + 40 > blob.size) return { encrypted: false, isKf8: false }
    const rec0 = new DataView(await blob.slice(record0Offset, record0Offset + 128).arrayBuffer())
    const encryption = rec0.getUint16(12, false)
    const mobiVersion = rec0.byteLength >= 40 ? rec0.getUint32(36, false) : 0
    return { encrypted: encryption > 0, isKf8: mobiVersion >= 8 }
  } catch {
    return { encrypted: false, isKf8: false }
  }
}

const FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
])

async function checkEpubDrm(loadText: (name: string) => Promise<string | null>): Promise<boolean> {
  const xml = await loadText('META-INF/encryption.xml').catch(() => null)
  if (!xml) return false
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const methods = Array.from(doc.getElementsByTagNameNS('*', 'EncryptionMethod'))
    if (methods.length === 0) return false
    // If every encrypted entry is standard font obfuscation, the EPUB is NOT DRM-locked.
    return methods.some((el) => {
      const algo = el.getAttribute('Algorithm') || ''
      return algo.length > 0 && !FONT_OBFUSCATION_ALGORITHMS.has(algo)
    })
  } catch {
    return false
  }
}

async function createZipLoader(blob: Blob) {
  const { configure, ZipReader, BlobReader, TextWriter, BlobWriter } = await import(
    '@zip.js/zip.js'
  )
  configure({ useWebWorkers: false })
  const reader = new ZipReader(new BlobReader(blob))
  const entries = await reader.getEntries()
  const map = new Map(entries.map((entry) => [entry.filename, entry]))
  const loadText = async (name: string) => {
    const entry = map.get(name)
    if (!entry || entry.directory || !entry.getData) return null
    return entry.getData(new TextWriter())
  }
  const loadBlob = async (name: string, type?: string) => {
    const entry = map.get(name)
    if (!entry || entry.directory || !entry.getData) return null
    return entry.getData(new BlobWriter(type))
  }
  const getSize = (name: string) => map.get(name)?.uncompressedSize ?? 0
  return {
    entries,
    loadText,
    loadBlob,
    getSize,
    close: () => reader.close().catch(() => undefined),
  }
}

export async function extractEbookInfo(
  file: File,
  detectedFormat: BookFormat,
): Promise<ExtractedEbookInfo> {
  let metadata: FoliateMetadata | undefined
  let coverBlob: Blob | null = null
  let sectionCount = 1
  let resolvedFormat: BookFormat = detectedFormat

  if (detectedFormat === 'mobi' || detectedFormat === 'azw3' || detectedFormat === 'azw') {
    const drmCheck = await checkKindleDrm(file)
    if (drmCheck.encrypted) {
      throw new Error(
        'Tệp Kindle này đang bị khóa bảo vệ bản quyền Amazon DRM nên trình duyệt không thể giải mã. Hãy dùng bản không có DRM (DRM-free).',
      )
    }
    if (drmCheck.isKf8 && resolvedFormat === 'mobi') {
      resolvedFormat = 'azw3'
    }
    const [{ readMobiMetadata }, { unzlibSync }] = await Promise.all([
      import('@/lib/foliate/mobi.js'),
      import('fflate'),
    ])
    const res = await readMobiMetadata(file, { unzlib: unzlibSync })
    metadata = res.metadata
    coverBlob = (await Promise.resolve(res.getCover?.()).catch(() => null)) ?? null
    // Estimate readable virtual pages (~1800 bytes/page) when metadataOnly skips full unpack.
    sectionCount = Math.max(1, Math.round(file.size / 18_000))
  } else if (detectedFormat === 'epub') {
    const loader = await createZipLoader(file)
    try {
      if (await checkEpubDrm(loader.loadText)) {
        throw new Error(
          'Tệp EPUB này đang được bảo vệ bởi DRM (Adobe ADEPT / FairPlay) nên không thể đọc trên trình duyệt.',
        )
      }
      const { EPUB } = await import('@/lib/foliate/epub.js')
      const epub = await new EPUB(loader).init()
      metadata = epub.metadata
      sectionCount = Math.max(1, epub.sections?.length ?? 1)
      coverBlob = (await Promise.resolve(epub.getCover?.()).catch(() => null)) ?? null
      epub.destroy?.()
    } finally {
      await loader.close()
    }
  } else if (detectedFormat === 'fb2') {
    const { makeFB2 } = await import('@/lib/foliate/fb2.js')
    let targetBlob: Blob = file
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      const loader = await createZipLoader(file)
      try {
        const fb2Entry =
          loader.entries.find((e) => e.filename.toLowerCase().endsWith('.fb2')) ?? loader.entries[0]
        const extracted = fb2Entry ? await loader.loadBlob(fb2Entry.filename) : null
        if (extracted) targetBlob = extracted
      } finally {
        await loader.close()
      }
    }
    const fb2 = await makeFB2(targetBlob)
    metadata = fb2.metadata
    sectionCount = Math.max(1, fb2.sections?.length ?? 1)
    coverBlob = (await Promise.resolve(fb2.getCover?.()).catch(() => null)) ?? null
    fb2.destroy?.()
  }

  const rawTitle = pickLocalizedText(metadata?.title)
  const title = cleanTitle(rawTitle) || titleFromBookFileName(file.name)
  const author = formatAuthor(metadata?.author)
  const publisher =
    typeof metadata?.publisher === 'string'
      ? metadata.publisher.trim() || null
      : pickLocalizedText(metadata?.publisher?.name) || null
  const description = metadata?.description ? stripHtmlTags(metadata.description).slice(0, 600) : null
  const rawSeriesInfo = metadata?.belongsTo?.series ?? metadata?.belongsTo?.collection
  const seriesInfo = Array.isArray(rawSeriesInfo) ? rawSeriesInfo[0] : rawSeriesInfo
  const series = seriesInfo ? pickLocalizedText(seriesInfo.name) || null : null
  const seriesIndex =
    seriesInfo?.position != null && String(seriesInfo.position).trim()
      ? String(seriesInfo.position).trim()
      : null
  const tags = formatSubjects(metadata?.subject)
  const language = formatLanguage(metadata?.language)
  const { cover, accent } = await renderImageBlobToCover(coverBlob, title)

  return {
    format: resolvedFormat,
    title,
    author,
    publisher,
    description,
    series,
    seriesIndex,
    subject: tags[0] ?? null,
    language,
    pageCount: sectionCount,
    cover,
    accent,
    tags,
  }
}

export async function openFoliateBook(
  blob: Blob,
  fileName: string,
  format: BookFormat,
): Promise<FoliateBook> {
  if (format === 'mobi' || format === 'azw3' || format === 'azw') {
    const drmCheck = await checkKindleDrm(blob)
    if (drmCheck.encrypted) {
      throw new Error(
        'Tệp Kindle này có khóa DRM Amazon. Lumen chỉ mở được sách Kindle không DRM (.mobi, .azw3, .azw, .prc).',
      )
    }
  }

  const file = new File([blob], fileName, { type: blob.type || undefined })
  const { makeBook } = await import('@/lib/foliate/view.js')
  return makeBook(file)
}

export function convertFoliateToc(
  items: FoliateTocItem[] | undefined | null,
  depth = 0,
  prefix = 'toc',
): TocItem[] {
  if (!Array.isArray(items) || items.length === 0) return []
  return items.map((item, idx) => {
    const id = `${prefix}-${depth}-${idx}`
    return {
      id,
      title: (item.label || `Mục ${idx + 1}`).replace(/\s+/g, ' ').trim(),
      page: null,
      href: item.href || null,
      depth,
      children: convertFoliateToc(item.subitems, depth + 1, id),
    }
  })
}

/**
 * Extracts clean plain text from an EPUB / Kindle / FB2 section for AI summarization,
 * Q&A tools, and text-to-speech.
 */
export async function extractEbookSectionText(
  book: FoliateBook,
  sectionIndex: number,
): Promise<string> {
  const section = book.sections[sectionIndex]
  if (!section) return ''

  let doc: Document | null = null
  try {
    if (section.createDocument) {
      doc = await section.createDocument()
    } else if (section.load) {
      const url = await section.load()
      const res = await fetch(url)
      const html = await res.text()
      doc = new DOMParser().parseFromString(html, 'text/html')
    }
  } catch {
    return ''
  }
  if (!doc) return ''

  const body = doc.body ?? doc.documentElement
  if (!body) return ''
  const clone = body.cloneNode(true) as HTMLElement
  for (const el of clone.querySelectorAll('script, style, noscript, svg')) {
    el.remove()
  }
  return (clone.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function ebookErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    if (/drm|encrypted|kfx|chưa hỗ trợ/i.test(error.message)) return error.message
    if (/not supported|unsupported/i.test(error.message)) {
      return 'Định dạng tệp chưa được hỗ trợ hoặc tệp đã bị hỏng.'
    }
    return error.message
  }
  return 'Không thể mở cuốn sách điện tử này. Hãy kiểm tra lại tệp nguồn.'
}

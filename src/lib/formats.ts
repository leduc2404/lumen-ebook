import type { Book, BookCategory, BookFormat } from '@/lib/types'
import { cleanTitle } from '@/lib/utils'

export const SUPPORTED_EXTENSIONS = [
  '.pdf',
  '.epub',
  '.mobi',
  '.azw3',
  '.azw',
  '.prc',
  '.kf8',
  '.fb2',
  '.fbz',
  '.fb2.zip',
  '.cbz',
  '.cbr',
  '.cbt',
  '.cb7',
] as const

export const SUPPORTED_FILE_ACCEPT = [
  'application/pdf',
  'application/epub+zip',
  'application/x-mobipocket-ebook',
  'application/vnd.amazon.ebook',
  'application/x-fictionbook+xml',
  'application/vnd.comicbook+zip',
  'application/vnd.comicbook-rar',
  'application/x-cbz',
  'application/x-cbr',
  'application/x-cbt',
  'application/x-cb7',
  ...SUPPORTED_EXTENSIONS,
].join(',')

export interface FormatBadgeMeta {
  format: BookFormat
  label: string
  longLabel: string
  category: BookCategory
  mimeType: string
  extension: string
  badgeClass: string
}

const FORMAT_META: Record<BookFormat, FormatBadgeMeta> = {
  pdf: {
    format: 'pdf',
    label: 'PDF',
    longLabel: 'Tài liệu PDF',
    category: 'pdf',
    mimeType: 'application/pdf',
    extension: '.pdf',
    badgeClass: 'border-rose-500/30 bg-rose-500/12 text-rose-600 dark:text-rose-300',
  },
  epub: {
    format: 'epub',
    label: 'EPUB',
    longLabel: 'Sách điện tử EPUB',
    category: 'ebook',
    mimeType: 'application/epub+zip',
    extension: '.epub',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  azw3: {
    format: 'azw3',
    label: 'AZW3',
    longLabel: 'Amazon Kindle (KF8/AZW3)',
    category: 'ebook',
    mimeType: 'application/vnd.amazon.ebook',
    extension: '.azw3',
    badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  mobi: {
    format: 'mobi',
    label: 'MOBI',
    longLabel: 'Amazon Kindle (MOBI)',
    category: 'ebook',
    mimeType: 'application/x-mobipocket-ebook',
    extension: '.mobi',
    badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  azw: {
    format: 'azw',
    label: 'AZW',
    longLabel: 'Amazon Kindle (AZW)',
    category: 'ebook',
    mimeType: 'application/vnd.amazon.ebook',
    extension: '.azw',
    badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  fb2: {
    format: 'fb2',
    label: 'FB2',
    longLabel: 'FictionBook 2',
    category: 'ebook',
    mimeType: 'application/x-fictionbook+xml',
    extension: '.fb2',
    badgeClass: 'border-teal-500/30 bg-teal-500/12 text-teal-700 dark:text-teal-300',
  },
  cbz: {
    format: 'cbz',
    label: 'CBZ',
    longLabel: 'Truyện tranh CBZ',
    category: 'comic',
    mimeType: 'application/vnd.comicbook+zip',
    extension: '.cbz',
    badgeClass: 'border-violet-500/30 bg-violet-500/12 text-violet-700 dark:text-violet-300',
  },
  cbr: {
    format: 'cbr',
    label: 'CBR',
    longLabel: 'Truyện tranh CBR (RAR)',
    category: 'comic',
    mimeType: 'application/vnd.comicbook-rar',
    extension: '.cbr',
    badgeClass: 'border-purple-500/30 bg-purple-500/12 text-purple-700 dark:text-purple-300',
  },
  cbt: {
    format: 'cbt',
    label: 'CBT',
    longLabel: 'Truyện tranh CBT (TAR)',
    category: 'comic',
    mimeType: 'application/x-cbt',
    extension: '.cbt',
    badgeClass: 'border-indigo-500/30 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  },
  cb7: {
    format: 'cb7',
    label: 'CB7',
    longLabel: 'Truyện tranh CB7 (7-Zip)',
    category: 'comic',
    mimeType: 'application/x-cb7',
    extension: '.cb7',
    badgeClass: 'border-fuchsia-500/30 bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300',
  },
}

export function formatBadgeMeta(format?: BookFormat | null): FormatBadgeMeta {
  return FORMAT_META[format ?? 'pdf'] ?? FORMAT_META.pdf
}

export function bookFormat(book: Pick<Book, 'format' | 'fileName'> | null | undefined): BookFormat {
  if (!book) return 'pdf'
  if (book.format && book.format in FORMAT_META) return book.format
  return detectFormatFromName(book.fileName) ?? 'pdf'
}

export function bookCategory(book: Pick<Book, 'format' | 'fileName'> | null | undefined): BookCategory {
  return formatBadgeMeta(bookFormat(book)).category
}

export function mimeTypeForFormat(format?: BookFormat | null): string {
  return formatBadgeMeta(format).mimeType
}

export function extensionForFormat(format?: BookFormat | null): string {
  return formatBadgeMeta(format).extension
}

export function detectFormatFromName(fileName: string): BookFormat | null {
  const lower = fileName.trim().toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.epub')) return 'epub'
  if (lower.endsWith('.azw3') || lower.endsWith('.kf8')) return 'azw3'
  if (lower.endsWith('.mobi') || lower.endsWith('.prc')) return 'mobi'
  if (lower.endsWith('.azw')) return 'azw'
  if (lower.endsWith('.fb2') || lower.endsWith('.fbz') || lower.endsWith('.fb2.zip')) return 'fb2'
  if (lower.endsWith('.cbz')) return 'cbz'
  if (lower.endsWith('.cbr')) return 'cbr'
  if (lower.endsWith('.cbt')) return 'cbt'
  if (lower.endsWith('.cb7')) return 'cb7'
  return null
}

export function isUnsupportedKindleKfx(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase()
  return lower.endsWith('.kfx') || lower.endsWith('.azw8') || lower.endsWith('.kfx-zip')
}

export function isSupportedBookFile(file: File): boolean {
  if (isUnsupportedKindleKfx(file.name)) return true // let importer show helpful KFX message
  if (detectFormatFromName(file.name) !== null) return true
  const mime = (file.type || '').toLowerCase()
  return (
    mime === 'application/pdf' ||
    mime === 'application/epub+zip' ||
    mime === 'application/x-mobipocket-ebook' ||
    mime === 'application/vnd.amazon.ebook' ||
    mime === 'application/x-fictionbook+xml' ||
    mime === 'application/vnd.comicbook+zip' ||
    mime === 'application/vnd.comicbook-rar' ||
    mime === 'application/x-cbz' ||
    mime === 'application/x-cbr' ||
    mime === 'application/x-cbt' ||
    mime === 'application/x-cb7'
  )
}

export function titleFromBookFileName(fileName: string): string {
  const stripped = fileName
    .replace(/\.(pdf|epub|mobi|azw3|azw|prc|kf8|fb2\.zip|fb2|fbz|cbz|cbr|cbt|cb7)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleanTitle(stripped) || 'Tài liệu chưa đặt tên'
}

export type ArchiveContainerKind = 'zip' | 'rar' | '7z' | 'tar' | 'unknown'

/**
 * Inspects file magic bytes to identify the true underlying container regardless of extension.
 * Essential for comics where `.cbr` files are often renamed ZIPs and vice versa.
 */
export async function sniffArchiveContainer(blob: Blob): Promise<ArchiveContainerKind> {
  const head = new Uint8Array(await blob.slice(0, Math.min(512, blob.size)).arrayBuffer())
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07)) {
    return 'zip'
  }
  // RAR4: 52 61 72 21 1A 07 00 ; RAR5: 52 61 72 21 1A 07 01 00
  if (
    head.length >= 7 &&
    head[0] === 0x52 &&
    head[1] === 0x61 &&
    head[2] === 0x72 &&
    head[3] === 0x21 &&
    head[4] === 0x1a &&
    head[5] === 0x07
  ) {
    return 'rar'
  }
  // 7-Zip: 37 7A BC AF 27 1C
  if (
    head.length >= 6 &&
    head[0] === 0x37 &&
    head[1] === 0x7a &&
    head[2] === 0xbc &&
    head[3] === 0xaf &&
    head[4] === 0x27 &&
    head[5] === 0x1c
  ) {
    return '7z'
  }
  // USTAR TAR signature at byte offset 257 ("ustar")
  if (
    head.length >= 262 &&
    head[257] === 0x75 &&
    head[258] === 0x73 &&
    head[259] === 0x74 &&
    head[260] === 0x61 &&
    head[261] === 0x72
  ) {
    return 'tar'
  }
  return 'unknown'
}

/**
 * Detects exact book format combining magic bytes (highest priority) and file name.
 */
export async function detectBookFormat(blob: Blob, fileName: string): Promise<BookFormat> {
  if (isUnsupportedKindleKfx(fileName)) {
    throw new Error(
      'Định dạng Amazon KFX (.kfx) dùng cấu trúc Ion đóng gói độc quyền chưa hỗ trợ đọc trực tiếp trên trình duyệt. Hãy chuyển sang EPUB hoặc AZW3 (không DRM) bằng Calibre để đọc hoàn hảo trên Lumen.',
    )
  }

  const head = new Uint8Array(await blob.slice(0, Math.min(512, blob.size)).arrayBuffer())
  const byName = detectFormatFromName(fileName)

  // PDF magic: %PDF-
  if (
    head.length >= 5 &&
    head[0] === 0x25 &&
    head[1] === 0x50 &&
    head[2] === 0x44 &&
    head[3] === 0x46 &&
    head[4] === 0x2d
  ) {
    return 'pdf'
  }

  // Kindle / Mobipocket PDB magic at offset 60..68 ("BOOKMOBI" or "TEXtREAd")
  if (head.length >= 68) {
    const pdbType = String.fromCharCode(...head.slice(60, 68))
    if (pdbType === 'BOOKMOBI' || pdbType === 'TEXtREAd') {
      if (byName === 'azw3' || byName === 'azw' || byName === 'mobi') return byName
      return 'mobi'
    }
  }

  const container = await sniffArchiveContainer(blob)
  if (container === 'rar') return 'cbr'
  if (container === '7z') return 'cb7'
  if (container === 'tar') return 'cbt'

  if (container === 'zip') {
    if (byName === 'cbz' || byName === 'cbr' || byName === 'cbt' || byName === 'cb7') {
      return 'cbz'
    }
    if (byName === 'fb2') return 'fb2'
    if (byName === 'epub') return 'epub'
    // Peek uncompressed ASCII header for "mimetypeapplication/epub+zip"
    const headAscii = String.fromCharCode(...head.slice(0, Math.min(128, head.length)))
    if (headAscii.includes('application/epub+zip') || headAscii.includes('META-INF/container.xml')) {
      return 'epub'
    }
    return byName ?? 'cbz'
  }

  // FictionBook XML text sniff
  const textSnippet = new TextDecoder('utf-8', { fatal: false }).decode(head.slice(0, 256))
  if (textSnippet.includes('<FictionBook')) return 'fb2'

  if (byName) return byName
  throw new Error(
    'Định dạng tệp chưa được hỗ trợ. Lumen hỗ trợ PDF, EPUB, Amazon Kindle (MOBI, AZW3, AZW, PRC), FB2 và truyện tranh (CBZ, CBR, CBT, CB7).',
  )
}

/**
 * Generates a crisp, compact cover data URL + dominant accent hex color from any image Blob.
 */
export async function renderImageBlobToCover(
  blob: Blob | null | undefined,
  fallbackSeed = 'lumen',
): Promise<{ cover: string; accent: string }> {
  const fallbackAccent = pickFallbackAccent(fallbackSeed)
  if (!blob || blob.size === 0) return { cover: '', accent: fallbackAccent }

  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('invalid-cover-image'))
      el.src = url
    })
    const naturalW = img.naturalWidth || 400
    const naturalH = img.naturalHeight || 600
    const maxW = 420
    const maxH = 600
    const scale = Math.min(1, maxW / naturalW, maxH / naturalH)
    const width = Math.max(1, Math.round(naturalW * scale))
    const height = Math.max(1, Math.round(naturalH * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { cover: '', accent: fallbackAccent }

    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)

    const accent = extractCanvasAccent(ctx, width, height) || fallbackAccent
    let cover = canvas.toDataURL('image/webp', 0.84)
    if (!cover.startsWith('data:image/webp') || cover.length > 260_000) {
      cover = canvas.toDataURL('image/jpeg', 0.82)
    }
    return { cover, accent }
  } catch {
    return { cover: '', accent: fallbackAccent }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function extractCanvasAccent(ctx: CanvasRenderingContext2D, width: number, height: number): string {
  try {
    const sample = ctx.getImageData(0, 0, width, height).data
    const step = Math.max(4, Math.floor((width * height) / 900)) * 4
    let bestScore = -1
    let best = [43, 76, 126]

    for (let i = 0; i < sample.length; i += step) {
      const r = sample[i]
      const g = sample[i + 1]
      const b = sample[i + 2]
      const a = sample[i + 3]
      if (a < 180) continue
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const lum = (max + min) / 510
      if (lum < 0.14 || lum > 0.84) continue
      const sat = max === 0 ? 0 : (max - min) / max
      const score = sat * 1.4 + (0.5 - Math.abs(lum - 0.45))
      if (score > bestScore) {
        bestScore = score
        best = [r, g, b]
      }
    }
    const [r, g, b] = best
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
  } catch {
    return ''
  }
}

const ACCENT_PALETTE = [
  '#2b4c7e',
  '#1b6e53',
  '#8c4a2b',
  '#6c3f8d',
  '#9e3248',
  '#2c6278',
  '#5e548e',
  '#7c5d2f',
]

export function pickFallbackAccent(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return ACCENT_PALETTE[hash % ACCENT_PALETTE.length]
}

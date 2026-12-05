import {
  renderImageBlobToCover,
  sniffArchiveContainer,
  titleFromBookFileName,
  type ArchiveContainerKind,
} from '@/lib/formats'
import type { BookFormat, ComicBookMeta, TocItem } from '@/lib/types'
import { cleanTitle } from '@/lib/utils'

const IMAGE_EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.jxl': 'image/jxl',
}

const IMAGE_EXTENSIONS = Object.keys(IMAGE_EXT_MIME)

export function imageMimeFromName(name: string): string {
  const lower = name.toLowerCase()
  for (const ext of IMAGE_EXTENSIONS) {
    if (lower.endsWith(ext)) return IMAGE_EXT_MIME[ext]
  }
  return 'image/jpeg'
}

/**
 * Segment-by-segment natural numeric sorting (ported from readest/foliate-js):
 * Keeps "Chapter 60/001.jpg" before "Chapter 60 (2)/001.jpg" and "2.jpg" before "10.jpg".
 */
const naturalCollator = new Intl.Collator([], { numeric: true, sensitivity: 'base' })

export function compareComicPaths(a: string, b: string): number {
  const as = a.replace(/\\/g, '/').split('/')
  const bs = b.replace(/\\/g, '/').split('/')
  const len = Math.min(as.length, bs.length)
  for (let i = 0; i < len; i += 1) {
    const cmp = naturalCollator.compare(as[i], bs[i])
    if (cmp !== 0) return cmp
  }
  return as.length - bs.length
}

function isComicImagePath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.endsWith('/')) return false
  if (normalized.startsWith('__MACOSX/') || normalized.includes('/__MACOSX/')) return false
  const base = normalized.split('/').pop()?.toLowerCase() ?? ''
  if (!base || base.startsWith('.')) return false
  return IMAGE_EXTENSIONS.some((ext) => base.endsWith(ext))
}

function isComicInfoXmlPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normalized.startsWith('__MACOSX/')) return false
  const base = normalized.split('/').pop()?.toLowerCase() ?? ''
  return base === 'comicinfo.xml'
}

export interface ParsedComicMetadata {
  title?: string
  series?: string
  seriesIndex?: string
  volume?: string
  count?: string
  author?: string
  publisher?: string
  description?: string
  language?: string
  tags: string[]
  comicMeta: ComicBookMeta
}

/**
 * Parses ComicInfo.xml (Anansi Project / Komga / Kavita / Mihon standard).
 */
export function parseComicInfoXml(xmlText: string, fileNameHint = ''): ParsedComicMetadata | null {
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(xmlText, 'application/xml')
  } catch {
    return null
  }
  if (!doc || doc.getElementsByTagName('parsererror').length > 0) return null

  const get = (tag: string) =>
    doc.getElementsByTagName(tag).item(0)?.textContent?.trim() || undefined

  const writer = get('Writer')
  const penciller = get('Penciller')
  const inker = get('Inker')
  const authorParts = Array.from(
    new Set([writer, penciller, inker].filter((v): v is string => Boolean(v))),
  )

  const genresAndTags = [get('Genre'), get('Tags')]
    .flatMap((v) => v?.split(/[,;|]/).map((s) => s.trim()).filter(Boolean) ?? [])
    .filter((s) => s.length <= 42)
  const tags = Array.from(new Set(genresAndTags)).slice(0, 6)

  const mangaTag = (get('Manga') ?? '').toLowerCase()
  const language = get('LanguageISO')
  const bwTag = (get('BlackAndWhite') ?? '').toLowerCase()

  const isManga =
    mangaTag === 'yesandrighttoleft' ||
    mangaTag === 'yes' ||
    (mangaTag !== 'no' && detectMangaHeuristic(fileNameHint, language))
  const readingDirection: 'rtl' | 'ltr' =
    mangaTag === 'yesandrighttoleft'
      ? 'rtl'
      : mangaTag === 'no'
        ? 'ltr'
        : isManga
          ? 'rtl'
          : 'ltr'

  const doublePages: number[] = []
  let frontCoverIndex = 0
  const pageEls = Array.from(doc.getElementsByTagName('Page'))
  for (const el of pageEls) {
    const idx = Number.parseInt(el.getAttribute('Image') ?? '', 10)
    if (!Number.isFinite(idx) || idx < 0) continue
    const type = (el.getAttribute('Type') ?? '').toLowerCase()
    const doublePage = (el.getAttribute('DoublePage') ?? '').toLowerCase()
    if (type === 'frontcover') frontCoverIndex = idx
    if (doublePage === 'true') doublePages.push(idx)
  }

  const series = get('Series')
  const number = get('Number')
  const volume = get('Volume')
  const rawTitle = get('Title')
  const combinedTitle =
    rawTitle ||
    (series && number
      ? `${series} #${number}`
      : series && volume
        ? `${series} Vol. ${volume}`
        : series)

  return {
    title: combinedTitle,
    series,
    seriesIndex: number || volume,
    volume,
    count: get('Count'),
    author: authorParts.length > 0 ? authorParts.join(', ') : undefined,
    publisher: get('Publisher'),
    description: get('Summary')?.slice(0, 600),
    language,
    tags,
    comicMeta: {
      isManga,
      readingDirection,
      blackAndWhite: bwTag === 'yes',
      doublePages: doublePages.length > 0 ? doublePages : undefined,
      frontCoverIndex,
    },
  }
}

/**
 * Parses ComicBookInfo/1.0 JSON stored in ZIP archive comments.
 */
function parseComicBookInfoComment(comment: string | null | undefined, fileNameHint = ''): ParsedComicMetadata | null {
  if (!comment) return null
  try {
    const parsed = JSON.parse(comment) as Record<string, unknown>
    const info = parsed['ComicBookInfo/1.0'] as Record<string, unknown> | undefined
    if (!info || typeof info !== 'object') return null
    const credits = Array.isArray(info.credits)
      ? (info.credits as Array<{ person?: string; role?: string }>)
          .map((c) => c.person?.trim())
          .filter((v): v is string => Boolean(v))
      : []
    const language =
      typeof info.language === 'string'
        ? info.language
        : typeof info.lang === 'string'
          ? info.lang
          : undefined
    const tags = Array.isArray(info.tags)
      ? info.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 6)
      : []
    const isManga = detectMangaHeuristic(fileNameHint, language)
    return {
      title: typeof info.title === 'string' ? info.title.trim() : undefined,
      series: typeof info.series === 'string' ? info.series.trim() : undefined,
      seriesIndex: info.issue != null ? String(info.issue) : undefined,
      author: credits.length > 0 ? Array.from(new Set(credits)).join(', ') : undefined,
      publisher: typeof info.publisher === 'string' ? info.publisher.trim() : undefined,
      language,
      tags,
      comicMeta: {
        isManga,
        readingDirection: isManga ? 'rtl' : 'ltr',
        frontCoverIndex: 0,
      },
    }
  } catch {
    return null
  }
}

export function detectMangaHeuristic(fileName: string, language?: string | null): boolean {
  const lang = (language ?? '').toLowerCase()
  if (lang === 'ja' || lang === 'jp' || lang === 'ja-jp') return true
  const lower = fileName.toLowerCase()
  return /\b(manga|tankobon|raw|jp|vol\.?\s*\d+|tap\s*\d+|tập\s*\d+|ch\.?\s*\d+)\b/i.test(lower)
}

/* ------------------------------------------------------------------ */
/* Pure-TS Zero-Copy TAR Archive Reader (.cbt)                        */
/* ------------------------------------------------------------------ */

interface TarEntry {
  name: string
  offset: number
  size: number
}

function readTarAscii(bytes: Uint8Array, start: number, len: number): string {
  let end = start + len
  for (let i = start; i < start + len; i += 1) {
    if (bytes[i] === 0) {
      end = i
      break
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start, end)).trim()
}

function readTarOctal(bytes: Uint8Array, start: number, len: number): number {
  // Handle GNU base-256 binary size encoding if high bit is set.
  if ((bytes[start] & 0x80) !== 0) {
    let val = 0
    for (let i = start + 1; i < start + len; i += 1) {
      val = val * 256 + bytes[i]
    }
    return val
  }
  const str = readTarAscii(bytes, start, len).replace(/\0/g, '').trim()
  if (!str) return 0
  const parsed = Number.parseInt(str, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

async function indexTarArchive(blob: Blob): Promise<TarEntry[]> {
  const entries: TarEntry[] = []
  let offset = 0
  let pendingLongName: string | null = null

  while (offset + 512 <= blob.size) {
    const header = new Uint8Array(await blob.slice(offset, offset + 512).arrayBuffer())
    let allZero = true
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const rawName = readTarAscii(header, 0, 100)
    const prefix = readTarAscii(header, 345, 155)
    const size = readTarOctal(header, 124, 12)
    const typeFlag = header[156]
    const dataOffset = offset + 512
    const nextOffset = dataOffset + Math.ceil(size / 512) * 512

    if (typeFlag === 0x4c /* 'L' GNU LongName */) {
      const longBuf = new Uint8Array(await blob.slice(dataOffset, dataOffset + size).arrayBuffer())
      pendingLongName = readTarAscii(longBuf, 0, longBuf.length)
    } else if (typeFlag === 0x78 /* 'x' PAX header */) {
      const paxText = await blob.slice(dataOffset, dataOffset + size).text()
      const match = paxText.match(/ path=([^\n]+)/)
      if (match?.[1]) pendingLongName = match[1].trim()
    } else if (typeFlag === 0 || typeFlag === 0x30 /* '0' regular file */) {
      const fullName =
        pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName)
      pendingLongName = null
      if (fullName && size > 0 && dataOffset + size <= blob.size) {
        entries.push({ name: fullName, offset: dataOffset, size })
      }
    } else {
      pendingLongName = null
    }

    if (nextOffset <= offset) break
    offset = nextOffset
  }

  return entries
}

/* ------------------------------------------------------------------ */
/* Lazy WASM Binary Loaders for RAR (.cbr) and 7-Zip (.cb7)           */
/* ------------------------------------------------------------------ */

let cachedUnrarWasm: ArrayBuffer | null = null
let cachedSevenZipWasm: ArrayBuffer | null = null

async function getUnrarWasmBinary(): Promise<ArrayBuffer> {
  if (cachedUnrarWasm) return cachedUnrarWasm
  const { default: wasmUrl } = await import('node-unrar-js/esm/js/unrar.wasm?url')
  const res = await fetch(wasmUrl)
  if (!res.ok) throw new Error('Không thể tải bộ giải mã RAR (unrar.wasm).')
  cachedUnrarWasm = await res.arrayBuffer()
  return cachedUnrarWasm
}

async function getSevenZipWasmBinary(): Promise<ArrayBuffer> {
  if (cachedSevenZipWasm) return cachedSevenZipWasm
  const { default: wasmUrl } = await import('7z-wasm/7zz.wasm?url')
  const res = await fetch(wasmUrl)
  if (!res.ok) throw new Error('Không thể tải bộ giải mã 7-Zip (7zz.wasm).')
  cachedSevenZipWasm = await res.arrayBuffer()
  return cachedSevenZipWasm
}

/* ------------------------------------------------------------------ */
/* Unified Comic Archive Handle                                       */
/* ------------------------------------------------------------------ */

export interface ComicPageEntry {
  index: number
  name: string
  mimeType: string
  size: number
}

export interface ComicArchiveDocument {
  container: ArchiveContainerKind
  pages: ComicPageEntry[]
  metadata: ParsedComicMetadata | null
  toc: TocItem[]
  loadPageBlob: (index: number) => Promise<Blob>
  getPageUrl: (index: number) => Promise<string>
  preloadAround: (index: number, radiusBefore?: number, radiusAfter?: number) => void
  destroy: () => void
}

/**
 * Builds an automatic Chapter TOC whenever comic pages are organized in subfolders
 * (e.g. `Vol 01/Ch 01/001.jpg`, `Vol 01/Ch 02/001.jpg`).
 */
export function buildComicToc(pageNames: string[]): TocItem[] {
  const chapters: Array<{ folder: string; startPage: number }> = []
  let lastFolder: string | null = null

  for (let i = 0; i < pageNames.length; i += 1) {
    const clean = pageNames[i].replace(/\\/g, '/').replace(/^\/+/, '')
    const lastSlash = clean.lastIndexOf('/')
    const folder = lastSlash > 0 ? clean.slice(0, lastSlash) : ''
    if (folder && folder !== lastFolder) {
      chapters.push({ folder, startPage: i + 1 })
      lastFolder = folder
    }
  }

  // Only expose folder TOC if there are at least 2 distinct chapter folders.
  if (chapters.length < 2) return []

  // Trim any common top-level wrapper folder (e.g. `SeriesName/Ch 01` -> `Ch 01`).
  const firstParts = chapters[0].folder.split('/')
  let sharedDepth = 0
  while (
    sharedDepth < firstParts.length - 1 &&
    chapters.every((c) => c.folder.split('/')[sharedDepth] === firstParts[sharedDepth])
  ) {
    sharedDepth += 1
  }

  return chapters.map((ch, idx) => {
    const label = ch.folder.split('/').slice(sharedDepth).join(' / ') || ch.folder
    return {
      id: `comic-ch-${idx}`,
      title: label,
      page: ch.startPage,
      depth: 0,
      children: [],
    }
  })
}

const URL_CACHE_LIMIT = 28

function createCachedComicDoc(params: {
  container: ArchiveContainerKind
  pages: ComicPageEntry[]
  metadata: ParsedComicMetadata | null
  loadRawBlob: (index: number) => Promise<Blob>
  onDestroy?: () => void
}): ComicArchiveDocument {
  const urlCache = new Map<number, string>()
  const inflight = new Map<number, Promise<string>>()

  const touchCache = (index: number, url: string) => {
    if (urlCache.has(index)) urlCache.delete(index)
    urlCache.set(index, url)
    while (urlCache.size > URL_CACHE_LIMIT) {
      const oldestKey = urlCache.keys().next().value
      if (oldestKey === undefined) break
      const oldUrl = urlCache.get(oldestKey)
      urlCache.delete(oldestKey)
      if (oldUrl) URL.revokeObjectURL(oldUrl)
    }
  }

  const getPageUrl = async (index: number): Promise<string> => {
    if (index < 0 || index >= params.pages.length) {
      throw new Error('Trang truyện không hợp lệ.')
    }
    const existing = urlCache.get(index)
    if (existing) {
      touchCache(index, existing)
      return existing
    }
    const pending = inflight.get(index)
    if (pending) return pending

    const task = (async () => {
      const blob = await params.loadRawBlob(index)
      const url = URL.createObjectURL(blob)
      touchCache(index, url)
      return url
    })().finally(() => {
      inflight.delete(index)
    })

    inflight.set(index, task)
    return task
  }

  const preloadAround = (center: number, radiusBefore = 2, radiusAfter = 4) => {
    const start = Math.max(0, center - radiusBefore)
    const end = Math.min(params.pages.length - 1, center + radiusAfter)
    for (let i = start; i <= end; i += 1) {
      if (urlCache.has(i) || inflight.has(i)) continue
      void getPageUrl(i)
        .then((url) => {
          const img = new Image()
          img.decoding = 'async'
          img.src = url
        })
        .catch(() => undefined)
    }
  }

  return {
    container: params.container,
    pages: params.pages,
    metadata: params.metadata,
    toc: buildComicToc(params.pages.map((p) => p.name)),
    loadPageBlob: params.loadRawBlob,
    getPageUrl,
    preloadAround,
    destroy: () => {
      for (const url of urlCache.values()) URL.revokeObjectURL(url)
      urlCache.clear()
      inflight.clear()
      params.onDestroy?.()
    },
  }
}

async function openZipComic(blob: Blob, fileName: string): Promise<ComicArchiveDocument> {
  const { configure, ZipReader, BlobReader, BlobWriter, TextWriter } = await import('@zip.js/zip.js')
  configure({ useWebWorkers: false })
  const reader = new ZipReader(new BlobReader(blob))
  const entries = await reader.getEntries()
  const entryMap = new Map(entries.map((e) => [e.filename, e]))

  const pageNames = entries
    .filter((e) => !e.directory && isComicImagePath(e.filename))
    .map((e) => e.filename)
    .sort(compareComicPaths)

  if (pageNames.length === 0) {
    await reader.close().catch(() => undefined)
    throw new Error('Không tìm thấy trang ảnh nào bên trong tệp truyện tranh.')
  }

  let xmlMeta: ParsedComicMetadata | null = null
  const xmlEntry = entries.find((e) => !e.directory && isComicInfoXmlPath(e.filename))
  if (xmlEntry && !xmlEntry.directory && 'getData' in xmlEntry && xmlEntry.getData) {
    const xmlText = await xmlEntry.getData(new TextWriter()).catch(() => '')
    if (xmlText) xmlMeta = parseComicInfoXml(xmlText, fileName)
  }

  let cbiMeta: ParsedComicMetadata | null = null
  const rawComment = (reader as unknown as { comment?: Uint8Array }).comment
  if (rawComment && rawComment.byteLength > 0) {
    const commentText = new TextDecoder('utf-8', { fatal: false }).decode(rawComment)
    cbiMeta = parseComicBookInfoComment(commentText, fileName)
  }

  const metadata = mergeComicMetadata(cbiMeta, xmlMeta, fileName)
  const pages: ComicPageEntry[] = pageNames.map((name, index) => ({
    index,
    name,
    mimeType: imageMimeFromName(name),
    size: entryMap.get(name)?.uncompressedSize ?? 0,
  }))

  return createCachedComicDoc({
    container: 'zip',
    pages,
    metadata,
    loadRawBlob: async (index) => {
      const page = pages[index]
      const entry = entryMap.get(page.name)
      if (!entry || entry.directory || !('getData' in entry) || !entry.getData) {
        throw new Error(`Không thể đọc trang ${index + 1}.`)
      }
      return entry.getData(new BlobWriter(page.mimeType))
    },
    onDestroy: () => {
      void reader.close().catch(() => undefined)
    },
  })
}

async function openTarComic(blob: Blob, fileName: string): Promise<ComicArchiveDocument> {
  const entries = await indexTarArchive(blob)
  const entryMap = new Map(entries.map((e) => [e.name, e]))

  const pageNames = entries
    .filter((e) => isComicImagePath(e.name))
    .map((e) => e.name)
    .sort(compareComicPaths)

  if (pageNames.length === 0) {
    throw new Error('Không tìm thấy trang ảnh nào bên trong tệp CBT (TAR).')
  }

  let xmlMeta: ParsedComicMetadata | null = null
  const xmlEntry = entries.find((e) => isComicInfoXmlPath(e.name))
  if (xmlEntry) {
    const xmlText = await blob.slice(xmlEntry.offset, xmlEntry.offset + xmlEntry.size).text().catch(() => '')
    if (xmlText) xmlMeta = parseComicInfoXml(xmlText, fileName)
  }

  const metadata = mergeComicMetadata(null, xmlMeta, fileName)
  const pages: ComicPageEntry[] = pageNames.map((name, index) => ({
    index,
    name,
    mimeType: imageMimeFromName(name),
    size: entryMap.get(name)?.size ?? 0,
  }))

  return createCachedComicDoc({
    container: 'tar',
    pages,
    metadata,
    loadRawBlob: async (index) => {
      const page = pages[index]
      const entry = entryMap.get(page.name)
      if (!entry) throw new Error(`Không thể đọc trang ${index + 1}.`)
      return blob.slice(entry.offset, entry.offset + entry.size, page.mimeType)
    },
  })
}

async function openRarComic(
  blob: Blob,
  fileName: string,
  password?: string,
): Promise<ComicArchiveDocument> {
  const [{ createExtractorFromData }, wasmBinary, data] = await Promise.all([
    import('node-unrar-js'),
    getUnrarWasmBinary(),
    blob.arrayBuffer(),
  ])

  const extractor = await createExtractorFromData({
    data,
    wasmBinary,
    password,
  })

  const extracted = extractor.extract()
  const blobsByName = new Map<string, Blob>()
  let xmlText = ''

  // Always iterate completely through `extracted.files` so WASM heap buffers are released cleanly.
  for (const item of extracted.files) {
    const header = item.fileHeader
    if (header.flags.directory || !item.extraction) continue
    const name = header.name
    if (isComicImagePath(name)) {
      const copy = new Uint8Array(item.extraction)
      blobsByName.set(name, new Blob([copy], { type: imageMimeFromName(name) }))
    } else if (isComicInfoXmlPath(name)) {
      xmlText = new TextDecoder('utf-8', { fatal: false }).decode(item.extraction)
    }
  }

  const pageNames = Array.from(blobsByName.keys()).sort(compareComicPaths)
  if (pageNames.length === 0) {
    throw new Error('Không tìm thấy trang ảnh nào bên trong tệp CBR (RAR).')
  }

  const xmlMeta = xmlText ? parseComicInfoXml(xmlText, fileName) : null
  const metadata = mergeComicMetadata(null, xmlMeta, fileName)
  const pages: ComicPageEntry[] = pageNames.map((name, index) => ({
    index,
    name,
    mimeType: imageMimeFromName(name),
    size: blobsByName.get(name)?.size ?? 0,
  }))

  return createCachedComicDoc({
    container: 'rar',
    pages,
    metadata,
    loadRawBlob: async (index) => {
      const page = pages[index]
      const found = blobsByName.get(page.name)
      if (!found) throw new Error(`Không thể đọc trang ${index + 1}.`)
      return found
    },
    onDestroy: () => {
      blobsByName.clear()
    },
  })
}

async function openSevenZipComic(
  blob: Blob,
  fileName: string,
  password?: string,
): Promise<ComicArchiveDocument> {
  const [{ default: SevenZip }, wasmBinary, buffer] = await Promise.all([
    import('7z-wasm'),
    getSevenZipWasmBinary(),
    blob.arrayBuffer(),
  ])

  const sevenZip = await SevenZip({
    wasmBinary,
    print: () => undefined,
    printErr: () => undefined,
  })

  const archivePath = '/archive.cb7'
  const outDir = '/out'
  sevenZip.FS.writeFile(archivePath, new Uint8Array(buffer))
  sevenZip.FS.mkdir(outDir)

  const args = ['x', archivePath, `-o${outDir}`, '-y']
  if (password) args.push(`-p${password}`)
  sevenZip.callMain(args)

  const blobsByName = new Map<string, Blob>()
  let xmlText = ''

  const walk = (dir: string, relPrefix: string) => {
    const names = sevenZip.FS.readdir(dir)
    for (const entry of names) {
      if (entry === '.' || entry === '..') continue
      const fullPath = `${dir}/${entry}`
      const relPath = relPrefix ? `${relPrefix}/${entry}` : entry
      const stat = sevenZip.FS.stat(fullPath)
      if (sevenZip.FS.isDir(stat.mode)) {
        walk(fullPath, relPath)
      } else if (sevenZip.FS.isFile(stat.mode)) {
        if (isComicImagePath(relPath)) {
          const bytes = new Uint8Array(sevenZip.FS.readFile(fullPath))
          blobsByName.set(relPath, new Blob([bytes], { type: imageMimeFromName(relPath) }))
        } else if (isComicInfoXmlPath(relPath)) {
          const bytes = sevenZip.FS.readFile(fullPath)
          xmlText = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
        }
      }
    }
  }
  walk(outDir, '')

  const pageNames = Array.from(blobsByName.keys()).sort(compareComicPaths)
  if (pageNames.length === 0) {
    throw new Error('Không tìm thấy trang ảnh nào bên trong tệp CB7 (7-Zip).')
  }

  const xmlMeta = xmlText ? parseComicInfoXml(xmlText, fileName) : null
  const metadata = mergeComicMetadata(null, xmlMeta, fileName)
  const pages: ComicPageEntry[] = pageNames.map((name, index) => ({
    index,
    name,
    mimeType: imageMimeFromName(name),
    size: blobsByName.get(name)?.size ?? 0,
  }))

  return createCachedComicDoc({
    container: '7z',
    pages,
    metadata,
    loadRawBlob: async (index) => {
      const page = pages[index]
      const found = blobsByName.get(page.name)
      if (!found) throw new Error(`Không thể đọc trang ${index + 1}.`)
      return found
    },
    onDestroy: () => {
      blobsByName.clear()
    },
  })
}

function mergeComicMetadata(
  cbi: ParsedComicMetadata | null,
  xml: ParsedComicMetadata | null,
  fileName: string,
): ParsedComicMetadata {
  const isManga =
    xml?.comicMeta.isManga ?? cbi?.comicMeta.isManga ?? detectMangaHeuristic(fileName)
  const readingDirection: 'rtl' | 'ltr' =
    xml?.comicMeta.readingDirection ??
    cbi?.comicMeta.readingDirection ??
    (isManga ? 'rtl' : 'ltr')

  return {
    title: xml?.title || cbi?.title,
    series: xml?.series || cbi?.series,
    seriesIndex: xml?.seriesIndex || cbi?.seriesIndex,
    volume: xml?.volume || cbi?.volume,
    count: xml?.count || cbi?.count,
    author: xml?.author || cbi?.author,
    publisher: xml?.publisher || cbi?.publisher,
    description: xml?.description || cbi?.description,
    language: xml?.language || cbi?.language,
    tags: Array.from(new Set([...(xml?.tags ?? []), ...(cbi?.tags ?? [])])).slice(0, 6),
    comicMeta: {
      isManga,
      readingDirection,
      blackAndWhite: xml?.comicMeta.blackAndWhite ?? false,
      doublePages: xml?.comicMeta.doublePages,
      frontCoverIndex: xml?.comicMeta.frontCoverIndex ?? 0,
    },
  }
}

export async function openComicArchive(
  blob: Blob,
  fileName: string,
  password?: string,
): Promise<ComicArchiveDocument> {
  const container = await sniffArchiveContainer(blob)
  if (container === 'zip') return openZipComic(blob, fileName)
  if (container === 'rar') return openRarComic(blob, fileName, password)
  if (container === 'tar') return openTarComic(blob, fileName)
  if (container === '7z') return openSevenZipComic(blob, fileName, password)

  const lower = fileName.toLowerCase()
  if (lower.endsWith('.cbr')) return openRarComic(blob, fileName, password)
  if (lower.endsWith('.cb7')) return openSevenZipComic(blob, fileName, password)
  if (lower.endsWith('.cbt')) return openTarComic(blob, fileName)
  return openZipComic(blob, fileName)
}

export interface ExtractedComicInfo {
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
  comicMeta: ComicBookMeta
}

export async function extractComicInfo(
  file: File,
  detectedFormat: BookFormat,
  password?: string,
): Promise<ExtractedComicInfo> {
  const doc = await openComicArchive(file, file.name, password)
  try {
    const meta = doc.metadata
    const coverIdx = Math.min(
      Math.max(0, meta?.comicMeta.frontCoverIndex ?? 0),
      Math.max(0, doc.pages.length - 1),
    )
    const coverBlob = await doc.loadPageBlob(coverIdx).catch(() => null)
    const title = cleanTitle(meta?.title ?? '') || titleFromBookFileName(file.name)
    const { cover, accent } = await renderImageBlobToCover(coverBlob, title)

    const formatFromContainer: BookFormat =
      doc.container === 'rar'
        ? 'cbr'
        : doc.container === '7z'
          ? 'cb7'
          : doc.container === 'tar'
            ? 'cbt'
            : doc.container === 'zip'
              ? 'cbz'
              : detectedFormat

    return {
      format: formatFromContainer,
      title,
      author: meta?.author || 'Không rõ tác giả',
      publisher: meta?.publisher ?? null,
      description: meta?.description ?? null,
      series: meta?.series ?? null,
      seriesIndex: meta?.seriesIndex ?? null,
      subject: meta?.tags[0] ?? (meta?.comicMeta.isManga ? 'Manga' : 'Truyện tranh'),
      language: meta?.language ?? null,
      pageCount: doc.pages.length,
      cover,
      accent,
      tags: meta?.tags.length
        ? meta.tags
        : [meta?.comicMeta.isManga ? 'Manga' : 'Truyện tranh'],
      comicMeta: meta?.comicMeta ?? {
        isManga: detectMangaHeuristic(file.name),
        readingDirection: detectMangaHeuristic(file.name) ? 'rtl' : 'ltr',
        frontCoverIndex: coverIdx,
      },
    }
  } finally {
    doc.destroy()
  }
}

/* ------------------------------------------------------------------ */
/* Smart Manga / Comic Double-Page Spread Pairing Engine              */
/* ------------------------------------------------------------------ */

export interface ComicSpreadSlot {
  /** Logical 0-based page indices in reading order (1 page for solo/wide/cover, 2 for spread). */
  pages: number[]
  /** True when the single page is a wide landscape double-page spread. */
  isWideSpread: boolean
}

/**
 * Computes cover-aware, landscape-aware page spreads (Komga / Mihon / OpenComic algorithm).
 * - Never pairs wide landscape double-page scans (`widePages`) with another page.
 * - Keeps the front cover (`coverIndex`, usually 0) solo when `offsetCover` is enabled.
 */
export function computeComicSpreads(
  pageCount: number,
  options: {
    offsetCover: boolean
    coverIndex?: number
    widePages?: ReadonlySet<number>
  },
): ComicSpreadSlot[] {
  const slots: ComicSpreadSlot[] = []
  const wide = options.widePages ?? new Set<number>()
  const coverIdx = options.coverIndex ?? 0
  let i = 0

  while (i < pageCount) {
    if ((options.offsetCover && i === coverIdx) || wide.has(i)) {
      slots.push({ pages: [i], isWideSpread: wide.has(i) })
      i += 1
      continue
    }
    const next = i + 1
    if (next < pageCount && !wide.has(next) && !(options.offsetCover && next === coverIdx)) {
      slots.push({ pages: [i, next], isWideSpread: false })
      i += 2
    } else {
      slots.push({ pages: [i], isWideSpread: false })
      i += 1
    }
  }

  return slots
}

export function findSpreadIndexForPage(slots: ComicSpreadSlot[], zeroBasedPage: number): number {
  const found = slots.findIndex((slot) => slot.pages.includes(zeroBasedPage))
  return found >= 0 ? found : 0
}

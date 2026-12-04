import { OPS, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import type { ContentBox, DocumentInsight, DocumentKind, TocItem } from '@/lib/types'
import { clamp } from '@/lib/utils'
import { layoutPageCached, type PageLayout } from '@/lib/textLayout'
import { getFurnitureProfile, inMargin, isDroppedFurniture } from '@/lib/reflow'

/**
 * Import-time & reader-time document intelligence.
 *
 * Answers three questions quickly from a small spread sample:
 *  1. Does this PDF carry real text (driving search, text mode & read-aloud)?
 *  2. Where does the actual content sit on interior pages (driving auto-trim
 *     margins for BOTH text books and scans)?
 *  3. If the PDF lacks a bookmark outline, what headings structure the book?
 */

const SAMPLE_LIMIT = 16
const TEXT_PAGE_MIN_CHARS = 220
const SCAN_PAGE_MAX_CHARS = 90

const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintSolidColorImageMask,
])

export function samplePages(numPages: number, limit = SAMPLE_LIMIT) {
  if (numPages <= 0) return [] as number[]
  if (numPages <= limit) return Array.from({ length: numPages }, (_, index) => index + 1)
  const step = (numPages - 1) / (limit - 1)
  const pages = new Set<number>()
  for (let index = 0; index < limit; index += 1) {
    pages.add(clamp(Math.round(1 + index * step), 1, numPages))
  }
  return [...pages].sort((a, b) => a - b)
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

interface PageStats {
  chars: number
  words: number
  images: number
}

async function inspectPage(page: PDFPageProxy): Promise<PageStats> {
  let chars = 0
  try {
    const content = await page.getTextContent()
    for (const item of content.items) {
      if (!('str' in item)) continue
      chars += item.str.replace(/\s+/g, '').length
    }
  } catch {
    // A missing text layer is itself a signal; treat it as zero characters.
  }

  let images = 0
  if (chars < TEXT_PAGE_MIN_CHARS && IMAGE_OPS.size > 0) {
    try {
      const operators = await page.getOperatorList()
      for (const operator of operators.fnArray) {
        if (IMAGE_OPS.has(operator)) images += 1
      }
    } catch {
      // Ignore — the text signal alone is enough to classify most documents.
    }
  }

  return { chars, words: Math.round(chars / 5), images }
}

type PageKind = 'text' | 'mixed' | 'scanned' | 'empty'

const OPS_AVAILABLE = IMAGE_OPS.size > 0

function classifyPage(stats: PageStats): PageKind {
  if (stats.chars >= TEXT_PAGE_MIN_CHARS) return 'text'
  if (stats.chars > SCAN_PAGE_MAX_CHARS) return 'mixed'
  if (stats.images > 0) return 'scanned'
  return OPS_AVAILABLE ? 'empty' : 'scanned'
}

/**
 * Fast content box for text pages derived directly from glyph geometry (zero
 * canvas rendering). Ignores margin artifacts/watermarks when measuring bounds.
 */
function textContentBox(layout: PageLayout): ContentBox | null {
  if (layout.pageWidth <= 0 || layout.pageHeight <= 0) return null
  const lines = layout.lines.filter((line) => !line.artifact && !inMargin(line, layout))
  const source = lines.length >= 2 ? lines : layout.lines.filter((line) => !line.artifact)
  if (source.length === 0) return null

  let minX = layout.pageWidth
  let maxX = 0
  let minYTop = layout.pageHeight
  let maxYBottom = 0

  for (const line of source) {
    const topFromTop = layout.pageHeight - line.top
    const bottomFromTop = layout.pageHeight - line.bottom
    if (line.x < minX) minX = line.x
    if (line.right > maxX) maxX = line.right
    if (topFromTop < minYTop) minYTop = topFromTop
    if (bottomFromTop > maxYBottom) maxYBottom = bottomFromTop
  }

  const padX = 0.024
  const padY = 0.022
  const x = clamp(minX / layout.pageWidth - padX, 0, 0.35)
  const y = clamp(minYTop / layout.pageHeight - padY, 0, 0.35)
  const right = clamp(maxX / layout.pageWidth + padX, 0.65, 1)
  const bottom = clamp(maxYBottom / layout.pageHeight + padY, 0.65, 1)
  if (right - x < 0.45 || bottom - y < 0.45) return null
  return { x, y, w: right - x, h: bottom - y }
}

/**
 * Normalised bounding box of the ink on a page, measured on a cheap thumbnail.
 * Used for scanned/mixed pages (or text pages that carry illustrations).
 */
async function inkBox(page: PDFPageProxy): Promise<ContentBox | null> {
  const base = page.getViewport({ scale: 1 })
  const scale = Math.min(1, 200 / base.width)
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(viewport.width))
  canvas.height = Math.max(1, Math.round(viewport.height))

  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null

  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)

    let sum = 0
    let count = 0
    for (let index = 0; index < data.length; index += 4) {
      sum += (data[index] + data[index + 1] + data[index + 2]) / 3
      count += 1
    }
    if (count === 0) return null

    const lightPage = sum / count > 130
    const threshold = lightPage ? 210 : 55
    const step = 2
    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1

    for (let y = 0; y < height; y += step) {
      const row = y * width * 4
      for (let x = 0; x < width; x += step) {
        const offset = row + x * 4
        const luma = (data[offset] + data[offset + 1] + data[offset + 2]) / 3
        const ink = lightPage ? luma < threshold : luma > threshold
        if (!ink) continue
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }

    if (maxX < 0 || maxY < 0 || maxX <= minX || maxY <= minY) return null

    const padding = 0.015
    const x = clamp(minX / width - padding, 0, 0.4)
    const y = clamp(minY / height - padding, 0, 0.4)
    const right = clamp((maxX + step) / width + padding, 0.6, 1)
    const bottom = clamp((maxY + step) / height + padding, 0.6, 1)
    if (right - x < 0.45 || bottom - y < 0.45) return null
    return { x, y, w: right - x, h: bottom - y }
  } catch {
    return null
  } finally {
    canvas.width = 1
    canvas.height = 1
  }
}

function mergeBoxes(boxes: ContentBox[]): ContentBox | null {
  if (boxes.length === 0) return null
  // Ignore isolated full-bleed art/plate pages when most interior pages share margins.
  const nonFullBleed = boxes.filter((box) => box.w < 0.96 || box.h < 0.96)
  const usable = nonFullBleed.length >= Math.max(1, Math.ceil(boxes.length * 0.5)) ? nonFullBleed : boxes

  let x = 1
  let y = 1
  let right = 0
  let bottom = 0
  for (const box of usable) {
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    right = Math.max(right, box.x + box.w)
    bottom = Math.max(bottom, box.y + box.h)
  }
  const merged = { x, y, w: right - x, h: bottom - y }
  const saved =
    (merged.x + (1 - (merged.x + merged.w)) + merged.y + (1 - (merged.y + merged.h))) / 4
  if (saved < 0.03) return null
  return merged
}

/** Pick interior pages for margin analysis so full-bleed covers don't poison the crop. */
function interiorTrimCandidates(pages: number[], numPages: number) {
  const interior = numPages > 4 ? pages.filter((p) => p > 1 && p < numPages) : pages
  const pool = interior.length > 0 ? interior : pages
  if (pool.length <= 5) return pool
  const step = (pool.length - 1) / 4
  const chosen: number[] = []
  for (let i = 0; i < 5; i += 1) {
    const candidate = pool[Math.round(i * step)]
    if (candidate !== undefined && !chosen.includes(candidate)) chosen.push(candidate)
  }
  return chosen
}

export async function analyzeDocument(doc: PDFDocumentProxy): Promise<DocumentInsight> {
  const pages = samplePages(doc.numPages)
  const stats = await mapLimit(pages, 4, async (pageNumber) => {
    try {
      const page = await doc.getPage(pageNumber)
      try {
        return { pageNumber, ...(await inspectPage(page)) }
      } finally {
        page.cleanup()
      }
    } catch {
      return { pageNumber, chars: 0, words: 0, images: 0 }
    }
  })

  const counts: Record<PageKind, number> = { text: 0, mixed: 0, scanned: 0, empty: 0 }
  const scannedPages: number[] = []
  let totalChars = 0
  let totalWords = 0

  for (const entry of stats) {
    const kind = classifyPage(entry)
    counts[kind] += 1
    totalChars += entry.chars
    totalWords += entry.words
    if (kind === 'scanned' && scannedPages.length < 8) scannedPages.push(entry.pageNumber)
  }

  const sampled = Math.max(1, stats.length)
  const readable = counts.text + counts.mixed
  const scannedShare = counts.scanned / sampled
  const readableShare = readable / sampled

  let kind: DocumentKind
  if (stats.length === 0 || (counts.empty === sampled && readable === 0)) {
    kind = 'empty'
  } else if (scannedShare >= 0.55) {
    kind = 'scanned'
  } else if (readableShare >= 0.9 && counts.mixed <= counts.text * 0.25) {
    kind = 'text'
  } else {
    kind = 'mixed'
  }

  const charsPerPage = Math.round(totalChars / sampled)
  const wordsPerPage = totalWords / sampled
  const wordCount = Math.round(wordsPerPage * doc.numPages)
  const secondsPerPage = clamp(Math.round((wordsPerPage || 90) / 3.4), 6, 240)

  let trim: ContentBox | null = null
  if (kind !== 'empty') {
    const candidates = interiorTrimCandidates(pages, doc.numPages)
    const boxes = await mapLimit(candidates, 2, async (pageNumber) => {
      try {
        const page = await doc.getPage(pageNumber)
        try {
          if (kind === 'text' || kind === 'mixed') {
            const layout = await layoutPageCached(doc, page, pageNumber)
            const box = textContentBox(layout)
            if (box) return box
            if (kind === 'text') return null
          }
          return await inkBox(page)
        } finally {
          page.cleanup()
        }
      } catch {
        return null
      }
    })
    trim = mergeBoxes(boxes.filter((box): box is ContentBox => box !== null))
  }

  return {
    kind,
    textCoverage: readableShare,
    confidence: clamp(
      0.45 + (sampled / SAMPLE_LIMIT) * 0.45 + Math.abs(readableShare - scannedShare) * 0.1,
      0,
      1,
    ),
    charsPerPage,
    wordCount,
    scannedPages,
    secondsPerPage,
    trim,
    analyzedAt: Date.now(),
  }
}

const SINGLE_CHAPTER_TOKEN = /^(?:\d{1,3}|[IVXLCDM]{1,5})$/

/**
 * Rebuilds a table of contents from typography when the PDF ships without one.
 * Merges consecutive same-size heading lines (e.g. "phần một:" + "em"), drops
 * running headers/watermarks, and keeps genuine single-digit chapter numbers.
 */
export async function inferOutline(doc: PDFDocumentProxy, pageLimit = 240): Promise<TocItem[]> {
  const total = Math.min(doc.numPages, pageLimit)
  if (total === 0) return []
  const furniture = await getFurnitureProfile(doc).catch(() => undefined)
  const pages = Array.from({ length: total }, (_, index) => index + 1)

  const harvest = await mapLimit(pages, 4, async (pageNumber) => {
    try {
      const page = await doc.getPage(pageNumber)
      try {
        const layout = await layoutPageCached(doc, page, pageNumber)
        if (layout.lines.length === 0) return []
        const bodySize = layout.bodySize
        const candidates = layout.lines
          .filter((line) => {
            if (isDroppedFurniture(line, layout, furniture)) return false
            if (line.role === 'table' || line.role === 'figure') return false
            const trimmed = line.text.trim()
            if (!trimmed || trimmed.length > 110 || line.words > 18) return false
            // Allow single-character numeric/roman chapter titles ("1".."9", "I")
            // outside the page margin, while filtering single decorative letters.
            if (trimmed.length < 2 && !SINGLE_CHAPTER_TOKEN.test(trimmed)) return false
            if (!/[A-Za-zÀ-ỹ0-9]/.test(trimmed)) return false
            if (inMargin(line, layout) && line.size < bodySize * 1.25) return false
            // Drop caps are handled as part of the paragraph, not headings.
            if (line.size > bodySize * 1.5 && trimmed.length <= 2 && !/^\d+$/.test(trimmed)) {
              const hasWrappedBody = layout.lines.some(
                (other) =>
                  other !== line &&
                  other.y < line.top &&
                  other.y > line.bottom - bodySize * 2 &&
                  other.x >= line.right - 2,
              )
              if (hasWrappedBody) return false
            }
            return line.size >= bodySize * 1.2
          })
          .sort((a, b) => b.y - a.y)

        // Merge consecutive lines that belong to the same multi-line heading.
        const merged: { page: number; text: string; size: number; y: number }[] = []
        for (const line of candidates) {
          const prev = merged[merged.length - 1]
          const sameSize = prev && Math.abs(prev.size - line.size) <= Math.max(0.8, line.size * 0.08)
          const closeVertically = prev && prev.y - line.y <= line.size * 2.1
          if (prev && sameSize && closeVertically && prev.text.length + line.text.length < 130) {
            prev.text = `${prev.text} ${line.text.trim()}`.replace(/\s+/g, ' ')
            prev.y = line.y
          } else {
            merged.push({
              page: pageNumber,
              text: line.text.trim(),
              size: line.size,
              y: line.y,
            })
          }
        }
        return merged
      } finally {
        page.cleanup()
      }
    } catch {
      return []
    }
  })

  const headings = harvest.flat()
  if (headings.length < 2) return []

  const sizes = Array.from(new Set(headings.map((item) => Math.round(item.size * 2) / 2))).sort(
    (a, b) => b - a,
  )
  const top = sizes.slice(0, 3)
  if (top.length === 0) return []

  const seen = new Set<string>()
  const flat: TocItem[] = []
  for (const heading of headings) {
    const key = `${heading.page}:${heading.text}`
    if (seen.has(key)) continue
    seen.add(key)
    const rounded = Math.round(heading.size * 2) / 2
    const level = Math.max(
      0,
      top.findIndex((size) => rounded >= size * 0.97),
    )
    const title = /^\d{1,3}$/.test(heading.text) ? `Chương ${heading.text}` : heading.text
    flat.push({
      id: `auto-${flat.length}`,
      title,
      page: heading.page,
      depth: level < 0 ? top.length : level,
      children: [],
      inferred: true,
    })
    if (flat.length >= 260) break
  }

  // Nest by depth so the panel renders a tree instead of a flat list.
  const roots: TocItem[] = []
  const stack: TocItem[] = []
  for (const item of flat) {
    while (stack.length > 0 && stack[stack.length - 1].depth >= item.depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent) {
      if (parent.children.length < 60) parent.children.push(item)
    } else if (roots.length < 120) {
      roots.push(item)
    }
    stack.push(item)
  }

  return roots
}

export function describeInsight(insight: DocumentInsight | null | undefined) {
  if (!insight) return 'Đang phân tích tài liệu…'
  switch (insight.kind) {
    case 'text':
      return 'PDF có lớp văn bản — tìm kiếm, chế độ đọc và đọc to hoạt động đầy đủ.'
    case 'scanned':
      return 'PDF dạng ảnh quét — hiển thị nét gốc, chưa có văn bản để tìm kiếm.'
    case 'mixed':
      return 'PDF hỗn hợp — một số trang có văn bản, một số trang là ảnh quét.'
    default:
      return 'Tài liệu gần như không có nội dung văn bản.'
  }
}

import { OPS, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import {
  countWords,
  layoutPageCached,
  orderChunks,
  typicalBaselineGap,
  type PageLayout,
  type TextLine,
} from '@/lib/textLayout'

/**
 * Turns a page's geometry into clean, reflowable blocks.
 *
 * Order of trust: semantic roles from the PDF structure tree, then typography,
 * then raw geometry. Anything the document itself declares as an artifact, or
 * that repeats in the page margins, is dropped before any of this runs.
 */

export type ReflowBlockType =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'quote'
  | 'verse'
  | 'caption'
  | 'table'
  | 'figure'

export interface ReflowBlock {
  type: ReflowBlockType
  text: string
  /** 1..3 for headings. */
  level?: number
}

export interface ReflowPage {
  page: number
  blocks: ReflowBlock[]
  words: number
  /** True when an otherwise textless page actually contains a raster image. */
  hasImage?: boolean
}

export interface FurnitureProfile {
  /** Normalised running heads / footers seen on most sampled pages. */
  keys: Set<string>
  /** True when most pages print something in the top margin. */
  headerBand: boolean
}

const EMPTY_PROFILE: FurnitureProfile = { keys: new Set(), headerBand: false }

// Keep en-dash/em-dash dialogue ("– Em ơi...") intact instead of turning dialogue into bullets.
const LIST_MARKER = /^\s*(?:[•·▪◦‣∙●○*]|\(?\d{1,3}[.)]|\(?[a-zA-Zà-ỹ][.)])\s+/
const DIALOGUE_START = /^\s*[-–—―“"«]/
const CHAPTER_PATTERN = /^(chương|chapter|phần|part|mục|section|bài|hồi|quyển)\b/i
const PAGE_NUMBER_PATTERN = /^[-–—\s|(]*\d{1,4}[-–—\s|)]*$/
const SENTENCE_END = /[.!?…:;"”’»)\]]$/
const CONTINUATION_START = /^[\p{Ll}0-9,;:]/u
/** Site stamps, share banners and contact lines that sit in the margins. */
const WATERMARK =
  /(?:https?:\/\/|www\.[\w-]|[\w.+-]+@[\w-]+\.\w{2,}|\b[\w-]+\.(?:com|net|org|vn|info)\b)/i

const RASTER_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintInlineImageXObjectGroup,
])

export function hasListMarker(text: string) {
  return LIST_MARKER.test(text)
}

function stripMarker(text: string) {
  return text.replace(LIST_MARKER, '').trim()
}

/** Normalised form of a line, used to spot running heads across pages. */
export function furnitureKey(text: string) {
  const clean = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length < 2 || clean.length > 90) return null
  if (/^[#\s\-–—_|·.]+$/.test(clean)) return null
  return clean
}

export function inMargin(line: TextLine, layout: PageLayout) {
  const fromTop = layout.pageHeight - line.top
  const fromBottom = line.bottom
  return fromTop < layout.pageHeight * 0.11 || fromBottom < layout.pageHeight * 0.11
}

/** The strip where running heads live, above the first line of body text. */
function inHeaderBand(line: TextLine, layout: PageLayout) {
  return layout.pageHeight - line.top < layout.pageHeight * 0.09
}

/** Piracy banners and site stamps are never part of the book. */
export function isWatermark(line: TextLine, layout: PageLayout) {
  return inMargin(line, layout) && WATERMARK.test(line.text)
}

export function isFurniture(line: TextLine, layout: PageLayout, profile?: FurnitureProfile) {
  if (!profile || profile.keys.size === 0) return false
  if (!inMargin(line, layout)) return false
  const key = furnitureKey(line.text)
  return key !== null && profile.keys.has(key)
}

/**
 * Running heads that change per chapter never repeat often enough to be learned
 * from samples, but they share a signature: small, upper-case, in the margin.
 */
function looksLikeRunningHead(line: TextLine, layout: PageLayout) {
  if (!inMargin(line, layout)) return false
  if (line.size > layout.bodySize * 0.98) return false
  if (line.text.length > 80 || line.words > 12) return false
  const letters = line.text.replace(/[^\p{L}]/gu, '')
  if (letters.length < 4) return false
  return letters === letters.toLocaleUpperCase('vi')
}

export function isDroppedFurniture(
  line: TextLine,
  layout: PageLayout,
  furniture?: FurnitureProfile,
) {
  const bodySize = layout.bodySize || 10
  return (
    line.artifact ||
    (inMargin(line, layout) && PAGE_NUMBER_PATTERN.test(line.text)) ||
    isFurniture(line, layout, furniture) ||
    isWatermark(line, layout) ||
    looksLikeRunningHead(line, layout) ||
    Boolean(furniture?.headerBand && inHeaderBand(line, layout) && line.size <= bodySize * 1.02)
  )
}

/**
 * Samples pages spread across the book to learn repeating headers/footers.
 * Cached per document so every page read afterwards benefits from it.
 */
const profileCache = new WeakMap<PDFDocumentProxy, Promise<FurnitureProfile>>()

export function getFurnitureProfile(doc: PDFDocumentProxy): Promise<FurnitureProfile> {
  const cached = profileCache.get(doc)
  if (cached) return cached

  const promise = (async () => {
    const total = doc.numPages
    if (total < 3) return EMPTY_PROFILE

    const wanted = Math.min(10, total)
    const step = (total - 1) / Math.max(1, wanted - 1)
    const pages: number[] = []
    for (let index = 0; index < wanted; index += 1) {
      const page = Math.round(1 + index * step)
      if (!pages.includes(page)) pages.push(page)
    }

    const counts = new Map<string, number>()
    let sampled = 0
    let headerPages = 0

    const inspect = async (pageNumber: number) => {
      try {
        const page = await doc.getPage(pageNumber)
        const layout = await layoutPageCached(doc, page, pageNumber)
        sampled += 1
        const seen = new Set<string>()
        let hasHeader = false
        for (const line of layout.lines) {
          if (line.artifact) continue
          if (!inMargin(line, layout)) continue
          if (inHeaderBand(line, layout) && line.words <= 14 && line.text.length <= 90) {
            hasHeader = true
          }
          if (PAGE_NUMBER_PATTERN.test(line.text)) continue
          const key = furnitureKey(line.text)
          if (key) seen.add(key)
        }
        if (hasHeader) headerPages += 1
        seen.forEach((key) => counts.set(key, (counts.get(key) ?? 0) + 1))
      } catch {
        // A page that cannot be read simply does not vote.
      }
    }

    let cursor = 0
    const runners = Array.from({ length: Math.min(3, pages.length) }, async () => {
      while (cursor < pages.length) {
        const index = cursor
        cursor += 1
        await inspect(pages[index])
      }
    })
    await Promise.all(runners)

    const threshold = Math.max(2, Math.ceil(sampled * 0.4))
    const keys = new Set<string>()
    for (const [key, count] of counts) {
      if (count >= threshold) keys.add(key)
    }
    const headerBand = sampled > 0 && headerPages / sampled >= 0.7
    return { keys, headerBand }
  })().catch(() => EMPTY_PROFILE)

  profileCache.set(doc, promise)
  return promise
}

function isFilled(line: TextLine, baseLeft: number, width: number) {
  return width > 0 && (line.right - baseLeft) / width > 0.8
}

function mostCommonLeft(lines: TextLine[]) {
  const histogram = new Map<number, number>()
  for (const line of lines) {
    const bucket = Math.round(line.x)
    histogram.set(bucket, (histogram.get(bucket) ?? 0) + line.text.length)
  }
  let best = lines[0]?.x ?? 0
  let weight = -1
  for (const [value, count] of histogram) {
    if (count > weight) {
      weight = count
      best = value
    }
  }
  return best
}

function joinText(previous: string, next: string) {
  const trimmed = next.trim()
  if (!trimmed) return previous
  // Always remove soft hyphens; join hard hyphenated line-wraps for alphabetic tokens.
  if (previous.endsWith('\u00ad')) {
    return previous.slice(0, -1) + trimmed
  }
  if (/[-\u2010]$/.test(previous) && !/\s[-\u2010]$/.test(previous) && /^[a-zà-ỹ]/i.test(trimmed)) {
    return previous.slice(0, -1) + trimmed
  }
  if (/\s$/.test(previous)) return previous + trimmed
  return `${previous} ${trimmed}`
}

function isHeadingBySize(line: TextLine, bodySize: number) {
  if (line.text.length > 120 || line.words > 18) return false
  if (
    CHAPTER_PATTERN.test(line.text) &&
    line.size >= bodySize * 0.98 &&
    line.text.length <= 70 &&
    line.words <= 12
  ) {
    return true
  }
  if (line.size < bodySize * 1.16) return false
  return true
}

type LineKind = ReflowBlockType

function classifyLine(line: TextLine, bodySize: number): LineKind {
  if (line.role === 'heading') return 'heading'
  if (line.role === 'table') return 'table'
  if (line.role === 'figure') return 'figure'
  if (line.role === 'caption') return 'caption'
  if (line.role === 'quote') return 'quote'
  if (line.role === 'list') return 'list'

  if (hasListMarker(line.text)) return 'list'
  if (line.cells >= 3) return 'table'
  if (isHeadingBySize(line, bodySize)) return 'heading'
  return 'paragraph'
}

function headingLevel(line: TextLine, headingSizes: number[]) {
  if (line.role === 'heading' && line.level > 0) return Math.min(3, line.level)
  let level = 1
  for (const size of headingSizes) {
    if (size > line.size * 1.04) level += 1
  }
  return Math.min(3, level)
}

/**
 * Detects poetry / verse stanzas: 3+ short body-sized lines that sit well
 * inside the page measure (so they are intentionally broken, not wrapped prose)
 * without being dialogue lines or lists.
 */
function looksLikeVerseChunk(
  chunk: TextLine[],
  bodySize: number,
  pageMeasure: number,
): boolean {
  if (chunk.length < 3 || chunk.length > 24) return false
  if (pageMeasure <= 0) return false
  let nonSentenceEnded = 0
  let dialogueCount = 0

  for (const line of chunk) {
    if (classifyLine(line, bodySize) !== 'paragraph') return false
    const lineWidth = line.right - line.x
    if (lineWidth > pageMeasure * 0.56) return false
    if (line.words > 11) return false
    if (DIALOGUE_START.test(line.text)) dialogueCount += 1
    if (!/[.!?…]$/.test(line.text)) nonSentenceEnded += 1
  }

  if (dialogueCount >= Math.ceil(chunk.length * 0.5)) return false
  return nonSentenceEnded >= Math.ceil(chunk.length * 0.5)
}

function shouldBreak(
  previous: TextLine,
  line: TextLine,
  baseLeft: number,
  width: number,
  leading: number,
) {
  const gap = previous.y - line.y
  const sizeShift = Math.abs(line.size - previous.size)
  const filled = isFilled(previous, baseLeft, width)
  const indented = line.x - baseLeft > line.size * 0.9
  const continuesClause =
    !SENTENCE_END.test(previous.text) && CONTINUATION_START.test(line.text)

  if (sizeShift > Math.max(0.7, line.size * 0.14)) return true
  if (DIALOGUE_START.test(line.text)) return true

  // Vietnamese stacked diacritics (ờ, ệ, ứ) sometimes bump wrapped line-height
  // by ~1.5x normal leading. Keep the sentence joined when grammar clearly continues.
  const hardGap = continuesClause
    ? Math.max(line.size * 2.4, leading * 1.85)
    : Math.max(line.size * 1.85, leading * 1.55)
  if (gap > hardGap) return true

  if (indented && filled && !previous.dropCap) return true
  if (!filled && !continuesClause && (SENTENCE_END.test(previous.text) || previous.text.length < 52)) {
    return true
  }
  return false
}

function blocksForChunk(
  chunk: TextLine[],
  layout: PageLayout,
  pageHeadingSizes: number[],
  pageMeasure: number,
  pageLeading: number,
): ReflowBlock[] {
  const bodySize = layout.bodySize || 10

  if (looksLikeVerseChunk(chunk, bodySize, pageMeasure)) {
    const text = chunk
      .map((line) => line.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
    return text ? [{ type: 'verse', text }] : []
  }

  const baseLeft = mostCommonLeft(chunk)
  const rightEdge = Math.max(...chunk.map((line) => line.right))
  const localWidth = Math.max(1, rightEdge - baseLeft)
  // Avoid letting a short 2-line chunk pretend every short line is "filled".
  const width = Math.max(localWidth, pageMeasure * 0.78)
  const leading =
    chunk.length >= 6 ? typicalBaselineGap(chunk) || pageLeading : pageLeading || typicalBaselineGap(chunk)

  const blocks: ReflowBlock[] = []
  let current: { type: ReflowBlockType; text: string } | null = null
  let previous: TextLine | null = null

  const flush = () => {
    if (!current) return
    const text = current.text.replace(/\s+/g, ' ').trim()
    if (text) blocks.push({ type: current.type, text })
    current = null
  }

  for (let index = 0; index < chunk.length; index += 1) {
    const line = chunk[index]
    const kind = classifyLine(line, bodySize)

    if (kind === 'table') {
      flush()
      const rows = [line.text]
      while (index + 1 < chunk.length && classifyLine(chunk[index + 1], bodySize) === 'table') {
        index += 1
        rows.push(chunk[index].text)
      }
      blocks.push({ type: 'table', text: rows.join('\n') })
      previous = chunk[index]
      continue
    }

    if (kind === 'heading') {
      flush()
      const level = headingLevel(line, pageHeadingSizes)
      const previousBlock = blocks[blocks.length - 1]
      const continues =
        previous !== null &&
        previous.y - line.y < Math.max(line.size * 2.1, leading * 1.6) &&
        previousBlock?.type === 'heading' &&
        previousBlock.level === level &&
        previousBlock.text.length + line.text.length < 170
      if (continues && previousBlock) {
        previousBlock.text = joinText(previousBlock.text, line.text)
      } else {
        blocks.push({
          type: 'heading',
          text: line.text.replace(/\s+/g, ' ').trim(),
          level,
        })
      }
      previous = line
      continue
    }

    if (kind === 'list') {
      const marker = hasListMarker(line.text)
      if (
        current?.type === 'list' &&
        !marker &&
        previous !== null &&
        isFilled(previous, baseLeft, width)
      ) {
        current.text = joinText(current.text, line.text)
      } else {
        flush()
        current = { type: 'list', text: marker ? stripMarker(line.text) : line.text }
      }
      previous = line
      continue
    }

    const startsNew =
      !current ||
      !previous ||
      current.type !== kind ||
      shouldBreak(previous, line, baseLeft, width, leading)

    if (startsNew || !current) {
      flush()
      current = { type: kind, text: line.text }
    } else {
      current.text = joinText(current.text, line.text)
    }
    previous = line
  }

  flush()
  return blocks
}

/** A decorative initial: far larger than the body, one or two letters wide. */
function isDropCap(line: TextLine, bodySize: number) {
  return line.size > bodySize * 1.5 && line.text.trim().length <= 3 && line.words <= 2
}

/**
 * Folds drop caps back onto the line that wraps around them without mutating
 * cached PageLayout lines.
 */
function mergeDropCaps(lines: TextLine[], bodySize: number): TextLine[] {
  const caps = lines.filter((line) => isDropCap(line, bodySize))
  if (caps.length === 0) return lines

  const cloned = lines.map((line) => ({ ...line }))
  const capClones = cloned.filter((line) => isDropCap(line, bodySize))
  const folded = new Set<TextLine>()
  const ordered = [...cloned].sort((a, b) => b.y - a.y)

  for (const cap of capClones) {
    const wrapped = ordered.filter(
      (line) =>
        line !== cap &&
        !isDropCap(line, bodySize) &&
        line.y < cap.top &&
        line.y > cap.bottom - bodySize * 2 &&
        line.x >= cap.right - 1,
    )
    const target = wrapped[0]
    if (!target) continue
    target.text = cap.text + target.text
    target.words += cap.words

    for (let index = ordered.indexOf(target); index < ordered.length; index += 1) {
      const line = ordered[index]
      if (isDropCap(line, bodySize)) continue
      if (line.x < cap.right - 1 || line.y < cap.bottom - bodySize * 3) break
      line.dropCap = true
    }
    folded.add(cap)
  }

  return folded.size > 0 ? cloned.filter((line) => !folded.has(line)) : cloned
}

export function buildBlocks(layout: PageLayout, furniture?: FurnitureProfile): ReflowBlock[] {
  if (layout.lines.length === 0) return []
  const bodySize = layout.bodySize || 10

  const kept = layout.lines.filter((line) => !isDroppedFurniture(line, layout, furniture))
  const lines = mergeDropCaps(kept, bodySize)
  if (lines.length === 0) return []

  const pageLeading = typicalBaselineGap(lines)
  const measuredSpan = Math.max(
    0,
    ...lines.map((line) => line.right - line.x),
  )
  // Fall back to ~72% of page width on sparse/poetry pages so short verses don't look "full width".
  const pageMeasure = Math.max(measuredSpan, layout.pageWidth * 0.72)

  const chunks = orderChunks(lines, layout)
  const pageHeadingSizes = Array.from(
    new Set(
      lines
        .filter((line) => isHeadingBySize(line, bodySize))
        .map((line) => Math.round(line.size * 2) / 2),
    ),
  ).sort((a, b) => b - a)

  const blocks: ReflowBlock[] = []
  const figures: ReflowBlock[] = []

  for (const chunk of chunks) {
    for (const block of blocksForChunk(chunk, layout, pageHeadingSizes, pageMeasure, pageLeading)) {
      if (block.type === 'figure') {
        figures.push(block)
        continue
      }
      if (blocks.length >= 420) break
      blocks.push(block)
    }
    if (blocks.length >= 420) break
  }

  if (blocks.length === 0 && figures.length > 0) return figures.slice(0, 80)
  return blocks.slice(0, 420)
}

async function pageHasRasterImage(page: PDFPageProxy): Promise<boolean> {
  try {
    const ops = await page.getOperatorList({ intent: 'display' })
    for (const fn of ops.fnArray) {
      if (RASTER_OPS.has(fn)) return true
    }
  } catch {
    return true
  }
  return false
}

export async function extractReflowPage(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
  furniture: FurnitureProfile = EMPTY_PROFILE,
): Promise<ReflowPage> {
  try {
    const layout = await layoutPageCached(doc, page, pageNumber)
    const blocks = buildBlocks(layout, furniture)
    const words = blocks.reduce((total, block) => total + countWords(block.text), 0)
    const hasImage = blocks.length === 0 ? await pageHasRasterImage(page) : false
    return { page: pageNumber, blocks, words, hasImage }
  } catch {
    return { page: pageNumber, blocks: [], words: 0, hasImage: false }
  }
}

/**
 * Clean reading-order text for a page (watermarks/furniture stripped, drop caps
 * folded, split-font Vietnamese words rejoined). Powers both Search and TTS.
 */
export async function extractCleanPageText(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
  furniture?: FurnitureProfile,
): Promise<string> {
  const layout = await layoutPageCached(doc, page, pageNumber)
  const blocks = buildBlocks(layout, furniture)
  if (blocks.length > 0) {
    return blocks
      .map((block) => block.text)
      .filter(Boolean)
      .join('\n\n')
  }
  // Fallback when all lines were filtered (e.g., short title/cover lines).
  return layout.lines
    .filter((line) => !line.artifact && !isWatermark(line, layout))
    .map((line) => line.text)
    .join('\n')
    .trim()
}

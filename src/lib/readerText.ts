import type { ContentBox } from '@/lib/types'
import { clamp } from '@/lib/utils'
import { findVietnameseMatches } from '@/lib/vietnameseSearch'

const MAX_RANGES = 400

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'TR',
])

interface TextSegment {
  node: Text
  start: number
  end: number
}

/**
 * Collects all text nodes inside `container` into a single string while
 * inserting a virtual space at `<br>` / block boundaries so multi-line phrases
 * inside PDF.js TextLayer or ReflowView match seamlessly without shifting DOM offsets.
 */
function collectTextSegments(container: HTMLElement) {
  const segments: TextSegment[] = []
  let full = ''
  let pendingSpace = false

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? ''
      if (text.length === 0) return
      if (pendingSpace && full.length > 0 && !/\s$/.test(full) && !/^\s/.test(text)) {
        full += ' '
      }
      pendingSpace = false
      const start = full.length
      full += text
      segments.push({ node: node as Text, start, end: full.length })
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as Element
    // Skip page markers and non-content UI inside reflow sections.
    if (el.classList.contains('reflow-page-mark') || el.classList.contains('endOfContent')) return
    if (el.tagName === 'BR') {
      pendingSpace = true
      return
    }
    const isBlock = BLOCK_TAGS.has(el.tagName)
    if (isBlock && full.length > 0) pendingSpace = true
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child)
    }
    if (isBlock && full.length > 0) pendingSpace = true
  }

  walk(container)
  return { segments, full }
}

function locateStart(segments: TextSegment[], index: number) {
  // Binary search for the segment containing `index` (or first segment starting after it).
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const seg = segments[mid]
    if (index < seg.start) high = mid - 1
    else if (index >= seg.end) low = mid + 1
    else return { node: seg.node, offset: clamp(index - seg.start, 0, seg.node.length) }
  }
  const fallback = segments[Math.min(low, segments.length - 1)]
  return fallback ? { node: fallback.node, offset: 0 } : null
}

function locateEnd(segments: TextSegment[], index: number) {
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const seg = segments[mid]
    if (index <= seg.start) high = mid - 1
    else if (index > seg.end) low = mid + 1
    else return { node: seg.node, offset: clamp(index - seg.start, 0, seg.node.length) }
  }
  const fallback = segments[Math.max(0, high)]
  return fallback ? { node: fallback.node, offset: fallback.node.length } : null
}

export function buildTextRanges(container: HTMLElement, query: string, limit = MAX_RANGES) {
  if (!query.trim()) return [] as Range[]
  const { segments, full } = collectTextSegments(container)
  if (segments.length === 0) return [] as Range[]

  const matches = findVietnameseMatches(full, query, limit)
  if (matches.length === 0) return [] as Range[]

  const ranges: Range[] = []
  for (const match of matches) {
    const startPosition = locateStart(segments, match.start)
    const endPosition = locateEnd(segments, match.start + match.length)
    if (!startPosition || !endPosition) continue
    try {
      const range = document.createRange()
      range.setStart(startPosition.node, startPosition.offset)
      range.setEnd(endPosition.node, endPosition.offset)
      ranges.push(range)
    } catch {
      // Skip any range crossing an unexpected DOM boundary.
    }
  }
  return ranges
}

function chunkLongSentence(sentence: string) {
  const chunks: string[] = []
  let rest = sentence.trim()
  while (rest.length > 260) {
    let cut = rest.lastIndexOf(', ', 240)
    if (cut < 100) cut = rest.lastIndexOf('; ', 240)
    if (cut < 100) cut = rest.lastIndexOf(' ', 240)
    if (cut < 80) cut = 240
    chunks.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

export function splitIntoSentences(text: string) {
  // Split at paragraph breaks first so headings & dialogue lines never run together.
  const paragraphs = text
    .split(/\n{2,}/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const sentences: string[] = []
  for (const paragraph of paragraphs) {
    const rough = paragraph.split(/(?<=[.!?…])\s+/)
    for (const part of rough) {
      const clean = part.trim()
      if (!clean) continue
      if (clean.length <= 260) {
        if (clean.length > 1) sentences.push(clean)
        continue
      }
      sentences.push(...chunkLongSentence(clean).filter((chunk) => chunk.length > 1))
    }
  }
  return sentences
}

export interface SelectionPayload {
  page: number
  text: string
  rects: { x: number; y: number; w: number; h: number }[]
  top: number
  left: number
  below: boolean
}

/**
 * Un-rotates a normalised [0..1] rectangle from a displayed page (with extra
 * clockwise rotation `rotation` in {0, 90, 180, 270}) back to canonical 0° page space.
 */
function unrotateRect(
  rect: { x: number; y: number; w: number; h: number },
  rotation: number,
) {
  const r = ((rotation % 360) + 360) % 360
  if (r === 90) {
    return { x: rect.y, y: clamp(1 - rect.x - rect.w, 0, 1), w: rect.h, h: rect.w }
  }
  if (r === 180) {
    return {
      x: clamp(1 - rect.x - rect.w, 0, 1),
      y: clamp(1 - rect.y - rect.h, 0, 1),
      w: rect.w,
      h: rect.h,
    }
  }
  if (r === 270) {
    return { x: clamp(1 - rect.y - rect.h, 0, 1), y: rect.x, w: rect.h, h: rect.w }
  }
  return rect
}

export function readSelection(
  selection: Selection,
  trim: ContentBox | null = null,
  rotation = 0,
): SelectionPayload | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  const pageElement = startElement?.closest<HTMLElement>('[data-page]')
  const textLayer = startElement?.closest('.pdf-text-layer')
  if (!pageElement || !textLayer) return null

  const pageRect = pageElement.getBoundingClientRect()
  if (pageRect.width === 0 || pageRect.height === 0) return null

  const clientRects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 1.5 && rect.height > 1.5,
  )
  if (clientRects.length === 0) return null

  const originX = trim ? trim.x : 0
  const originY = trim ? trim.y : 0
  const spanX = trim ? trim.w : 1
  const spanY = trim ? trim.h : 1

  const rects: SelectionPayload['rects'] = []
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let left = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY

  for (const rect of clientRects) {
    const localX = (rect.left - pageRect.left) / pageRect.width
    const localY = (rect.top - pageRect.top) / pageRect.height
    const localW = rect.width / pageRect.width
    const localH = rect.height / pageRect.height
    if (localW <= 0 || localH <= 0 || localY < -0.1 || localY > 1.1) continue

    // Convert displayed coordinates (potentially trimmed and rotated) back to
    // canonical untrimmed, unrotated [0..1] page space so highlights stay anchored
    // even when toggling auto-trim or page rotation.
    const trimmedSpace = {
      x: clamp(originX + localX * spanX, 0, 1),
      y: clamp(originY + localY * spanY, 0, 1),
      w: clamp(localW * spanX, 0, 1),
      h: clamp(localH * spanY, 0.004, 1),
    }
    rects.push(unrotateRect(trimmedSpace, rotation))

    top = Math.min(top, rect.top)
    bottom = Math.max(bottom, rect.bottom)
    left = Math.min(left, rect.left)
    right = Math.max(right, rect.right)
  }

  const text = selection.toString().normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 1600)
  if (!text || rects.length === 0) return null

  const below = top < 86
  return {
    page: Number(pageElement.dataset.page),
    text,
    rects,
    top: below ? bottom + 12 : top - 8,
    left: clamp((left + right) / 2, 130, Math.max(130, window.innerWidth - 130)),
    below,
  }
}

/**
 * Text-mode selections have no page geometry to map onto, so the payload keeps
 * only the text and the page it came from. Highlights created this way still
 * show up as marks in text mode and in the notes panel.
 */
export function readFlowSelection(selection: Selection): SelectionPayload | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  const pageElement = startElement?.closest<HTMLElement>('[data-page]')
  const flow = startElement?.closest('.reflow-surface')
  if (!pageElement || !flow) return null

  const text = selection.toString().normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 1600)
  if (!text) return null

  const rect = range.getBoundingClientRect()
  const below = rect.top < 96
  return {
    page: Number(pageElement.dataset.page),
    text,
    rects: [],
    top: below ? rect.bottom + 12 : rect.top - 8,
    left: clamp(rect.left + rect.width / 2, 130, Math.max(130, window.innerWidth - 130)),
    below,
  }
}

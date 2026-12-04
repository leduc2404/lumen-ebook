import { OPS, Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import { clamp } from '@/lib/utils'

/**
 * Priority-based PDF rendering scheduler, safe HiDPI canvas scaler, and
 * per-document WeakMap caches for page metadata (artwork detection, links).
 *
 * Centralizing these concerns solves three real-world PDF reader issues:
 * 1. Fast scrolling or thumbnail strips can no longer starve the active page.
 * 2. High-zoom mobile canvases stay under Safari/Android GPU area caps instead
 *    of silently turning blank or crashing the tab.
 * 3. Operator-list artwork checks and annotation fetches are cached per page
 *    instead of re-running on every scroll/zoom pass.
 */

export type RenderPriority = 0 | 1 | 2 | 3

export const RENDER_PRIORITY = {
  ACTIVE: 0 as RenderPriority,
  VISIBLE: 1 as RenderPriority,
  PREFETCH: 2 as RenderPriority,
  THUMBNAIL: 3 as RenderPriority,
} as const

interface QueuedTask<T> {
  priority: RenderPriority
  seq: number
  signal?: AbortSignal
  run: () => Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
  onAbort?: () => void
}

const MAX_CONCURRENCY = (() => {
  if (typeof navigator === 'undefined') return 2
  const cores = navigator.hardwareConcurrency || 4
  const isTouch =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)').matches
  if (isTouch) return 2
  return cores >= 8 ? 3 : 2
})()

const queue: QueuedTask<unknown>[] = []
let activeCount = 0
let sequence = 0

function abortError() {
  const err = new Error('Rendering cancelled')
  err.name = 'RenderingCancelledException'
  return err
}

function pumpQueue() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    // Pick highest priority (lowest numeric value); FIFO within the same priority.
    let bestIndex = 0
    for (let i = 1; i < queue.length; i += 1) {
      const a = queue[i]
      const b = queue[bestIndex]
      if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) {
        bestIndex = i
      }
    }
    const [task] = queue.splice(bestIndex, 1)
    if (!task) break

    if (task.onAbort && task.signal) {
      task.signal.removeEventListener('abort', task.onAbort)
    }
    if (task.signal?.aborted) {
      task.reject(abortError())
      continue
    }

    activeCount += 1
    void Promise.resolve()
      .then(() => task.run())
      .then(
        (result) => {
          activeCount -= 1
          task.resolve(result)
          pumpQueue()
        },
        (error) => {
          activeCount -= 1
          task.reject(error)
          pumpQueue()
        },
      )
  }
}

export function schedulePdfTask<T>(
  run: () => Promise<T>,
  priority: RenderPriority = RENDER_PRIORITY.VISIBLE,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError())

  return new Promise<T>((resolve, reject) => {
    const task: QueuedTask<T> = {
      priority,
      seq: sequence++,
      signal,
      run,
      resolve,
      reject,
    }
    if (signal) {
      const onAbort = () => {
        const index = queue.indexOf(task as QueuedTask<unknown>)
        if (index !== -1) {
          queue.splice(index, 1)
          reject(abortError())
        }
      }
      task.onAbort = onAbort
      signal.addEventListener('abort', onAbort, { once: true })
    }
    queue.push(task as QueuedTask<unknown>)
    pumpQueue()
  })
}

export interface CanvasMetrics {
  pixelWidth: number
  pixelHeight: number
  scaleX: number
  scaleY: number
}

/**
 * Caps canvas backing-store dimensions so zooming to 250% on a HiDPI phone
 * never exceeds browser/GPU canvas limits (~16.7MP on Safari / 4096px edge).
 */
export function computeCanvasMetrics(
  cssWidth: number,
  cssHeight: number,
  maxDpr?: number,
): CanvasMetrics {
  const safeW = Math.max(1, cssWidth)
  const safeH = Math.max(1, cssHeight)
  const isTouch =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)').matches
  const maxPixels = isTouch ? 10_000_000 : 16_777_216
  const maxDim = 4096

  const dprCap = maxDpr ?? (safeW < 700 ? 2.25 : 2)
  let ratio = clamp(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 1, dprCap)

  const area = safeW * safeH * ratio * ratio
  if (area > maxPixels) {
    ratio *= Math.sqrt(maxPixels / area)
  }
  const longest = Math.max(safeW, safeH) * ratio
  if (longest > maxDim) {
    ratio *= maxDim / longest
  }
  ratio = Math.max(0.5, ratio)

  const pixelWidth = Math.max(1, Math.floor(safeW * ratio))
  const pixelHeight = Math.max(1, Math.floor(safeH * ratio))
  return {
    pixelWidth,
    pixelHeight,
    scaleX: pixelWidth / safeW,
    scaleY: pixelHeight / safeH,
  }
}

/* ------------------------------------------------------------------ */
/* Cached artwork detection (protects illustrations from theme invert) */
/* ------------------------------------------------------------------ */

const ARTWORK_COVERAGE = 0.45
const ARTWORK_FLOOR = 0.12

const TEXT_OPS = new Set<number>([
  OPS.showText,
  OPS.showSpacedText,
  OPS.nextLineShowText,
  OPS.nextLineSetSpacingShowText,
])

const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintInlineImageXObjectGroup,
])

const artworkCache = new WeakMap<PDFDocumentProxy, Map<number, boolean>>()

export async function detectPageArtwork(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
): Promise<boolean> {
  let docMap = artworkCache.get(doc)
  if (!docMap) {
    docMap = new Map()
    artworkCache.set(doc, docMap)
  }
  const cached = docMap.get(pageNumber)
  if (cached !== undefined) return cached

  let found = false
  try {
    const ops = await page.getOperatorList({ intent: 'display' })
    const base = page.getViewport({ scale: 1 })
    const pageArea = base.width * base.height
    if (pageArea > 0) {
      let ctm = [1, 0, 0, 1, 0, 0]
      const stack: number[][] = []
      let best = 0
      let hasText = false

      for (let index = 0; index < ops.fnArray.length; index += 1) {
        const fn = ops.fnArray[index]
        if (TEXT_OPS.has(fn)) {
          hasText = true
        } else if (fn === OPS.save) {
          stack.push(ctm)
        } else if (fn === OPS.restore) {
          ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
        } else if (fn === OPS.transform) {
          ctm = Util.transform(ctm, ops.argsArray[index] as number[])
        } else if (fn === OPS.paintFormXObjectBegin) {
          stack.push(ctm)
          const args = ops.argsArray[index] as [number[] | null] | undefined
          if (Array.isArray(args?.[0]) && args[0].length === 6) {
            ctm = Util.transform(ctm, args[0])
          }
        } else if (fn === OPS.paintFormXObjectEnd) {
          ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
        } else if (IMAGE_OPS.has(fn)) {
          const covered = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) / pageArea
          if (covered > best) best = covered
        }
      }
      found = best >= ARTWORK_COVERAGE || (best >= ARTWORK_FLOOR && !hasText)
    }
  } catch {
    found = false
  }

  docMap.set(pageNumber, found)
  return found
}

/* ------------------------------------------------------------------ */
/* Cached interactive link annotations                                 */
/* ------------------------------------------------------------------ */

export interface PdfLinkAnnotation {
  id: string
  /** PDF user-space rectangle `[x1, y1, x2, y2]`. */
  rect: [number, number, number, number]
  /** Safe external URL (http/https/mailto) when present. */
  url?: string
  /** Explicit or named internal PDF destination. */
  dest?: unknown
  /** Named PDF action such as `NextPage`, `PrevPage`, `FirstPage`, `LastPage`. */
  action?: string
  /** Optional title/tooltip from the PDF annotation. */
  title?: string
}

const SAFE_URL_SCHEME = /^(?:https?:|mailto:)/i

function sanitizeExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || !SAFE_URL_SCHEME.test(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return undefined
    return parsed.href
  } catch {
    return undefined
  }
}

const linksCache = new WeakMap<PDFDocumentProxy, Map<number, PdfLinkAnnotation[]>>()

export async function getPageLinks(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
): Promise<PdfLinkAnnotation[]> {
  let docMap = linksCache.get(doc)
  if (!docMap) {
    docMap = new Map()
    linksCache.set(doc, docMap)
  }
  const cached = docMap.get(pageNumber)
  if (cached !== undefined) return cached

  const links: PdfLinkAnnotation[] = []
  try {
    const annotations = await page.getAnnotations({ intent: 'display' })
    for (let index = 0; index < annotations.length; index += 1) {
      const item = annotations[index] as {
        id?: string
        subtype?: string
        rect?: number[]
        url?: string
        unsafeUrl?: string
        dest?: unknown
        action?: string
        overlaidText?: string
      }
      if (item.subtype !== 'Link') continue
      if (!Array.isArray(item.rect) || item.rect.length !== 4) continue
      const [x1, y1, x2, y2] = item.rect
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue
      if (Math.abs(x2 - x1) < 2 || Math.abs(y2 - y1) < 2) continue

      const url = sanitizeExternalUrl(item.url ?? item.unsafeUrl)
      const dest = item.dest ?? undefined
      const action = typeof item.action === 'string' ? item.action : undefined
      if (!url && dest === undefined && !action) continue

      links.push({
        id: item.id || `link-${pageNumber}-${index}`,
        rect: [x1, y1, x2, y2],
        url,
        dest,
        action,
        title: typeof item.overlaidText === 'string' ? item.overlaidText : undefined,
      })
    }
  } catch {
    // Missing or malformed annotations should never interfere with reading.
  }

  docMap.set(pageNumber, links)
  return links
}

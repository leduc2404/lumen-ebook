import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { PageView } from '@/components/reader/PageView'
import { nextPage, previousPage, spreadPages } from '@/components/reader/paging'
import { RENDER_PRIORITY } from '@/lib/pdfScheduler'
import type { ContentBox, Highlight, PageSize } from '@/lib/types'
import { cn, clamp } from '@/lib/utils'

export type PagedMode = 'single' | 'spread'

const EMPTY_HIGHLIGHTS: Highlight[] = []

interface PagedViewProps {
  doc: PDFDocumentProxy
  numPages: number
  mode: PagedMode
  dimensions: (page: number) => PageSize
  trim: ContentBox | null
  rotation: number
  highlightsByPage: Map<number, Highlight[]>
  onOpenHighlight: (highlight: Highlight) => void
  onRegisterTextLayer: (page: number, element: HTMLDivElement | null) => void
  onNavigateLink: (page: number) => void
  onZoomStep: (delta: number) => void
  currentPage: number
  onTurn: (page: number) => void
  /** Height of the floating chrome the page must stay clear of. */
  insetTop: number
  insetBottom: number
  /** False for scanned books, where the page image is the text itself. */
  protectArtwork: boolean
}

/**
 * One page (or a two-page spread) at a time.
 *
 * Active and adjacent (previous + next) pages are rendered as direct siblings
 * under the same parent keyed by `pageNumber`: turning a page never unmounts
 * the preloaded canvas, making both forward and backward turns instantaneous.
 */
export function PagedView({
  doc,
  numPages,
  mode,
  dimensions,
  trim,
  rotation,
  highlightsByPage,
  onOpenHighlight,
  onRegisterTextLayer,
  onNavigateLink,
  onZoomStep,
  currentPage,
  onTurn,
  insetTop,
  insetBottom,
  protectArtwork,
}: PagedViewProps) {
  const spread = mode === 'spread'
  const [turn, setTurn] = useState<{ key: number; dir: 'next' | 'prev' } | null>(null)
  const lastPageRef = useRef(currentPage)
  const touch = useRef<{ x: number; y: number; time: number } | null>(null)
  const pinchDistRef = useRef<number | null>(null)
  const wheelAt = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)

  const pages = useMemo(
    () => (spread ? spreadPages(currentPage, numPages) : [clamp(currentPage, 1, numPages)]),
    [currentPage, numPages, spread],
  )

  const activeSet = useMemo(() => new Set(pages), [pages])

  // Keep both next and previous pages warm as direct siblings so React reuses
  // their already-painted canvases on turn without remounting.
  const mountedPages = useMemo(() => {
    const ordered = new Set<number>(pages)
    const nextStart = nextPage(currentPage, numPages, spread)
    const nextList = spread ? spreadPages(nextStart, numPages) : [nextStart]
    for (const p of nextList) ordered.add(p)

    const prevStart = previousPage(currentPage, spread)
    const prevList = spread ? spreadPages(prevStart, numPages) : [prevStart]
    for (const p of prevList) ordered.add(p)

    return Array.from(ordered).sort((a, b) => a - b)
  }, [currentPage, numPages, pages, spread])

  const go = useCallback(
    (direction: 1 | -1) => {
      const target =
        direction > 0
          ? nextPage(currentPage, numPages, spread)
          : previousPage(currentPage, spread)
      if (target !== currentPage) {
        setTurn({ key: Date.now(), dir: direction > 0 ? 'next' : 'prev' })
        lastPageRef.current = target
        onTurn(target)
      }
    },
    [currentPage, numPages, onTurn, spread],
  )

  useEffect(() => {
    lastPageRef.current = currentPage
    // Reset scroll offset to top-center when turning to a new page.
    const element = scroller.current
    if (element) {
      element.scrollTo({
        top: 0,
        left: Math.max(0, (element.scrollWidth - element.clientWidth) / 2),
        behavior: 'auto',
      })
    }
  }, [currentPage])

  useEffect(() => {
    if (!turn) return
    const timer = window.setTimeout(() => setTurn(null), 280)
    return () => window.clearTimeout(timer)
  }, [turn])

  // Ctrl+Wheel / trackpad pinch zoom.
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const onNativeWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      onZoomStep(event.deltaY < 0 ? 0.1 : -0.1)
    }
    element.addEventListener('wheel', onNativeWheel, { passive: false })
    return () => element.removeEventListener('wheel', onNativeWheel)
  }, [onZoomStep])

  const handleTouchStart = useCallback((event: ReactTouchEvent) => {
    if (event.touches.length === 2) {
      touch.current = null
      const dx = event.touches[0].clientX - event.touches[1].clientX
      const dy = event.touches[0].clientY - event.touches[1].clientY
      pinchDistRef.current = Math.hypot(dx, dy)
      return
    }
    pinchDistRef.current = null
    if (event.touches.length !== 1) {
      touch.current = null
      return
    }
    const point = event.touches[0]
    touch.current = { x: point.clientX, y: point.clientY, time: Date.now() }
  }, [])

  const handleTouchMove = useCallback(
    (event: ReactTouchEvent) => {
      if (event.touches.length !== 2 || pinchDistRef.current === null) return
      const dx = event.touches[0].clientX - event.touches[1].clientX
      const dy = event.touches[0].clientY - event.touches[1].clientY
      const dist = Math.hypot(dx, dy)
      const diff = dist - pinchDistRef.current
      if (Math.abs(diff) >= 24) {
        pinchDistRef.current = dist
        onZoomStep(diff > 0 ? 0.1 : -0.1)
      }
    },
    [onZoomStep],
  )

  const handleTouchEnd = useCallback(
    (event: ReactTouchEvent) => {
      pinchDistRef.current = null
      const start = touch.current
      touch.current = null
      if (!start) return
      const point = event.changedTouches[0]
      if (!point) return
      const dx = point.clientX - start.x
      const dy = point.clientY - start.y
      if (Date.now() - start.time > 700) return
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.6) return

      // When zoomed horizontally, only turn if already scrolled to that horizontal edge.
      const element = scroller.current
      if (element && element.scrollWidth > element.clientWidth + 4) {
        const atLeft = element.scrollLeft <= 2
        const atRight = element.scrollLeft + element.clientWidth >= element.scrollWidth - 2
        if (dx > 0 && !atLeft) return
        if (dx < 0 && !atRight) return
      }

      go(dx < 0 ? 1 : -1)
    },
    [go],
  )

  const handleWheel = useCallback(
    (event: ReactWheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      const element = scroller.current
      if (element && element.scrollHeight > element.clientHeight + 2) return
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      const delta = horizontal ? event.deltaX : event.deltaY
      if (Math.abs(delta) < 12) return
      const now = Date.now()
      if (now - wheelAt.current < 420) return
      wheelAt.current = now
      go(delta > 0 ? 1 : -1)
    },
    [go],
  )

  return (
    <div
      ref={scroller}
      className="reader-paged relative h-full overflow-auto overscroll-contain"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onWheel={handleWheel}
    >
      <div
        className="flex min-h-full w-max min-w-full items-center justify-center px-2 md:px-6"
        style={{ paddingTop: insetTop, paddingBottom: insetBottom }}
      >
        <div
          className={cn(
            'pdf-spread relative flex items-center justify-center',
            turn?.dir === 'next' && 'pdf-turn-next',
            turn?.dir === 'prev' && 'pdf-turn-prev',
          )}
          style={{ gap: spread ? 'var(--spread-gap)' : 0 }}
        >
          {mountedPages.map((pageNumber) => {
            const isGhost = !activeSet.has(pageNumber)
            const size = dimensions(pageNumber)
            return (
              <PageView
                key={pageNumber}
                doc={doc}
                pageNumber={pageNumber}
                width={size.width}
                height={size.height}
                trim={trim}
                rotation={rotation}
                priority={isGhost ? RENDER_PRIORITY.PREFETCH : RENDER_PRIORITY.ACTIVE}
                shouldRender
                active={!isGhost}
                ghost={isGhost}
                protectArtwork={protectArtwork}
                highlights={highlightsByPage.get(pageNumber) ?? EMPTY_HIGHLIGHTS}
                onRegisterTextLayer={isGhost ? undefined : onRegisterTextLayer}
                onOpenHighlight={onOpenHighlight}
                onNavigateLink={onNavigateLink}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

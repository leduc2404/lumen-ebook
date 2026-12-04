import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { PageView } from '@/components/reader/PageView'
import { RENDER_PRIORITY } from '@/lib/pdfScheduler'
import type { ContentBox, Highlight, PageSize } from '@/lib/types'
import { clamp } from '@/lib/utils'

export interface ViewHandle {
  goToPage: (page: number, behavior?: ScrollBehavior) => void
}

const EMPTY_HIGHLIGHTS: Highlight[] = []

interface ScrollViewProps {
  doc: PDFDocumentProxy
  numPages: number
  dimensions: (page: number) => PageSize
  trim: ContentBox | null
  rotation: number
  highlightsByPage: Map<number, Highlight[]>
  onOpenHighlight: (highlight: Highlight) => void
  onRegisterTextLayer: (page: number, element: HTMLDivElement | null) => void
  onNavigateLink: (page: number) => void
  onZoomStep: (delta: number) => void
  currentPage: number
  initialPage: number
  scale: number
  /** Flips once every page size is known, used to re-anchor the saved position. */
  layoutReady: boolean
  /** False for scanned books, where the page image is the text itself. */
  protectArtwork: boolean
  onCurrentPage: (page: number) => void
  /** Called with the scroll ratio whenever the user moves the document. */
  onScrollRatio: (ratio: number) => void
  onInteract: () => void
}

/**
 * Continuous scroll view. Rendering is gated by an IntersectionObserver +
 * priority scheduler, zooming preserves exact sub-page scroll position, and
 * wide zoomed pages scroll horizontally without clipping.
 */
export const ScrollView = forwardRef<ViewHandle, ScrollViewProps>(function ScrollView(
  {
    doc,
    numPages,
    dimensions,
    trim,
    rotation,
    highlightsByPage,
    onOpenHighlight,
    onRegisterTextLayer,
    onNavigateLink,
    onZoomStep,
    currentPage,
    initialPage,
    scale,
    layoutReady,
    protectArtwork,
    onCurrentPage,
    onScrollRatio,
    onInteract,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageEls = useRef(new Map<number, HTMLDivElement>())
  const observerRef = useRef<IntersectionObserver | null>(null)
  const currentRef = useRef(initialPage)
  const subPageProgressRef = useRef(0)
  const restoredRef = useRef(false)
  const pinchDistRef = useRef<number | null>(null)
  const [visible, setVisible] = useState<Set<number>>(
    () => new Set([initialPage, Math.min(numPages, initialPage + 1)]),
  )

  const pageIndices = useMemo(
    () => Array.from({ length: numPages }, (_, index) => index + 1),
    [numPages],
  )

  const registerPage = useCallback((page: number, element: HTMLDivElement | null) => {
    const previous = pageEls.current.get(page)
    if (previous && observerRef.current) observerRef.current.unobserve(previous)
    if (element) {
      pageEls.current.set(page, element)
      observerRef.current?.observe(element)
    } else {
      pageEls.current.delete(page)
    }
  }, [])

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible((previous) => {
          const next = new Set(previous)
          let changed = false
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.page)
            if (!page) continue
            if (entry.isIntersecting) {
              if (!next.has(page)) {
                next.add(page)
                changed = true
              }
            } else if (next.delete(page)) {
              changed = true
            }
          }
          return changed ? next : previous
        })
      },
      { root, rootMargin: '1100px 0px 1100px 0px' },
    )
    observerRef.current = observer
    pageEls.current.forEach((element) => observer.observe(element))
    return () => {
      observer.disconnect()
      observerRef.current = null
    }
  }, [])

  const goToPage = useCallback(
    (page: number, behavior: ScrollBehavior = 'smooth') => {
      const root = scrollRef.current
      const target = clamp(Math.round(page), 1, numPages)
      const element = pageEls.current.get(target)
      if (!root || !element) return
      const top =
        element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 12
      root.scrollTo({ top: Math.max(0, top), behavior })
      currentRef.current = target
      subPageProgressRef.current = 0
      onCurrentPage(target)
      setVisible((previous) => {
        if (previous.has(target)) return previous
        const next = new Set(previous)
        next.add(target)
        return next
      })
    },
    [numPages, onCurrentPage],
  )

  useImperativeHandle(ref, () => ({ goToPage }), [goToPage])

  const updateCurrentPage = useCallback(() => {
    const root = scrollRef.current
    if (!root || pageEls.current.size === 0) return
    const rootRect = root.getBoundingClientRect()
    const anchor = rootRect.top + Math.min(150, rootRect.height * 0.32)

    let low = 1
    let high = numPages
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      const element = pageEls.current.get(mid)
      if (!element) break
      if (element.getBoundingClientRect().bottom >= anchor) high = mid
      else low = mid + 1
    }
    const last = pageEls.current.get(numPages)
    const page = last && last.getBoundingClientRect().bottom < anchor ? numPages : low

    const activeEl = pageEls.current.get(page)
    if (activeEl) {
      const rect = activeEl.getBoundingClientRect()
      if (rect.height > 0) {
        subPageProgressRef.current = clamp((anchor - rect.top) / rect.height, 0, 1)
      }
    }

    if (page !== currentRef.current) {
      currentRef.current = page
      onCurrentPage(page)
    }
    const maxScroll = root.scrollHeight - root.clientHeight
    onScrollRatio(maxScroll > 0 ? clamp(root.scrollTop / maxScroll, 0, 1) : 0)
  }, [numPages, onCurrentPage, onScrollRatio])

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    let frame = 0
    const handleScroll = () => {
      onInteract()
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        updateCurrentPage()
      })
    }
    root.addEventListener('scroll', handleScroll, { passive: true })
    updateCurrentPage()
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      root.removeEventListener('scroll', handleScroll)
    }
  }, [onInteract, updateCurrentPage])

  // Intercept Ctrl+Wheel / trackpad pinch and two-finger touch pinch to zoom the PDF.
  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const delta = event.deltaY < 0 ? 0.1 : -0.1
      onZoomStep(delta)
    }
    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        const dx = event.touches[0].clientX - event.touches[1].clientX
        const dy = event.touches[0].clientY - event.touches[1].clientY
        pinchDistRef.current = Math.hypot(dx, dy)
      } else {
        pinchDistRef.current = null
      }
    }
    const handleTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 2 || pinchDistRef.current === null) return
      const dx = event.touches[0].clientX - event.touches[1].clientX
      const dy = event.touches[0].clientY - event.touches[1].clientY
      const dist = Math.hypot(dx, dy)
      const diff = dist - pinchDistRef.current
      if (Math.abs(diff) >= 24) {
        event.preventDefault()
        pinchDistRef.current = dist
        onZoomStep(diff > 0 ? 0.1 : -0.1)
      }
    }
    const handleTouchEnd = () => {
      pinchDistRef.current = null
    }
    root.addEventListener('wheel', handleWheel, { passive: false })
    root.addEventListener('touchstart', handleTouchStart, { passive: true })
    root.addEventListener('touchmove', handleTouchMove, { passive: false })
    root.addEventListener('touchend', handleTouchEnd, { passive: true })
    return () => {
      root.removeEventListener('wheel', handleWheel)
      root.removeEventListener('touchstart', handleTouchStart)
      root.removeEventListener('touchmove', handleTouchMove)
      root.removeEventListener('touchend', handleTouchEnd)
    }
  }, [onZoomStep])

  // Restore saved position on mount.
  useEffect(() => {
    if (restoredRef.current || initialPage <= 1) return
    restoredRef.current = true
    const frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => goToPage(initialPage, 'auto'))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [goToPage, initialPage])

  // Re-anchor once progressive page dimensions settle.
  const settledRef = useRef(false)
  useEffect(() => {
    if (!layoutReady || settledRef.current) return
    settledRef.current = true
    if (initialPage <= 1) return
    const frame = window.requestAnimationFrame(() => goToPage(initialPage, 'auto'))
    return () => window.cancelAnimationFrame(frame)
  }, [goToPage, initialPage, layoutReady])

  // Preserve exact sub-page vertical position & center horizontally when zooming.
  const previousScale = useRef(scale)
  useEffect(() => {
    if (previousScale.current === scale) return
    previousScale.current = scale
    const anchorPage = currentRef.current
    const progress = subPageProgressRef.current
    const frame = window.requestAnimationFrame(() => {
      const root = scrollRef.current
      const element = pageEls.current.get(anchorPage)
      if (!root || !element) return
      const rootRect = root.getBoundingClientRect()
      const anchorOffset = Math.min(150, rootRect.height * 0.32)
      const elementTop = element.getBoundingClientRect().top - rootRect.top + root.scrollTop
      const targetTop = elementTop + progress * element.offsetHeight - anchorOffset
      const targetLeft = Math.max(0, (root.scrollWidth - root.clientWidth) / 2)
      root.scrollTo({ top: Math.max(0, targetTop), left: targetLeft, behavior: 'auto' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [scale])

  return (
    <div ref={scrollRef} className="reader-scroll reader-scroll-pdf h-full">
      <div className="pdf-view flex w-max min-w-full flex-col items-center px-2 pb-[calc(var(--chrome-bottom,0px)+1rem)] pt-[calc(var(--chrome-top,0px)+0.5rem)] md:px-8">
        {pageIndices.map((pageNumber) => {
          const size = dimensions(pageNumber)
          const isCurrent = pageNumber === currentPage
          const distance = Math.abs(pageNumber - currentPage)
          const priority = isCurrent
            ? RENDER_PRIORITY.ACTIVE
            : distance <= 1
              ? RENDER_PRIORITY.VISIBLE
              : RENDER_PRIORITY.PREFETCH
          return (
            <div key={pageNumber} className="flex flex-col items-center">
              <PageView
                doc={doc}
                pageNumber={pageNumber}
                width={size.width}
                height={size.height}
                trim={trim}
                rotation={rotation}
                priority={priority}
                shouldRender={visible.has(pageNumber) || isCurrent}
                active={isCurrent}
                protectArtwork={protectArtwork}
                highlights={highlightsByPage.get(pageNumber) ?? EMPTY_HIGHLIGHTS}
                onRegisterPage={registerPage}
                onRegisterTextLayer={onRegisterTextLayer}
                onOpenHighlight={onOpenHighlight}
                onNavigateLink={onNavigateLink}
              />
              <div className="h-[var(--page-gap)]" aria-hidden="true" />
            </div>
          )
        })}
      </div>
    </div>
  )
})

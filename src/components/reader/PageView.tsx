import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist'
import { AlertTriangle } from 'lucide-react'
import { Spinner } from '@/components/ui/Button'
import { resolveDestination } from '@/lib/pdf'
import {
  computeCanvasMetrics,
  detectPageArtwork,
  getPageLinks,
  RENDER_PRIORITY,
  schedulePdfTask,
  type PdfLinkAnnotation,
  type RenderPriority,
} from '@/lib/pdfScheduler'
import type { ContentBox, Highlight } from '@/lib/types'
import { cn, HIGHLIGHT_COLORS } from '@/lib/utils'

interface PageViewProps {
  doc: PDFDocumentProxy
  pageNumber: number
  width: number
  height: number
  shouldRender: boolean
  highlights: Highlight[]
  /** Extra clockwise rotation in degrees (0 | 90 | 180 | 270). */
  rotation?: number
  /** Priority in the centralized PDF render queue. */
  priority?: RenderPriority
  /**
   * False for scanned books, where the page image *is* the text and must follow
   * the theme so night mode stays readable.
   */
  protectArtwork?: boolean
  /** Normalised crop applied to the page, used to trim scan margins. */
  trim?: ContentBox | null
  /** Marks the page the reader currently considers active. */
  active?: boolean
  /** Keeps the page mounted off-screen for zero-latency paged turns. */
  ghost?: boolean
  onRegisterPage?: (page: number, element: HTMLDivElement | null) => void
  onRegisterTextLayer?: (page: number, element: HTMLDivElement | null) => void
  onOpenHighlight: (highlight: Highlight) => void
  onNavigateLink?: (page: number) => void
}

interface PositionedLink {
  id: string
  left: number
  top: number
  width: number
  height: number
  url?: string
  dest?: unknown
  action?: string
  title?: string
}

type Status = 'idle' | 'loading' | 'ready' | 'error'

/**
 * Projects a canonical 0° normalised [0..1] highlight rect into the displayed
 * rotated coordinate system (0 | 90 | 180 | 270 clockwise).
 */
function rotateRect(
  rect: { x: number; y: number; w: number; h: number },
  rotation: number,
) {
  const r = ((rotation % 360) + 360) % 360
  if (r === 90) {
    return { x: 1 - rect.y - rect.h, y: rect.x, w: rect.h, h: rect.w }
  }
  if (r === 180) {
    return { x: 1 - rect.x - rect.w, y: 1 - rect.y - rect.h, w: rect.w, h: rect.h }
  }
  if (r === 270) {
    return { x: rect.y, y: 1 - rect.x - rect.w, w: rect.h, h: rect.w }
  }
  return rect
}

export const PageView = memo(function PageView({
  doc,
  pageNumber,
  width,
  height,
  shouldRender,
  highlights,
  rotation = 0,
  priority = RENDER_PRIORITY.VISIBLE,
  protectArtwork = true,
  trim = null,
  active = false,
  ghost = false,
  onRegisterPage,
  onRegisterTextLayer,
  onOpenHighlight,
  onNavigateLink,
}: PageViewProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textFrameRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const pageProxyRef = useRef<PDFPageProxy | null>(null)
  const hasRenderedRef = useRef(false)
  const [status, setStatus] = useState<Status>('idle')
  const [attempt, setAttempt] = useState(0)
  const [artwork, setArtwork] = useState(false)
  const [links, setLinks] = useState<PositionedLink[]>([])

  useEffect(() => {
    onRegisterPage?.(pageNumber, wrapperRef.current)
    return () => onRegisterPage?.(pageNumber, null)
  }, [pageNumber, onRegisterPage])

  // Clean up GPU backing store & PDF.js page cache when leaving the render window.
  useEffect(() => {
    if (shouldRender) return
    hasRenderedRef.current = false
    const canvas = canvasRef.current
    if (canvas) {
      canvas.width = 1
      canvas.height = 1
    }
    textRef.current?.replaceChildren()
    onRegisterTextLayer?.(pageNumber, null)
    pageProxyRef.current?.cleanup()
    pageProxyRef.current = null
  }, [shouldRender, pageNumber, onRegisterTextLayer])

  // Unmount cleanup.
  useEffect(() => {
    const canvas = canvasRef.current
    return () => {
      hasRenderedRef.current = false
      if (canvas) {
        canvas.width = 1
        canvas.height = 1
      }
      onRegisterTextLayer?.(pageNumber, null)
      pageProxyRef.current?.cleanup()
      pageProxyRef.current = null
    }
  }, [pageNumber, onRegisterTextLayer])

  useEffect(() => {
    if (!shouldRender) return
    const canvas = canvasRef.current
    const container = textRef.current
    const frame = textFrameRef.current
    if (!canvas || !container || !frame) return

    // Immediately scale existing bitmap smoothly while re-rendering at new zoom/size.
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`

    const controller = new AbortController()
    let cancelled = false
    let renderTask: RenderTask | null = null
    let textLayer: TextLayer | null = null

    const run = async () => {
      if (!hasRenderedRef.current) setStatus('loading')

      let scratch: HTMLCanvasElement | null = null
      const releaseScratch = () => {
        if (!scratch) return
        scratch.width = 1
        scratch.height = 1
        scratch = null
      }
      try {
        await schedulePdfTask(
          async () => {
            if (cancelled) return
            const page = await doc.getPage(pageNumber)
            if (cancelled) return
            pageProxyRef.current = page

            const effectiveRotation = (page.rotate + rotation) % 360
            const base = page.getViewport({ scale: 1, rotation: effectiveRotation })
            const cropW = trim ? trim.w : 1
            const scale = width / (base.width * cropW)
            const offsetX = trim ? -trim.x * base.width * scale : 0
            const offsetY = trim ? -trim.y * base.height * scale : 0

            const canvasViewport = page.getViewport({
              scale,
              rotation: effectiveRotation,
              offsetX,
              offsetY,
            })
            const layerViewport = page.getViewport({
              scale,
              rotation: effectiveRotation,
            })

            const metrics = computeCanvasMetrics(width, height)

            // Double-buffer: render into an offscreen scratch canvas, then swap
            // atomically onto the visible canvas so zoom/resize never flashes white.
            scratch = document.createElement('canvas')
            scratch.width = metrics.pixelWidth
            scratch.height = metrics.pixelHeight

            const artworkPromise = protectArtwork
              ? detectPageArtwork(doc, page, pageNumber)
              : Promise.resolve(false)

            renderTask = page.render({
              canvas: scratch,
              viewport: canvasViewport,
              intent: 'display',
              background: '#ffffff',
              transform: [metrics.scaleX, 0, 0, metrics.scaleY, 0, 0],
            })

            const [, isArt] = await Promise.all([renderTask.promise, artworkPromise])
            if (cancelled) return

            const visibleCtx = canvas.getContext('2d', { alpha: false })
            if (canvas.width !== metrics.pixelWidth || canvas.height !== metrics.pixelHeight) {
              canvas.width = metrics.pixelWidth
              canvas.height = metrics.pixelHeight
            }
            if (visibleCtx) {
              visibleCtx.drawImage(scratch, 0, 0)
            }
            releaseScratch()

            hasRenderedRef.current = true
            setArtwork(isArt)
            setStatus('ready')

            // Render TextLayer and LinkLayer right after canvas paint so visual
            // first-paint is never blocked by DOM span creation.
            const [textContent, rawLinks] = await Promise.all([
              page.getTextContent(),
              ghost ? Promise.resolve([] as PdfLinkAnnotation[]) : getPageLinks(doc, page, pageNumber),
            ])
            if (cancelled) return

            frame.style.transform = trim
              ? `translate(${offsetX}px, ${offsetY}px)`
              : ''

            container.replaceChildren()
            container.style.setProperty('--total-scale-factor', String(layerViewport.scale))
            container.style.setProperty('--scale-round-x', '1px')
            container.style.setProperty('--scale-round-y', '1px')

            textLayer = new TextLayer({
              textContentSource: textContent,
              container,
              viewport: layerViewport,
            })
            await textLayer.render()
            if (cancelled) return

            // Position interactive PDF links accurately in trimmed & rotated space.
            if (!ghost) {
              const positioned: PositionedLink[] = []
              for (const link of rawLinks) {
                const [vx1, vy1] = canvasViewport.convertToViewportPoint(link.rect[0], link.rect[1]) as [
                  number,
                  number,
                ]
                const [vx2, vy2] = canvasViewport.convertToViewportPoint(link.rect[2], link.rect[3]) as [
                  number,
                  number,
                ]
                const minX = Math.min(vx1, vx2)
                const maxX = Math.max(vx1, vx2)
                const minY = Math.min(vy1, vy2)
                const maxY = Math.max(vy1, vy2)
                const linkW = maxX - minX
                const linkH = maxY - minY
                if (linkW < 3 || linkH < 3) continue
                if (maxX < 0 || maxY < 0 || minX > width || minY > height) continue
                positioned.push({
                  id: link.id,
                  left: minX,
                  top: minY,
                  width: linkW,
                  height: linkH,
                  url: link.url,
                  dest: link.dest,
                  action: link.action,
                  title: link.title,
                })
              }
              setLinks(positioned)
              onRegisterTextLayer?.(pageNumber, container)
            }
          },
          priority,
          controller.signal,
        )
      } catch (error) {
        releaseScratch()
        if (cancelled) return
        if ((error as { name?: string } | null)?.name === 'RenderingCancelledException') return
        console.error('Unable to render page', pageNumber, error)
        if (!hasRenderedRef.current) setStatus('error')
      }
    }

    void run()

    return () => {
      cancelled = true
      controller.abort()
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [
    doc,
    pageNumber,
    width,
    height,
    shouldRender,
    trim,
    rotation,
    protectArtwork,
    priority,
    ghost,
    onRegisterTextLayer,
    attempt,
  ])

  const effectiveArtwork = protectArtwork && shouldRender ? artwork : false
  const visibleLinks = shouldRender && !ghost ? links : []

  const highlightBox = useMemo(() => {
    const originX = trim ? trim.x : 0
    const originY = trim ? trim.y : 0
    const spanX = trim ? trim.w : 1
    const spanY = trim ? trim.h : 1
    return (rect: { x: number; y: number; w: number; h: number }) => {
      const projected = rotateRect(rect, rotation)
      return {
        left: `${((projected.x - originX) / spanX) * 100}%`,
        top: `${((projected.y - originY) / spanY) * 100}%`,
        width: `${(projected.w / spanX) * 100}%`,
        height: `${(projected.h / spanY) * 100}%`,
      }
    }
  }, [trim, rotation])

  const handleInternalLink = async (link: PositionedLink) => {
    if (window.getSelection()?.toString()) return
    if (!onNavigateLink) return
    if (link.action) {
      switch (link.action) {
        case 'NextPage':
          onNavigateLink(Math.min(doc.numPages, pageNumber + 1))
          return
        case 'PrevPage':
          onNavigateLink(Math.max(1, pageNumber - 1))
          return
        case 'FirstPage':
          onNavigateLink(1)
          return
        case 'LastPage':
          onNavigateLink(doc.numPages)
          return
        default:
          break
      }
    }
    if (link.dest !== undefined) {
      const target = await resolveDestination(doc, link.dest)
      if (target) onNavigateLink(target)
    }
  }

  return (
    <div
      ref={wrapperRef}
      data-page={pageNumber}
      data-active={active ? 'true' : undefined}
      data-artwork={effectiveArtwork ? 'true' : undefined}
      role={ghost ? undefined : 'group'}
      aria-label={ghost ? undefined : `Trang ${pageNumber}`}
      aria-hidden={ghost ? true : undefined}
      className={cn('pdf-page shrink-0 overflow-hidden', ghost && 'pdf-page-ghost')}
      style={{ width, height }}
    >
      {shouldRender ? (
        <>
          <canvas ref={canvasRef} className="pdf-canvas" aria-hidden="true" />
          <div ref={textFrameRef} className="pdf-text-layer-frame">
            <div ref={textRef} className="pdf-text-layer" />
          </div>
          {visibleLinks.length > 0 && (
            <div className="pdf-link-layer">
              {visibleLinks.map((link) =>
                link.url ? (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={link.url}
                    aria-label={`Mở liên kết ${link.title || link.url}`}
                    className="pdf-link"
                    style={{
                      left: link.left,
                      top: link.top,
                      width: link.width,
                      height: link.height,
                    }}
                    onClick={(event) => {
                      if (window.getSelection()?.toString()) {
                        event.preventDefault()
                      }
                    }}
                  />
                ) : (
                  <button
                    key={link.id}
                    type="button"
                    title={link.title || 'Đi đến mục liên kết'}
                    aria-label={link.title || 'Đi đến mục liên kết'}
                    className="pdf-link"
                    style={{
                      left: link.left,
                      top: link.top,
                      width: link.width,
                      height: link.height,
                    }}
                    onClick={() => void handleInternalLink(link)}
                  />
                ),
              )}
            </div>
          )}
          {!ghost && highlights.length > 0 && (
            <div className="pdf-highlight-layer">
              {highlights.map((highlight) =>
                highlight.rects.map((rect, index) => (
                  <button
                    key={`${highlight.id}-${index}`}
                    type="button"
                    aria-label={`Highlight: ${highlight.text.slice(0, 60)}`}
                    className="pdf-highlight"
                    style={{
                      ...highlightBox(rect),
                      background: HIGHLIGHT_COLORS[highlight.color].color,
                    }}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => onOpenHighlight(highlight)}
                  />
                )),
              )}
            </div>
          )}
          {status === 'loading' && !ghost && (
            <div className="pdf-page-loading">
              <Spinner className="h-4 w-4 opacity-60" />
            </div>
          )}
          {status === 'error' && !ghost && (
            <div className="pdf-page-loading">
              <div className="flex flex-col items-center gap-2 px-6 text-center">
                <AlertTriangle size={18} className="text-amber-500" />
                <p className="text-[10px] leading-relaxed">Không thể hiển thị trang này.</p>
                <button
                  type="button"
                  onClick={() => {
                    hasRenderedRef.current = false
                    setAttempt((value) => value + 1)
                    setStatus('idle')
                  }}
                  className="rounded-full border border-[var(--reader-line)] px-3 py-1 text-[9.5px] font-medium"
                >
                  Thử lại
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="pdf-page-placeholder" aria-hidden="true">
          <span className="text-[9px] font-semibold tabular-nums opacity-50">{pageNumber}</span>
          <div className="w-1/2 space-y-1.5 opacity-40">
            <div className="pdf-page-placeholder-bar w-full" />
            <div className="pdf-page-placeholder-bar w-4/5" />
            <div className="pdf-page-placeholder-bar w-11/12" />
          </div>
        </div>
      )}
    </div>
  )
})

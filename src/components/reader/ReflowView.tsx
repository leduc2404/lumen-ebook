import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { AlertTriangle, Languages, Pause, Play, Sparkles, Square, Trash2 } from 'lucide-react'
import type { ViewHandle } from '@/components/reader/ScrollView'
import type { TranslationDisplayMode, TranslationJobState } from '@/lib/aiTranslator'
import { RENDER_PRIORITY, schedulePdfTask } from '@/lib/pdfScheduler'
import type { Highlight, TranslatedBlock, TranslatedPage } from '@/lib/types'
import { extractReflowPage, getFurnitureProfile, type ReflowBlock, type ReflowPage } from '@/lib/reflow'
import { buildTextRanges } from '@/lib/readerText'
import { clamp, cn } from '@/lib/utils'

interface ReflowViewProps {
  doc: PDFDocumentProxy
  numPages: number
  initialPage: number
  size: number
  leading: number
  width: number
  font: 'sans' | 'serif'
  highlights: Highlight[]
  /** Height of the floating header that overlaps the text surface. */
  topInset?: number
  /** Translated or AI-transformed pages keyed by 1-based page number. */
  translatedPages?: Map<number, TranslatedPage>
  translationDisplay?: TranslationDisplayMode
  translationLang?: string
  translationJob?: TranslationJobState | null
  onChangeTranslationDisplay?: (mode: TranslationDisplayMode) => void
  onTogglePauseTranslation?: () => void
  onCancelTranslation?: () => void
  onResumeRemainingTranslation?: () => void
  onClearTranslations?: () => void
  /** Shown when a page carries no text layer at all. */
  onOpenPageView: (page: number) => void
  onRegisterTextLayer?: (page: number, element: HTMLDivElement | null) => void
  onCurrentPage: (page: number) => void
  onInteract: () => void
}

interface HighlightRegistry {
  set: (name: string, value: unknown) => void
  delete: (name: string) => void
}

type HighlightConstructor = new (...ranges: Range[]) => unknown

const MARK_COLORS = ['amber', 'emerald', 'sky', 'rose'] as const

const PREFETCH_BEHIND = 2
const PREFETCH_AHEAD = 10
const SKELETON_BEHIND = 1
const SKELETON_AHEAD = 3

/**
 * Text mode: the PDF's own words, re-laid out as real typography.
 *
 * Includes scroll anchoring so loading pages above the viewport never shoves
 * the line you are reading off-screen, verse/poetry formatting, blank-page
 * distinction, and full search/TTS layer registration.
 */
export const ReflowView = forwardRef<ViewHandle, ReflowViewProps>(function ReflowView(
  {
    doc,
    numPages,
    initialPage,
    size,
    leading,
    width,
    font,
    highlights,
    topInset = 0,
    translatedPages,
    translationDisplay = 'original',
    translationLang,
    translationJob,
    onChangeTranslationDisplay,
    onTogglePauseTranslation,
    onCancelTranslation,
    onResumeRemainingTranslation,
    onClearTranslations,
    onOpenPageView,
    onRegisterTextLayer,
    onCurrentPage,
    onInteract,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const sectionEls = useRef(new Map<number, HTMLElement>())
  const cache = useRef(new Map<number, ReflowPage>())
  const pending = useRef(new Set<number>())
  const queue = useRef<number[]>([])
  const draining = useRef(false)
  const staged = useRef<Record<number, ReflowPage>>({})
  const commitFrame = useRef(0)
  const furniture = useRef<Awaited<ReturnType<typeof getFurnitureProfile>> | null>(null)
  const currentRef = useRef(initialPage)
  const restoredRef = useRef(false)
  const pendingJump = useRef(initialPage > 1 ? initialPage : 0)
  const anchorSnapshot = useRef<{ page: number; top: number } | null>(null)
  const [pages, setPages] = useState<Record<number, ReflowPage>>({})
  const [scans, setScans] = useState<Record<number, string>>({})
  const scanCache = useRef(new Map<number, string>())
  const [focus, setFocus] = useState(initialPage)

  const indices = useMemo(
    () => Array.from({ length: numPages }, (_, index) => index + 1),
    [numPages],
  )

  const renderScan = useCallback(
    async (pageNumber: number, targetWidth: number) => {
      const cached = scanCache.current.get(pageNumber)
      if (cached) {
        setScans((previous) => ({ ...previous, [pageNumber]: cached }))
        return
      }
      try {
        await schedulePdfTask(async () => {
          const page = await doc.getPage(pageNumber)
          const canvas = document.createElement('canvas')
          try {
            const base = page.getViewport({ scale: 1 })
            const ratio = Math.min(1.6, Math.max(1, targetWidth / base.width))
            canvas.width = Math.max(1, Math.floor(base.width * ratio))
            canvas.height = Math.max(1, Math.floor(base.height * ratio))
            await page.render({
              canvas,
              viewport: base,
              intent: 'display',
              background: '#ffffff',
              transform: [ratio, 0, 0, ratio, 0, 0],
            }).promise
            const url = await new Promise<string | null>((resolve) => {
              canvas.toBlob(
                (blob) => resolve(blob ? URL.createObjectURL(blob) : null),
                'image/jpeg',
                0.82,
              )
            })
            if (!url) return
            scanCache.current.set(pageNumber, url)
            setScans((previous) => ({ ...previous, [pageNumber]: url }))
          } finally {
            canvas.width = 1
            canvas.height = 1
            page.cleanup()
          }
        }, RENDER_PRIORITY.PREFETCH)
      } catch {
        // A page that cannot be drawn keeps the "no text" notice instead.
      }
    },
    [doc],
  )

  /** Capture current reading anchor right before committing newly extracted pages. */
  const commit = useCallback((pageNumber: number, result: ReflowPage) => {
    staged.current[pageNumber] = result
    if (commitFrame.current) return
    commitFrame.current = window.requestAnimationFrame(() => {
      commitFrame.current = 0
      const batch = staged.current
      staged.current = {}

      const root = scrollRef.current
      const anchorPage = currentRef.current
      const anchorEl = sectionEls.current.get(anchorPage)
      if (root && anchorEl && !pendingJump.current) {
        anchorSnapshot.current = {
          page: anchorPage,
          top: anchorEl.getBoundingClientRect().top,
        }
      }

      setPages((previous) => ({ ...previous, ...batch }))
    })
  }, [])

  // Compensate scrollTop whenever a page above the reading position changed height.
  useLayoutEffect(() => {
    const snap = anchorSnapshot.current
    anchorSnapshot.current = null
    if (!snap || pendingJump.current) return
    const root = scrollRef.current
    const anchorEl = sectionEls.current.get(snap.page)
    if (!root || !anchorEl) return
    const delta = anchorEl.getBoundingClientRect().top - snap.top
    if (Math.abs(delta) > 1) {
      root.scrollTop += delta
    }
  }, [pages])

  useEffect(() => {
    const urls = scanCache.current
    const els = sectionEls.current
    return () => {
      if (commitFrame.current) window.cancelAnimationFrame(commitFrame.current)
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
      els.forEach((_, page) => onRegisterTextLayer?.(page, null))
    }
  }, [onRegisterTextLayer])

  useEffect(() => {
    void getFurnitureProfile(doc).then((profile) => {
      furniture.current = profile
    })
  }, [doc])

  const drain = useCallback(async () => {
    if (draining.current) return
    draining.current = true
    try {
      while (queue.current.length > 0) {
        const pageNumber = queue.current.shift()
        if (pageNumber === undefined) break
        const cached = cache.current.get(pageNumber)
        if (cached) {
          commit(pageNumber, cached)
          pending.current.delete(pageNumber)
          continue
        }
        try {
          const page = await doc.getPage(pageNumber)
          furniture.current ??= await getFurnitureProfile(doc)
          const result = await extractReflowPage(doc, page, pageNumber, furniture.current)
          page.cleanup()
          cache.current.set(pageNumber, result)
          commit(pageNumber, result)
          if (result.blocks.length === 0 && result.hasImage) {
            void renderScan(pageNumber, width)
          }
        } catch {
          const fallback: ReflowPage = { page: pageNumber, blocks: [], words: 0, hasImage: false }
          cache.current.set(pageNumber, fallback)
          commit(pageNumber, fallback)
        } finally {
          pending.current.delete(pageNumber)
        }
      }
    } finally {
      draining.current = false
    }
  }, [commit, doc, renderScan, width])

  const requestPage = useCallback(
    (pageNumber: number) => {
      if (pageNumber < 1 || pageNumber > numPages) return
      if (cache.current.has(pageNumber) || pending.current.has(pageNumber)) return
      pending.current.add(pageNumber)
      queue.current.push(pageNumber)
      void drain()
    },
    [drain, numPages],
  )

  useEffect(() => {
    requestPage(focus)
    for (let step = 1; step <= PREFETCH_AHEAD; step += 1) {
      requestPage(focus + step)
      if (step <= PREFETCH_BEHIND) requestPage(focus - step)
    }
  }, [focus, requestPage])

  const scrollToSection = useCallback(
    (target: number, behavior: ScrollBehavior = 'auto') => {
      const root = scrollRef.current
      const element = sectionEls.current.get(target)
      if (!root || !element) return
      const top =
        element.getBoundingClientRect().top -
        root.getBoundingClientRect().top +
        root.scrollTop -
        24 -
        topInset
      root.scrollTo({ top: Math.max(0, top), behavior })
    },
    [topInset],
  )

  const goToPage = useCallback(
    (page: number, behavior: ScrollBehavior = 'smooth') => {
      const target = clamp(Math.round(page), 1, numPages)
      if (!cache.current.has(target)) {
        pendingJump.current = target
      }
      scrollToSection(target, behavior)
      currentRef.current = target
      setFocus(target)
      onCurrentPage(target)
      requestPage(target)
    },
    [numPages, onCurrentPage, requestPage, scrollToSection],
  )

  useImperativeHandle(ref, () => ({ goToPage }), [goToPage])

  const updateCurrentPage = useCallback(() => {
    const root = scrollRef.current
    if (!root || sectionEls.current.size === 0) return
    const anchor = root.getBoundingClientRect().top + Math.min(180, root.clientHeight * 0.35)
    let low = 1
    let high = numPages
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      const element = sectionEls.current.get(mid)
      if (!element) break
      if (element.getBoundingClientRect().bottom >= anchor) high = mid
      else low = mid + 1
    }
    if (low !== currentRef.current) {
      currentRef.current = low
      setFocus(low)
      onCurrentPage(low)
    }
  }, [numPages, onCurrentPage])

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

  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    requestPage(initialPage)
    if (initialPage <= 1) return
    const frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => scrollToSection(initialPage, 'auto'))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [initialPage, requestPage, scrollToSection])

  // Re-anchor once a jumped-to page finishes loading its real content.
  useEffect(() => {
    const target = pendingJump.current
    if (!target || !pages[target]) return
    pendingJump.current = 0
    const frame = window.requestAnimationFrame(() => scrollToSection(target, 'auto'))
    return () => window.cancelAnimationFrame(frame)
  }, [pages, scrollToSection])

  // Register loaded reflow sections with Reader so search & live TTS highlight them.
  useEffect(() => {
    if (!onRegisterTextLayer) return
    for (const key of Object.keys(pages)) {
      const pageNumber = Number(key)
      const el = sectionEls.current.get(pageNumber)
      if (el) onRegisterTextLayer(pageNumber, el as unknown as HTMLDivElement)
    }
  }, [pages, onRegisterTextLayer])

  // Paint stored highlights as text marks.
  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
    const HighlightClass = (window as unknown as { Highlight?: HighlightConstructor }).Highlight
    if (!registry || !HighlightClass) return

    for (const color of MARK_COLORS) {
      const ranges: Range[] = []
      const colorHighlights = highlights.filter((item) => item.color === color)
      for (const highlight of colorHighlights) {
        const element = sectionEls.current.get(highlight.page)
        if (!element) continue
        const found = buildTextRanges(element, highlight.text.slice(0, 160), 2)
        ranges.push(...found)
      }
      registry.set(`lumen-mark-${color}`, new HighlightClass(...ranges))
    }

    return () => {
      for (const color of MARK_COLORS) registry.delete(`lumen-mark-${color}`)
    }
  }, [highlights, pages])

  const typographyStyle = {
    maxWidth: `${width}px`,
    fontSize: `${size}px`,
    lineHeight: leading,
    fontFamily:
      font === 'serif'
        ? "'Noto Serif', ui-serif, Georgia, 'Times New Roman', serif"
        : "'Be Vietnam Pro', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  } as const

  const hasTranslations = Boolean(translatedPages && translatedPages.size > 0)
  const showTranslationBar = hasTranslations || Boolean(translationJob)

  return (
    <div ref={scrollRef} className="reader-scroll h-full">
      <div className="reflow-surface mx-auto w-full px-4 pb-[calc(var(--chrome-bottom,0px)+2rem)] pt-[calc(var(--chrome-top,0px)+1.5rem)] md:px-8">
        {showTranslationBar && (
          <div className="reflow-translation-bar mx-auto mb-5" style={{ maxWidth: `${width}px` }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text">
                  {translationJob?.running ? (
                    <Sparkles size={13} className="animate-pulse" />
                  ) : (
                    <Languages size={13} />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate text-[11.5px] font-semibold">
                      {translationJob?.running
                        ? translationJob.paused
                          ? `Đang tạm dừng dịch · ${translationJob.done}/${translationJob.total} trang`
                          : `Đang dịch trang ${translationJob.activePage ?? ''} (${translationJob.done}/${translationJob.total}) → ${translationJob.targetLang}`
                        : `Bản dịch AI · ${translationLang || 'Tiếng Việt'} (${translatedPages?.size ?? 0}/${numPages} trang)`}
                    </p>
                    {!translationJob?.running &&
                      hasTranslations &&
                      (translatedPages?.size ?? 0) >= numPages && (
                        <span className="hidden shrink-0 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-px text-[9px] font-semibold text-emerald-700 sm:inline dark:text-emerald-300">
                          Hoàn tất 100%
                        </span>
                      )}
                  </div>
                  {translationJob?.error && (
                    <p className="truncate text-[9.5px] text-amber-600 dark:text-amber-400">
                      {translationJob.error}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {onChangeTranslationDisplay && (
                  <div className="flex items-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-hover)] p-0.5 text-[10px] font-medium">
                    {(
                      [
                        { id: 'translated', label: 'Bản dịch' },
                        { id: 'bilingual', label: 'Song ngữ' },
                        { id: 'original', label: 'Bản gốc' },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onChangeTranslationDisplay(item.id)}
                        className={cn(
                          'rounded-full px-2.5 py-1 transition-colors',
                          translationDisplay === item.id
                            ? 'bg-accent text-white shadow-sm'
                            : 'reader-muted hover:text-[var(--reader-ink)]',
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}

                {translationJob?.running ? (
                  <>
                    {onTogglePauseTranslation && (
                      <button
                        type="button"
                        onClick={onTogglePauseTranslation}
                        title={translationJob.paused ? 'Tiếp tục dịch' : 'Tạm dừng'}
                        className="reader-btn h-7 w-7 border border-[var(--reader-line)]"
                      >
                        {translationJob.paused ? <Play size={12} /> : <Pause size={12} />}
                      </button>
                    )}
                    {onCancelTranslation && (
                      <button
                        type="button"
                        onClick={onCancelTranslation}
                        title="Dừng dịch"
                        className="reader-btn h-7 w-7 border border-[var(--reader-line)]"
                      >
                        <Square size={11} />
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {hasTranslations &&
                      (translatedPages?.size ?? 0) < numPages &&
                      onResumeRemainingTranslation && (
                        <button
                          type="button"
                          onClick={onResumeRemainingTranslation}
                          className="rounded-full border border-[var(--reader-line)] px-2.5 py-1 text-[10px] font-medium transition-colors hover:bg-[var(--reader-hover)]"
                        >
                          Dịch nốt {numPages - (translatedPages?.size ?? 0)} trang
                        </button>
                      )}
                    {hasTranslations && onClearTranslations && (
                      <button
                        type="button"
                        onClick={onClearTranslations}
                        title="Xoá bản dịch & về bản gốc"
                        className="reader-btn h-7 w-7 border border-[var(--reader-line)] opacity-75 hover:opacity-100"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {translationJob?.running && (
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-[var(--reader-hover)]">
                <div
                  className="h-full rounded-full accent-gradient transition-[width] duration-300"
                  style={{
                    width: `${Math.max(4, (translationJob.done / Math.max(1, translationJob.total)) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

        <div className="reflow-body mx-auto" style={typographyStyle}>
          {indices.map((pageNumber) => {
            const data = pages[pageNumber]
            const translated = translatedPages?.get(pageNumber)
            const isTranslatingNow =
              Boolean(translationJob?.running) && translationJob?.activePage === pageNumber
            const useTranslated =
              translationDisplay === 'translated' && Boolean(translated && translated.blocks.length > 0)
            const useBilingual =
              translationDisplay === 'bilingual' && Boolean(translated && translated.blocks.length > 0)
            const loading =
              !data &&
              pageNumber >= focus - SKELETON_BEHIND &&
              pageNumber <= focus + SKELETON_AHEAD
            return (
              <section
                key={pageNumber}
                data-page={pageNumber}
                ref={(element) => {
                  if (element) sectionEls.current.set(pageNumber, element)
                  else sectionEls.current.delete(pageNumber)
                }}
                className="reflow-page"
              >
                <span className="reflow-page-mark" aria-hidden="true">
                  {pageNumber}
                  {useTranslated && <span className="reflow-translated-dot" title="Đã dịch bởi AI" />}
                </span>
                {isTranslatingNow && (
                  <p className="reflow-page-translating">
                    <Sparkles size={11} className="animate-pulse" />
                    Đang dịch trang {pageNumber}…
                  </p>
                )}
                {data ? (
                  data.blocks.length > 0 ? (
                    useBilingual && translated ? (
                      data.blocks.map((block, index) => {
                        const pair = translated.blocks[index]
                        return (
                          <div key={index} className="reflow-bilingual-pair">
                            <div className="reflow-bilingual-orig">{renderReflowBlock(block, `o-${index}`)}</div>
                            {pair && (
                              <div className="reflow-bilingual-trans">
                                {renderReflowBlock(pair, `t-${index}`)}
                              </div>
                            )}
                          </div>
                        )
                      })
                    ) : (
                      (useTranslated && translated ? translated.blocks : data.blocks).map(
                        (block, index) => renderReflowBlock(block, index),
                      )
                    )
                  ) : !data.hasImage ? (
                    <div className="reflow-blank">
                      <span>Trang {pageNumber} · Trang trống</span>
                      <button type="button" onClick={() => onOpenPageView(pageNumber)}>
                        Xem trang gốc
                      </button>
                    </div>
                  ) : scans[pageNumber] ? (
                    <figure className="reflow-scan">
                      <img src={scans[pageNumber]} alt={`Trang ${pageNumber}`} loading="lazy" />
                      <figcaption>
                        Trang {pageNumber} là trang ảnh.{' '}
                        <button type="button" onClick={() => onOpenPageView(pageNumber)}>
                          Xem trang gốc
                        </button>
                      </figcaption>
                    </figure>
                  ) : (
                    <div className="reflow-empty">
                      <AlertTriangle size={16} />
                      <p>Trang {pageNumber} không có lớp văn bản — đây là trang ảnh quét.</p>
                      <button type="button" onClick={() => onOpenPageView(pageNumber)}>
                        Xem dạng trang gốc
                      </button>
                    </div>
                  )
                ) : loading ? (
                  <div className="reflow-skeleton" aria-hidden="true">
                    <span style={{ width: '92%' }} />
                    <span style={{ width: '100%' }} />
                    <span style={{ width: '86%' }} />
                    <span style={{ width: '96%' }} />
                    <span style={{ width: '64%' }} />
                  </div>
                ) : (
                  <div className="reflow-idle" aria-hidden="true" />
                )}
                {pageNumber < numPages && <div className="reflow-divider" aria-hidden="true" />}
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
})

function renderReflowBlock(block: ReflowBlock | TranslatedBlock, key: string | number) {
  if (block.type === 'heading') {
    const Tag = `h${Math.min(3, block.level ?? 2)}` as 'h1' | 'h2' | 'h3'
    return (
      <Tag key={key} className="reflow-heading" data-level={block.level ?? 2}>
        {block.text}
      </Tag>
    )
  }
  if (block.type === 'list') {
    return (
      <p key={key} className="reflow-list">
        <span className="reflow-bullet" aria-hidden="true" />
        {block.text}
      </p>
    )
  }
  if (block.type === 'quote') {
    return (
      <blockquote key={key} className="reflow-quote">
        {block.text}
      </blockquote>
    )
  }
  if (block.type === 'verse') {
    return (
      <div key={key} className="reflow-verse">
        {block.text.split('\n').map((line, lineIndex) => (
          <p key={lineIndex}>{line}</p>
        ))}
      </div>
    )
  }
  if (block.type === 'caption') {
    return (
      <p key={key} className="reflow-caption">
        {block.text}
      </p>
    )
  }
  if (block.type === 'table') {
    return (
      <div key={key} className="reflow-table" role="table">
        {block.text.split('\n').map((row, rowIndex) => (
          <p key={rowIndex} role="row">
            {row}
          </p>
        ))}
      </div>
    )
  }
  if (block.type === 'figure') {
    return (
      <p key={key} className="reflow-figure">
        {block.text}
      </p>
    )
  }
  return (
    <p key={key} className="reflow-paragraph">
      {block.text}
    </p>
  )
}

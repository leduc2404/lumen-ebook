import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import {
  Bookmark as BookmarkIcon,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  Highlighter,
  LayoutGrid,
  List,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { AiPanelTab } from '@/components/reader/AiPanelTab'
import { Button, IconButton, Spinner } from '@/components/ui/Button'
import type { PdfAgentContext } from '@/lib/aiPdfAgent'
import type { TranslationDisplayMode, TranslationJobState } from '@/lib/aiTranslator'
import { RENDER_PRIORITY, schedulePdfTask } from '@/lib/pdfScheduler'
import type { Bookmark, DocumentInsight, Highlight, SearchHit, TocItem } from '@/lib/types'
import { cn, formatNumber, HIGHLIGHT_COLORS, relativeTime } from '@/lib/utils'
import { findVietnameseMatches } from '@/lib/vietnameseSearch'

export type ReaderTab = 'toc' | 'pages' | 'search' | 'marks' | 'notes' | 'ai'

interface ReaderPanelProps {
  open: boolean
  tab: ReaderTab
  onTabChange: (tab: ReaderTab) => void
  onClose: () => void
  bookId: string
  doc: PDFDocumentProxy
  numPages: number
  currentPage: number
  onJumpPage: (page: number) => void
  toc: TocItem[] | null
  tocInferred: boolean
  insight: DocumentInsight | null
  bookmarks: Bookmark[]
  currentBookmark: Bookmark | undefined
  onToggleBookmark: (page?: number) => void
  onDeleteBookmark: (bookmark: Bookmark) => void
  highlights: Highlight[]
  onOpenHighlight: (highlight: Highlight) => void
  onDeleteHighlight: (highlight: Highlight) => void
  searchQuery: string
  onSearchQueryChange: (value: string) => void
  onSearch: () => void
  searchHits: SearchHit[]
  searching: boolean
  searchProgress: number
  activeHit: { page: number; index: number } | null
  onSelectHit: (hit: SearchHit) => void
  onStepHit: (direction: 1 | -1) => void
  agentContext: PdfAgentContext
  attachedSelection: { page: number; text: string } | null
  onClearAttachedSelection: () => void
  onConversationChanged?: () => void
  onSwitchToReflow: () => void
  translationLang: string
  onTranslationLangChange: (lang: string) => void
  translatedCount: number
  translationDisplay: TranslationDisplayMode
  translationJob: TranslationJobState | null
  onTranslatePage: () => void
  onTranslateBook: () => void
  onTogglePauseTranslation: () => void
  onCancelTranslation: () => void
  onClearTranslations: () => void
}

const TABS: { id: ReaderTab; label: string; icon: typeof List }[] = [
  { id: 'toc', label: 'Mục lục', icon: List },
  { id: 'pages', label: 'Trang', icon: LayoutGrid },
  { id: 'search', label: 'Tìm', icon: Search },
  { id: 'marks', label: 'Dấu trang', icon: BookmarkIcon },
  { id: 'notes', label: 'Ghi chú', icon: Highlighter },
  { id: 'ai', label: 'AI', icon: Sparkles },
]

export function ReaderPanel({
  open,
  tab,
  onTabChange,
  onClose,
  bookId,
  doc,
  numPages,
  currentPage,
  onJumpPage,
  toc,
  tocInferred,
  insight,
  bookmarks,
  currentBookmark,
  onToggleBookmark,
  onDeleteBookmark,
  highlights,
  onOpenHighlight,
  onDeleteHighlight,
  searchQuery,
  onSearchQueryChange,
  onSearch,
  searchHits,
  searching,
  searchProgress,
  activeHit,
  onSelectHit,
  onStepHit,
  agentContext,
  attachedSelection,
  onClearAttachedSelection,
  onConversationChanged,
  onSwitchToReflow,
  translationLang,
  onTranslationLangChange,
  translatedCount,
  translationDisplay,
  translationJob,
  onTranslatePage,
  onTranslateBook,
  onTogglePauseTranslation,
  onCancelTranslation,
  onClearTranslations,
}: ReaderPanelProps) {
  const counts: Record<ReaderTab, number | null> = {
    toc: toc?.length ?? null,
    pages: numPages,
    search: searchHits.length || null,
    marks: bookmarks.length || null,
    notes: highlights.length || null,
    ai: translatedCount > 0 ? translatedCount : null,
  }

  return (
    <>
      {open && (
        <div
          className="absolute inset-0 z-40 bg-black/30 backdrop-blur-[2px] animate-fade md:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        className={cn(
          'reader-panel absolute inset-y-0 right-0 z-50 flex w-[90vw] flex-col border-l pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-[transform,max-width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
          tab === 'ai' ? 'max-w-[440px]' : 'max-w-[380px]',
          open ? 'translate-x-0' : 'pointer-events-none translate-x-full',
        )}
        aria-label="Bảng điều hướng sách"
        aria-hidden={!open}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--reader-line)] px-4 py-3.5">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] reader-muted">
              Khám phá
            </p>
            <p className="mt-0.5 truncate font-display text-[14.5px] font-semibold">
              Trang {formatNumber(currentPage)} / {formatNumber(numPages)}
            </p>
          </div>
          <IconButton
            label="Đóng bảng điều hướng"
            size="sm"
            onClick={onClose}
            className="reader-btn"
          >
            <X size={16} />
          </IconButton>
        </div>

        <div className="no-scrollbar flex shrink-0 border-b border-[var(--reader-line)]">
          {TABS.map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            const count = counts[item.id]
            return (
              <button
                key={item.id}
                type="button"
                data-active={active}
                onClick={() => onTabChange(item.id)}
                className="reader-tab relative flex flex-1 flex-col items-center gap-1 py-2.5 transition-colors hover:text-[var(--reader-ink)]"
              >
                <span className="relative">
                  <Icon size={14.5} strokeWidth={active ? 2.2 : 1.75} />
                  {count !== null && count > 0 && (
                    <span className="absolute -right-3 -top-1.5 rounded-full bg-accent px-1 py-px text-[7.5px] font-semibold leading-tight text-white">
                      {count > 99 ? '99+' : count}
                    </span>
                  )}
                </span>
                <span className="text-[9.5px] font-medium">{item.label}</span>
              </button>
            )
          })}
        </div>

        <div
          className={cn(
            'min-h-0 flex-1',
            tab === 'ai' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto overscroll-contain',
          )}
        >
          {open && tab === 'toc' && (
            <TocTab
              toc={toc}
              inferred={tocInferred}
              currentPage={currentPage}
              onJump={onJumpPage}
              onShowPages={() => onTabChange('pages')}
            />
          )}
          {open && tab === 'pages' && (
            <PagesTab
              doc={doc}
              numPages={numPages}
              currentPage={currentPage}
              onJump={onJumpPage}
            />
          )}
          {open && tab === 'search' && (
            <SearchTab
              query={searchQuery}
              onQueryChange={onSearchQueryChange}
              onSubmit={onSearch}
              hits={searchHits}
              searching={searching}
              progress={searchProgress}
              numPages={numPages}
              activeHit={activeHit}
              onSelect={onSelectHit}
              onStep={onStepHit}
              insight={insight}
            />
          )}
          {open && tab === 'marks' && (
            <MarksTab
              bookmarks={bookmarks}
              currentPage={currentPage}
              currentBookmark={currentBookmark}
              onToggle={() => onToggleBookmark()}
              onJump={onJumpPage}
              onDelete={onDeleteBookmark}
            />
          )}
          {open && tab === 'notes' && (
            <NotesTab
              bookTitle={agentContext.book.title}
              bookAuthor={agentContext.book.author}
              highlights={highlights}
              onOpen={onOpenHighlight}
              onJump={onJumpPage}
              onDelete={onDeleteHighlight}
            />
          )}
          {open && tab === 'ai' && (
            <AiPanelTab
              bookId={bookId}
              numPages={numPages}
              currentPage={currentPage}
              agentContext={agentContext}
              attachedSelection={attachedSelection}
              onClearAttachedSelection={onClearAttachedSelection}
              onConversationChanged={onConversationChanged}
              onJumpPage={onJumpPage}
              onSwitchToReflow={onSwitchToReflow}
              translationLang={translationLang}
              onTranslationLangChange={onTranslationLangChange}
              translatedCount={translatedCount}
              translationDisplay={translationDisplay}
              translationJob={translationJob}
              onTranslatePage={onTranslatePage}
              onTranslateBook={onTranslateBook}
              onTogglePauseTranslation={onTogglePauseTranslation}
              onCancelTranslation={onCancelTranslation}
              onClearTranslations={onClearTranslations}
            />
          )}
        </div>

        {tab !== 'ai' && (
          <div className="shrink-0 border-t border-[var(--reader-line)] px-4 py-2.5">
            <p className="flex items-center gap-1.5 text-[8.5px] reader-muted">
              <Sparkles size={10} />
              {tab === 'search'
                ? 'Hỗ trợ tìm tiếng Việt có dấu lẫn không dấu'
                : tab === 'notes'
                  ? 'Ghi chú được lưu cùng sách & đồng bộ đám mây khi đăng nhập'
                  : 'Mẹo: nhấn / để tìm hoặc A để mở Trợ lý AI'}
            </p>
          </div>
        )}
      </aside>
    </>
  )
}

function TocTab({
  toc,
  inferred,
  currentPage,
  onJump,
  onShowPages,
}: {
  toc: TocItem[] | null
  inferred: boolean
  currentPage: number
  onJump: (page: number) => void
  onShowPages: () => void
}) {
  if (!toc) {
    return (
      <div className="space-y-2.5 p-4">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <div className="skeleton h-2 w-2 rounded-full" />
            <div className="skeleton h-3 flex-1 rounded-full" />
          </div>
        ))}
      </div>
    )
  }

  if (toc.length === 0) {
    return (
      <EmptyPanel
        icon={List}
        title="Tài liệu không có mục lục"
        text="PDF này không kèm mục lục. Bạn vẫn có thể chuyển trang nhanh bằng ảnh thu nhỏ."
      >
        <Button variant="secondary" size="sm" onClick={onShowPages} className="mt-1">
          Xem danh sách trang
        </Button>
      </EmptyPanel>
    )
  }

  return (
    <div className="py-2">
      {inferred && (
        <p className="mx-3 mb-2 flex items-start gap-1.5 rounded-xl bg-[var(--reader-hover)] px-2.5 py-2 text-[9px] leading-relaxed reader-muted">
          <Sparkles size={10} className="mt-0.5 shrink-0" />
          Tài liệu không kèm mục lục — danh sách này được Lumen dựng lại từ cỡ chữ và bố cục.
        </p>
      )}
      {toc.map((item) => (
        <TocNode key={item.id} item={item} currentPage={currentPage} onJump={onJump} />
      ))}
    </div>
  )
}

function TocNode({
  item,
  currentPage,
  onJump,
}: {
  item: TocItem
  currentPage: number
  onJump: (page: number) => void
}) {
  const active = item.page === currentPage
  return (
    <div>
      <button
        type="button"
        disabled={!item.page}
        onClick={() => item.page && onJump(item.page)}
        className={cn(
          'flex w-full items-start gap-2 py-2 pr-3 text-left transition-colors',
          item.page ? 'hover:bg-[var(--reader-hover)]' : 'cursor-default opacity-55',
          active && 'bg-[var(--reader-active)]',
        )}
        style={{ paddingLeft: 14 + Math.min(item.depth, 5) * 13 }}
      >
        <span
          className={cn(
            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[8px] font-semibold tabular-nums',
            active ? 'bg-accent text-white' : 'bg-[var(--reader-hover)] reader-muted',
          )}
        >
          {item.page ? item.page : '·'}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 text-[11px] leading-snug',
            active ? 'font-semibold text-accent-text' : 'text-[var(--reader-ink)]',
          )}
        >
          {item.title}
        </span>
        <ChevronRight size={11} className="mt-1 shrink-0 opacity-30" />
      </button>
      {item.children.map((child) => (
        <TocNode key={child.id} item={child} currentPage={currentPage} onJump={onJump} />
      ))}
    </div>
  )
}

function PagesTab({
  doc,
  numPages,
  currentPage,
  onJump,
}: {
  doc: PDFDocumentProxy
  numPages: number
  currentPage: number
  onJump: (page: number) => void
}) {
  return (
    <div className="grid grid-cols-2 gap-3 p-3">
      {Array.from({ length: numPages }, (_, index) => {
        const page = index + 1
        return (
          <PageThumbnail
            key={page}
            doc={doc}
            pageNumber={page}
            active={page === currentPage}
            onSelect={() => onJump(page)}
          />
        )
      })}
    </div>
  )
}

function PageThumbnail({
  doc,
  pageNumber,
  active,
  onSelect,
}: {
  doc: PDFDocumentProxy
  pageNumber: number
  active: boolean
  onSelect: () => void
}) {
  const holderRef = useRef<HTMLButtonElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pageProxyRef = useRef<PDFPageProxy | null>(null)
  const [visible, setVisible] = useState(false)
  const [aspect, setAspect] = useState(0.71)

  useEffect(() => {
    const element = holderRef.current
    if (!element) return
    const observer = new IntersectionObserver(
      (entries) => {
        const isInView = entries.some((entry) => entry.isIntersecting)
        setVisible(isInView)
      },
      { rootMargin: '420px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Release canvas memory when thumbnail scrolls out of view.
  useEffect(() => {
    if (visible) return
    const canvas = canvasRef.current
    if (canvas) {
      canvas.width = 1
      canvas.height = 1
    }
    pageProxyRef.current?.cleanup()
    pageProxyRef.current = null
  }, [visible])

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    let cancelled = false
    let task: RenderTask | null = null

    const render = async () => {
      try {
        await schedulePdfTask(
          async () => {
            if (cancelled) return
            const page = await doc.getPage(pageNumber)
            const canvas = canvasRef.current
            if (!canvas || cancelled) return
            pageProxyRef.current = page
            const base = page.getViewport({ scale: 1 })
            setAspect(base.width / base.height)
            const scale = 150 / base.width
            const viewport = page.getViewport({ scale })
            const ratio = 1.5
            canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
            canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
            canvas.style.width = '100%'
            canvas.style.height = 'auto'
            task = page.render({
              canvas,
              viewport,
              background: '#ffffff',
              transform: [ratio, 0, 0, ratio, 0, 0],
            })
            await task.promise
          },
          RENDER_PRIORITY.THUMBNAIL,
          controller.signal,
        )
      } catch (error) {
        if ((error as { name?: string } | null)?.name !== 'RenderingCancelledException') {
          console.error('Unable to render thumbnail', pageNumber, error)
        }
      }
    }

    void render()
    return () => {
      cancelled = true
      controller.abort()
      task?.cancel()
    }
  }, [doc, pageNumber, visible])

  return (
    <button
      ref={holderRef}
      type="button"
      onClick={onSelect}
      aria-label={`Mở trang ${pageNumber}`}
      aria-current={active ? 'page' : undefined}
      className="group text-left"
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-lg border bg-white shadow-[0_8px_20px_-16px_rgba(0,0,0,0.45)] transition-all',
          active
            ? 'border-accent ring-2 ring-accent/25'
            : 'border-black/10 group-hover:border-accent/40 dark:border-white/15',
        )}
        style={{ aspectRatio: `${aspect}` }}
      >
        <canvas ref={canvasRef} className="block h-auto w-full" aria-hidden="true" />
        <span className="absolute bottom-1 right-1 rounded-full bg-black/55 px-1.5 py-0.5 text-[8px] font-semibold tabular-nums text-white backdrop-blur">
          {pageNumber}
        </span>
      </div>
      <p
        className={cn(
          'mt-1.5 truncate px-0.5 text-[9px]',
          active ? 'font-semibold text-accent-text' : 'reader-muted',
        )}
      >
        Trang {formatNumber(pageNumber)}
      </p>
    </button>
  )
}

function SearchTab({
  query,
  onQueryChange,
  onSubmit,
  hits,
  searching,
  progress,
  numPages,
  activeHit,
  onSelect,
  onStep,
  insight,
}: {
  query: string
  onQueryChange: (value: string) => void
  onSubmit: () => void
  hits: SearchHit[]
  searching: boolean
  progress: number
  numPages: number
  activeHit: { page: number; index: number } | null
  onSelect: (hit: SearchHit) => void
  onStep: (direction: 1 | -1) => void
  insight: DocumentInsight | null
}) {
  const activePos = activeHit
    ? hits.findIndex((h) => h.page === activeHit.page && h.index === activeHit.index)
    : -1

  return (
    <div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}
        className="sticky top-0 z-10 border-b border-[var(--reader-line)] bg-[var(--reader-panel-solid)] p-3 backdrop-blur"
      >
        <div className="flex items-center gap-2">
          <label className="reader-input flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full px-3">
            <Search size={14} className="shrink-0 opacity-60" />
            <input
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="Tìm từ hoặc cụm từ…"
              autoFocus
              className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none placeholder:opacity-60"
              aria-label="Tìm kiếm trong tài liệu"
            />
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={!query.trim() || searching}
            className="h-10 w-10 shrink-0 p-0"
            aria-label="Bắt đầu tìm kiếm"
          >
            {searching ? <Spinner className="h-4 w-4 text-white" /> : <Search size={15} />}
          </Button>
        </div>

        {searching ? (
          <div className="mt-2.5">
            <div className="h-1 overflow-hidden rounded-full bg-[var(--reader-hover)]">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${Math.max(4, (progress / Math.max(1, numPages)) * 100)}%` }}
              />
            </div>
            <p className="mt-1.5 text-[9px] reader-muted">
              Đang tìm… {formatNumber(progress)} / {formatNumber(numPages)} trang
            </p>
          </div>
        ) : (
          hits.length > 0 && (
            <div className="mt-2 flex items-center justify-between gap-2">
              <p className="truncate text-[9px] reader-muted">
                {activePos >= 0 ? `${formatNumber(activePos + 1)} / ` : ''}
                {formatNumber(hits.length)} kết quả cho “{query.trim()}”
              </p>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onStep(-1)}
                  aria-label="Kết quả trước"
                  className="reader-btn h-6 w-6"
                >
                  <ChevronUp size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => onStep(1)}
                  aria-label="Kết quả tiếp theo"
                  className="reader-btn h-6 w-6"
                >
                  <ChevronDown size={13} />
                </button>
              </div>
            </div>
          )
        )}
      </form>

      {!searching && hits.length === 0 ? (
        <EmptyPanel
          icon={Search}
          title={
            insight?.kind === 'scanned'
              ? 'Tài liệu chưa có văn bản'
              : query.trim()
                ? 'Không tìm thấy kết quả'
                : 'Tìm trong toàn bộ cuốn sách'
          }
          text={
            insight?.kind === 'scanned'
              ? 'Đây là PDF dạng ảnh quét nên không có lớp chữ để tìm kiếm. Bạn vẫn có thể chuyển trang bằng thanh trượt, mục lục hoặc xem trước thu nhỏ.'
              : query.trim()
                ? 'Thử một từ khoá ngắn hơn, hoặc gõ không dấu để mở rộng kết quả.'
                : `Nhập từ khoá và nhấn Enter. Lumen sẽ quét văn bản sạch của ${formatNumber(
                    numPages,
                  )} trang và đưa bạn đến đúng vị trí.`
          }
        />
      ) : (
        <div className="divide-y divide-[var(--reader-line)]">
          {hits.map((hit, index) => {
            const active = activeHit?.page === hit.page && activeHit.index === hit.index
            return (
              <button
                key={`${hit.page}-${hit.index}-${index}`}
                type="button"
                onClick={() => onSelect(hit)}
                className={cn(
                  'block w-full px-3.5 py-3 text-left transition-colors hover:bg-[var(--reader-hover)]',
                  active && 'bg-[var(--reader-active)]',
                )}
              >
                <span
                  className={cn(
                    'inline-flex items-center rounded-full px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider',
                    active ? 'bg-accent text-white' : 'bg-[var(--reader-hover)] reader-muted',
                  )}
                >
                  Trang {hit.page}
                </span>
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--reader-ink)]">
                  <Snippet text={hit.snippet} query={query} />
                </p>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Snippet({ text, query }: { text: string; query: string }) {
  const matches = findVietnameseMatches(text, query, 4)
  if (matches.length === 0) return <>{text}</>

  const parts: ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]
    if (match.start < cursor) continue
    if (match.start > cursor) {
      parts.push(<span key={`t-${i}`}>{text.slice(cursor, match.start)}</span>)
    }
    parts.push(
      <mark
        key={`m-${i}`}
        className="rounded-[2px] bg-amber-300/60 px-0.5 text-ink dark:bg-amber-400/35 dark:text-ink"
      >
        {text.slice(match.start, match.start + match.length)}
      </mark>,
    )
    cursor = match.start + match.length
  }
  if (cursor < text.length) parts.push(<span key="tail">{text.slice(cursor)}</span>)
  return <>{parts}</>
}

function MarksTab({
  bookmarks,
  currentPage,
  currentBookmark,
  onToggle,
  onJump,
  onDelete,
}: {
  bookmarks: Bookmark[]
  currentPage: number
  currentBookmark: Bookmark | undefined
  onToggle: () => void
  onJump: (page: number) => void
  onDelete: (bookmark: Bookmark) => void
}) {
  return (
    <div>
      <div className="border-b border-[var(--reader-line)] p-3">
        <button
          type="button"
          onClick={onToggle}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
            currentBookmark
              ? 'border-accent/35 bg-[var(--reader-active)] text-accent-text'
              : 'border-[var(--reader-line)] hover:bg-[var(--reader-hover)]',
          )}
        >
          <BookmarkIcon size={15} className={currentBookmark ? 'fill-current' : ''} />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-semibold">
              {currentBookmark ? 'Bỏ dấu trang' : 'Đánh dấu trang này'}
            </span>
            <span className="mt-0.5 block text-[9px] reader-muted">Trang {currentPage}</span>
          </span>
        </button>
      </div>

      {bookmarks.length === 0 ? (
        <EmptyPanel
          icon={BookmarkIcon}
          title="Chưa có dấu trang"
          text="Dùng nút dấu trang trên thanh công cụ hoặc nhấn B để lưu vị trí đang đọc."
        />
      ) : (
        <div className="py-1">
          {bookmarks.map((bookmark) => (
            <div
              key={bookmark.id}
              className={cn(
                'group flex items-center gap-2 px-3 py-2.5 transition-colors hover:bg-[var(--reader-hover)]',
                bookmark.page === currentPage && 'bg-[var(--reader-active)]',
              )}
            >
              <button
                type="button"
                onClick={() => onJump(bookmark.page)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--reader-hover)] text-[9px] font-semibold tabular-nums">
                  {bookmark.page}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[10.5px] font-medium">{bookmark.label}</span>
                  <span className="mt-0.5 block text-[8.5px] reader-muted">
                    {relativeTime(bookmark.createdAt)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(bookmark)}
                aria-label={`Xoá dấu trang trang ${bookmark.page}`}
                className="reader-btn h-7 w-7 shrink-0 opacity-60 hover:opacity-100"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function NotesTab({
  bookTitle,
  bookAuthor,
  highlights,
  onOpen,
  onJump,
  onDelete,
}: {
  bookTitle: string
  bookAuthor: string
  highlights: Highlight[]
  onOpen: (highlight: Highlight) => void
  onJump: (page: number) => void
  onDelete: (highlight: Highlight) => void
}) {
  const sorted = [...highlights].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)

  const handleExportNotes = () => {
    if (sorted.length === 0) return
    const lines: string[] = [
      `# Ghi chú & Highlight — ${bookTitle}`,
      '',
      `> **Tác giả:** ${bookAuthor}`,
      `> **Số đoạn đã lưu:** ${sorted.length}`,
      '',
      '---',
      '',
    ]
    for (const item of sorted) {
      lines.push(`### Trang ${item.page}`)
      lines.push(`> “${item.text}”`)
      if (item.note) {
        lines.push('', item.note)
      }
      lines.push('', '---', '')
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const safeTitle = bookTitle.replace(/[\\/:*?"<>|]+/g, '').slice(0, 48).trim() || 'Lumen'
    a.href = url
    a.download = `${safeTitle} - Ghi chu.md`
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
    toast.success(`Đã xuất ${sorted.length} ghi chú ra tệp Markdown (.md)`)
  }

  if (sorted.length === 0) {
    return (
      <EmptyPanel
        icon={Highlighter}
        title="Chưa có ghi chú"
        text="Chọn một đoạn văn trong trang để highlight hoặc thêm ghi chú. Mọi thứ được lưu cùng cuốn sách."
      />
    )
  }

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] reader-muted">
          {sorted.length} đoạn đã đánh dấu
        </span>
        <button
          type="button"
          onClick={handleExportNotes}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-2.5 py-1 text-[10px] font-medium transition-colors hover:border-accent/40 hover:text-accent-text"
        >
          <Download size={11} />
          Xuất .md
        </button>
      </div>
      {sorted.map((highlight) => (
        <div
          key={highlight.id}
          className="group relative overflow-hidden rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] py-3 pl-4 pr-3 transition-colors hover:border-accent/30"
        >
          <span
            className="absolute inset-y-2.5 left-1.5 w-[3px] rounded-full"
            style={{ background: HIGHLIGHT_COLORS[highlight.color].color }}
          />
          <button
            type="button"
            onClick={() => onOpen(highlight)}
            className="block w-full text-left"
          >
            <p className="line-clamp-3 font-serif text-[11.5px] leading-relaxed text-[var(--reader-ink)]">
              “{highlight.text}”
            </p>
            {highlight.note && (
              <p
                className="mt-2 line-clamp-3 border-l-2 pl-2.5 text-[10.5px] leading-relaxed reader-muted"
                style={{ borderColor: HIGHLIGHT_COLORS[highlight.color].soft }}
              >
                {highlight.note}
              </p>
            )}
            <p className="mt-2 flex items-center gap-1.5 text-[9.5px] reader-muted">
              <span className="font-semibold">Trang {highlight.page}</span>
              <span className="h-0.5 w-0.5 rounded-full bg-current opacity-40" />
              <span>{relativeTime(highlight.createdAt)}</span>
            </p>
          </button>
          <div className="mt-2 flex items-center gap-1 opacity-75 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={() => onJump(highlight.page)}
              className="reader-btn h-6.5 px-2.5 text-[10px] font-medium"
            >
              Đến trang
            </button>
            <button
              type="button"
              onClick={() => onDelete(highlight)}
              aria-label="Xoá highlight"
              className="reader-btn ml-auto h-6.5 w-6.5 text-red-500/80 hover:bg-red-500/10 hover:text-red-500"
            >
              <Trash2 size={11.5} />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

function EmptyPanel({
  icon: Icon,
  title,
  text,
  children,
}: {
  icon: typeof List
  title: string
  text: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--reader-hover)] reader-muted">
        <Icon size={20} />
      </span>
      <h3 className="mt-3.5 text-[12px] font-semibold">{title}</h3>
      <p className="mt-1.5 max-w-[260px] text-[9.5px] leading-relaxed reader-muted">{text}</p>
      {children && <div className="mt-4">{children}</div>}
    </div>
  )
}

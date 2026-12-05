import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import {
  AlignJustify,
  AlignLeft,
  ArrowLeft,
  Bookmark as BookmarkIcon,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  CornerUpLeft,
  Download,
  Focus,
  Highlighter,
  Languages,
  List,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  ScrollText,
  Search,
  Settings2,
  Share2,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  X,
} from 'lucide-react'
import { ShareBookModal } from '@/components/cloud/ShareBookModal'
import { AiPanelTab } from '@/components/reader/AiPanelTab'
import { SelectionAiModal } from '@/components/reader/SelectionAiModal'
import { Button, IconButton, Spinner } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import type { PdfAgentContext, SelectionAiMode } from '@/lib/aiPdfAgent'
import { useAuth } from '@/lib/authContext'
import { syncBookMetaToCloud } from '@/lib/cloudSync'
import {
  addReadingTime,
  db,
  downloadBook,
  markOpened,
  saveReadingProgress,
} from '@/lib/db'
import {
  convertFoliateToc,
  extractEbookSectionText,
} from '@/lib/ebook'
import type {
  FoliateBook,
  FoliateRelocateDetail,
  FoliateViewElement,
} from '@/lib/foliate/view.js'
import { formatBadgeMeta, bookFormat } from '@/lib/formats'
import { useMediaQuery } from '@/lib/hooks'
import {
  READER_THEMES,
  readerThemeMeta,
  usePreferences,
  type ReaderTheme,
  type ReadingFont,
} from '@/lib/preferencesContext'
import { splitIntoSentences, type SelectionPayload } from '@/lib/readerText'
import type { Book, Bookmark, Highlight, HighlightColor, SearchHit, TocItem } from '@/lib/types'
import { useAiProfiles } from '@/lib/useAiProfiles'
import { useSpeech } from '@/lib/useSpeech'
import {
  clamp,
  cn,
  copyText,
  formatNumber,
  HIGHLIGHT_COLORS,
  isEditableTarget,
  relativeTime,
  uid,
} from '@/lib/utils'
import { findVietnameseMatches } from '@/lib/vietnameseSearch'

type EbookFlowMode = 'paginated-single' | 'paginated-spread' | 'scrolled'
type EbookTab = 'toc' | 'search' | 'marks' | 'notes' | 'ai'

const EBOOK_FLOW_KEY = 'lumen.ebook.flow'
const EBOOK_ALIGN_KEY = 'lumen.ebook.align'

const HIGHLIGHT_FILL: Record<HighlightColor, string> = {
  amber: '#f5c542',
  emerald: '#34d399',
  sky: '#38bdf8',
  rose: '#fb7185',
}

function readStoredFlow(): EbookFlowMode {
  try {
    const raw = window.localStorage.getItem(EBOOK_FLOW_KEY)
    if (raw === 'paginated-single' || raw === 'paginated-spread' || raw === 'scrolled') return raw
  } catch {
    // ignore
  }
  return 'paginated-single'
}

function readStoredAlign(): 'justify' | 'left' {
  try {
    const raw = window.localStorage.getItem(EBOOK_ALIGN_KEY)
    if (raw === 'left' || raw === 'justify') return raw
  } catch {
    // ignore
  }
  return 'justify'
}

let cachedAppFontFaceCss: string | null = null

/**
 * Copies bundled @font-face declarations (Noto Serif & Be Vietnam Pro) from the
 * host document with absolute URLs so Foliate's isolated blob: iframes render
 * Vietnamese double-diacritics crisply instead of falling back to system fonts.
 */
function collectAppFontFaceCss(): string {
  if (cachedAppFontFaceCss !== null) return cachedAppFontFaceCss
  if (typeof document === 'undefined' || typeof window === 'undefined') return ''
  const rules: string[] = []
  const allowedFamilies = /noto\s+serif|be\s+vietnam\s+pro/i
  for (const sheet of Array.from(document.styleSheets)) {
    let cssRules: CSSRuleList
    try {
      cssRules = sheet.cssRules
    } catch {
      continue
    }
    const baseHref = sheet.href || window.location.href
    for (const rule of Array.from(cssRules)) {
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue
      const text = rule.cssText
      if (!allowedFamilies.test(text)) continue
      const resolved = text.replace(/url\((['"]?)([^)'"]+)\1\)/gi, (_m, _q, rawUrl: string) => {
        if (/^(data:|blob:|https?:)/i.test(rawUrl)) return `url("${rawUrl}")`
        try {
          return `url("${new URL(rawUrl, baseHref).href}")`
        } catch {
          return `url("${rawUrl}")`
        }
      })
      rules.push(resolved)
    }
  }
  cachedAppFontFaceCss = rules.join('\n')
  return cachedAppFontFaceCss
}

function buildEbookStyles(params: {
  theme: ReaderTheme
  font: ReadingFont
  size: number
  leading: number
  align: 'justify' | 'left'
  isFixedLayout: boolean
}): string {
  const meta = readerThemeMeta(params.theme)
  if (params.isFixedLayout) {
    return `
      html, body {
        background: ${meta.page} !important;
      }
    `
  }
  const fontFaceCss = collectAppFontFaceCss()
  const fontStack =
    params.font === 'serif'
      ? "'Noto Serif', 'Times New Roman', serif"
      : "'Be Vietnam Pro', 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
  const linkColor = meta.tone === 'dark' ? '#7ba7ff' : '#2b59c3'
  const quoteBg =
    meta.tone === 'dark' ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.04)'
  const borderCol =
    meta.tone === 'dark' ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.14)'

  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    ${fontFaceCss}
    html {
      color-scheme: ${meta.tone};
      background: transparent !important;
    }
    body {
      background: transparent !important;
      color: ${meta.ink} !important;
      font-family: ${fontStack} !important;
      font-size: ${params.size}px !important;
      line-height: ${params.leading} !important;
      text-rendering: optimizeLegibility;
      -webkit-font-smoothing: antialiased;
      hyphens: auto;
      word-break: break-word;
    }
    h1, h2, h3, h4, h5, h6, p, li, blockquote, dd {
      font-family: ${fontStack} !important;
    }
    p, li, blockquote, dd {
      line-height: ${params.leading} !important;
      text-align: ${params.align};
    }
    p {
      margin-top: 0.45em;
      margin-bottom: 0.65em;
    }
    ${
      meta.tone === 'dark'
        ? `
      body, p, div, span, li, td, th, h1, h2, h3, h4, h5, h6, blockquote {
        color: ${meta.ink} !important;
        background-color: transparent !important;
      }
      img, svg {
        opacity: 0.92;
      }
    `
        : ''
    }
    a, a:link, a:visited {
      color: ${linkColor} !important;
    }
    blockquote {
      border-left: 3px solid ${borderCol};
      background: ${quoteBg};
      padding: 0.6em 1em;
      margin: 1em 0;
      border-radius: 0 8px 8px 0;
    }
    img, svg, video, canvas {
      max-width: 100% !important;
      height: auto !important;
    }
    pre, code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.88em;
    }
    table {
      border-collapse: collapse;
      max-width: 100%;
    }
    ::selection {
      background: rgba(59, 91, 219, 0.28);
    }
  `
}

interface EbookSelectionState {
  cfi: string
  sectionIndex: number
  text: string
  anchorRect: { top: number; left: number; bottom: number; width: number }
}

interface EbookReaderProps {
  book: Book
  foliateBook: FoliateBook
}

export function EbookReader({ book, foliateBook }: EbookReaderProps) {
  const navigate = useNavigate()
  const { prefs, update } = usePreferences()
  const { user } = useAuth()
  const { activeConfig: aiConfig } = useAiProfiles()
  const isOwnedLibraryBook = book.ownerId !== 'shared'
  const isCompact = useMediaQuery('(max-width: 767px)')
  const liveBook = useLiveQuery(
    async () => (isOwnedLibraryBook ? db.books.get(book.id) : undefined),
    [book.id, isOwnedLibraryBook],
  )
  const activeBook = liveBook ?? book
  const fmtMeta = formatBadgeMeta(bookFormat(activeBook))
  const totalSections = Math.max(1, foliateBook.sections?.length ?? 1)
  const isFixedLayout = foliateBook.rendition?.layout === 'pre-paginated'

  const bookmarks = useLiveQuery(
    () => db.bookmarks.where('bookId').equals(book.id).toArray(),
    [book.id],
  )
  const highlights = useLiveQuery(
    () => db.highlights.where('bookId').equals(book.id).toArray(),
    [book.id],
  )
  const bookmarkList = useMemo(
    () => [...(bookmarks ?? [])].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt),
    [bookmarks],
  )
  const highlightList = useMemo(
    () => [...(highlights ?? [])].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt),
    [highlights],
  )
  const highlightListRef = useRef<Highlight[]>([])
  useEffect(() => {
    highlightListRef.current = highlightList
  }, [highlightList])

  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<FoliateViewElement | null>(null)
  const overlayerClassRef = useRef<typeof import('@/lib/foliate/overlayer.js').Overlayer | null>(
    null,
  )
  const sectionTextCacheRef = useRef<Map<number, string>>(new Map())

  const [ready, setReady] = useState(false)
  const [flowMode, setFlowMode] = useState<EbookFlowMode>(() =>
    isCompact ? 'paginated-single' : readStoredFlow(),
  )
  const [textAlign, setTextAlign] = useState<'justify' | 'left'>(() => readStoredAlign())
  const [fraction, setFraction] = useState(book.progress.percent || 0)
  const [currentSection, setCurrentSection] = useState(
    clamp(book.progress.page || 1, 1, totalSections),
  )
  const [currentCfi, setCurrentCfi] = useState<string>(book.progress.cfi ?? '')
  const [chapterLabel, setChapterLabel] = useState<string>(book.progress.chapterLabel ?? '')
  const [canGoBack, setCanGoBack] = useState(false)

  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<EbookTab>('toc')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(!prefs.focusMode)

  const [selectionState, setSelectionState] = useState<EbookSelectionState | null>(null)
  const [noteDraft, setNoteDraft] = useState<{
    selection: EbookSelectionState
    color: HighlightColor
    note: string
  } | null>(null)
  const [editingHighlight, setEditingHighlight] = useState<Highlight | null>(null)
  const [selectionAi, setSelectionAi] = useState<{
    payload: SelectionPayload
    mode: SelectionAiMode
  } | null>(null)
  const [attachedAiSelection, setAttachedAiSelection] = useState<{
    page: number
    text: string
  } | null>(null)
  const [footnotePopup, setFootnotePopup] = useState<{ title: string; html: string } | null>(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchProgress, setSearchProgress] = useState(0)
  const searchAbortRef = useRef(0)

  const [ttsOpen, setTtsOpen] = useState(false)
  const [ttsSentences, setTtsSentences] = useState<string[]>([])
  const speech = useSpeech()

  const tocItems = useMemo(() => convertFoliateToc(foliateBook.toc), [foliateBook.toc])
  const themeMeta = readerThemeMeta(prefs.readerTheme)

  const getSectionText = useCallback(
    async (oneBasedSection: number): Promise<string> => {
      const idx = clamp(oneBasedSection - 1, 0, totalSections - 1)
      const cached = sectionTextCacheRef.current.get(idx)
      if (cached !== undefined) return cached
      const text = await extractEbookSectionText(foliateBook, idx)
      sectionTextCacheRef.current.set(idx, text)
      return text
    },
    [foliateBook, totalSections],
  )

  const updateFlowMode = useCallback((next: EbookFlowMode) => {
    setFlowMode(next)
    try {
      window.localStorage.setItem(EBOOK_FLOW_KEY, next)
    } catch {
      // ignore
    }
  }, [])

  const updateTextAlign = useCallback((next: 'justify' | 'left') => {
    setTextAlign(next)
    try {
      window.localStorage.setItem(EBOOK_ALIGN_KEY, next)
    } catch {
      // ignore
    }
  }, [])

  // Mark book opened & track active reading session time.
  useEffect(() => {
    document.title = `${activeBook.title} — Lumen`
    if (isOwnedLibraryBook) {
      void markOpened(book.id, activeBook.status)
    }
  }, [activeBook.status, activeBook.title, book.id, isOwnedLibraryBook])

  useEffect(() => {
    if (!isOwnedLibraryBook) return
    let lastTick = Date.now()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        lastTick = Date.now()
        return
      }
      const now = Date.now()
      const delta = Math.round((now - lastTick) / 1000)
      lastTick = now
      if (delta >= 5 && delta <= 120) {
        void addReadingTime(book.id, delta)
      }
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [book.id, isOwnedLibraryBook])

  // Apply renderer layout & CSS attributes whenever preferences change.
  const applyRendererLayout = useCallback(() => {
    const view = viewRef.current
    const renderer = view?.renderer
    if (!view || !renderer) return

    if (!isFixedLayout) {
      const scrolled = flowMode === 'scrolled'
      const columns = flowMode === 'paginated-spread' && !isCompact ? '2' : '1'
      renderer.setAttribute('flow', scrolled ? 'scrolled' : 'paginated')
      renderer.setAttribute('max-column-count', columns)
      renderer.setAttribute('max-inline-size', `${Math.max(460, prefs.reflowWidth)}px`)
      renderer.setAttribute('gap', isCompact ? '4%' : '7%')
      renderer.setAttribute('margin', isCompact ? '18px' : '34px')
      renderer.setAttribute('animated', '')
    } else {
      renderer.setAttribute('spread', flowMode === 'paginated-single' ? 'none' : 'auto')
    }

    const css = buildEbookStyles({
      theme: prefs.readerTheme,
      font: prefs.reflowFont,
      size: prefs.reflowSize,
      leading: prefs.reflowLeading,
      align: textAlign,
      isFixedLayout,
    })
    renderer.setStyles?.(css)
  }, [
    flowMode,
    isCompact,
    isFixedLayout,
    prefs.readerTheme,
    prefs.reflowFont,
    prefs.reflowLeading,
    prefs.reflowSize,
    prefs.reflowWidth,
    textAlign,
  ])

  useEffect(() => {
    if (ready) applyRendererLayout()
  }, [ready, applyRendererLayout])

  // Persist reading progress with debounce (local-first + cloud meta digest sync).
  const progressTimerRef = useRef<number | null>(null)
  const scheduleSaveProgress = useCallback(
    (nextPage: number, nextFraction: number, nextCfi: string, nextChapter: string) => {
      if (!isOwnedLibraryBook) return
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current)
      progressTimerRef.current = window.setTimeout(() => {
        void saveReadingProgress(book.id, nextPage, nextFraction, 0, {
          cfi: nextCfi || null,
          chapterLabel: nextChapter || null,
        }).then(() => {
          if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
        })
      }, 900)
    },
    [book.id, isOwnedLibraryBook, user],
  )

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current)
    }
  }, [])

  // Mount and wire `<foliate-view>` custom element.
  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let cancelled = false
    let mountedView: FoliateViewElement | null = null

    void (async () => {
      const [{ Overlayer }, { FootnoteHandler }] = await Promise.all([
        import('@/lib/foliate/overlayer.js'),
        import('@/lib/foliate/footnotes.js'),
        import('@/lib/foliate/view.js'),
      ])
      if (cancelled) return
      overlayerClassRef.current = Overlayer

      const view = document.createElement('foliate-view') as FoliateViewElement
      view.style.width = '100%'
      view.style.height = '100%'
      view.style.display = 'block'
      container.innerHTML = ''
      container.appendChild(view)
      mountedView = view
      viewRef.current = view

      const footnoteHandler = new FootnoteHandler()
      footnoteHandler.addEventListener('render', (event) => {
        const detail = (event as CustomEvent<{ view?: FoliateViewElement; title?: string }>).detail
        const bodyHtml = detail?.view?.renderer?.getContents?.()?.[0]?.doc?.body?.innerHTML ?? ''
        if (bodyHtml.trim()) {
          setFootnotePopup({
            title: detail?.title || 'Chú thích',
            html: bodyHtml,
          })
        }
      })

      view.addEventListener('link', (event) => {
        const custom = event as CustomEvent<{ a: HTMLAnchorElement; href: string }>
        void footnoteHandler
          .handle(foliateBook, custom.detail)
          .then((handled) => {
            if (handled) custom.preventDefault()
          })
          .catch(() => undefined)
      })

      view.addEventListener('relocate', (event) => {
        const detail = (event as CustomEvent<FoliateRelocateDetail>).detail
        if (!detail) return
        const nextFrac = clamp(detail.fraction ?? 0, 0, 1)
        const nextSec = clamp((detail.section?.current ?? detail.index ?? 0) + 1, 1, totalSections)
        const nextCfi = detail.cfi ?? ''
        const nextLabel = detail.tocItem?.label?.trim() ?? ''

        setFraction(nextFrac)
        setCurrentSection(nextSec)
        setCurrentCfi(nextCfi)
        if (nextLabel) setChapterLabel(nextLabel)
        setCanGoBack(Boolean(view.history?.canGoBack))
        setSelectionState(null)
        scheduleSaveProgress(nextSec, nextFrac, nextCfi, nextLabel)
      })

      view.addEventListener('draw-annotation', (event) => {
        const { draw, annotation } = (
          event as CustomEvent<{
            draw: (fn: typeof Overlayer.highlight, opts?: { color?: string }) => void
            annotation: { value: string; color?: string }
          }>
        ).detail
        const colorKey = (annotation.color as HighlightColor) || 'amber'
        draw(Overlayer.highlight, { color: HIGHLIGHT_FILL[colorKey] ?? HIGHLIGHT_FILL.amber })
      })

      view.addEventListener('show-annotation', (event) => {
        const { value } = (event as CustomEvent<{ value: string }>).detail
        const found = highlightListRef.current.find((h) => h.cfi === value)
        if (found) setEditingHighlight(found)
      })

      view.addEventListener('create-overlay', (event) => {
        const { index } = (event as CustomEvent<{ index: number }>).detail
        for (const h of highlightListRef.current) {
          if (h.cfi && h.page === index + 1) {
            void view.addAnnotation({ value: h.cfi, color: h.color }).catch(() => undefined)
          }
        }
      })

      view.addEventListener('load', (event) => {
        const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail
        if (!doc) return

        // Handle text selection inside the chapter iframe.
        const handleSelect = () => {
          const sel = doc.defaultView?.getSelection()
          if (!sel || sel.isCollapsed || !sel.rangeCount) {
            setSelectionState(null)
            return
          }
          const text = sel.toString().replace(/\s+/g, ' ').trim()
          if (text.length < 2) {
            setSelectionState(null)
            return
          }
          const range = sel.getRangeAt(0)
          const rect = range.getBoundingClientRect()
          const frameEl = doc.defaultView?.frameElement as HTMLElement | null
          const frameRect = frameEl?.getBoundingClientRect() ?? { top: 0, left: 0 }
          const cfi = view.getCFI(index, range)
          setSelectionState({
            cfi,
            sectionIndex: index,
            text,
            anchorRect: {
              top: frameRect.top + rect.top,
              left: frameRect.left + rect.left + rect.width / 2,
              bottom: frameRect.top + rect.bottom,
              width: rect.width,
            },
          })
        }

        doc.addEventListener('mouseup', () => window.setTimeout(handleSelect, 25))
        doc.addEventListener('touchend', () => window.setTimeout(handleSelect, 60))
        doc.addEventListener('keydown', (ke) => {
          if (ke.key === 'ArrowRight' || ke.key === 'PageDown' || ke.key === ' ') {
            ke.preventDefault()
            void view.goRight()
          } else if (ke.key === 'ArrowLeft' || ke.key === 'PageUp') {
            ke.preventDefault()
            void view.goLeft()
          }
        })
      })

      await view.open(foliateBook)
      if (cancelled) {
        view.close()
        return
      }

      setReady(true)
      applyRendererLayout()

      const initialTarget = book.progress.cfi
        ? book.progress.cfi
        : book.progress.percent > 0.002
          ? { fraction: book.progress.percent }
          : undefined

      await view.init({
        lastLocation: initialTarget,
        showTextStart: !initialTarget,
      })

      // Paint any existing CFI highlights once opened.
      for (const h of highlightListRef.current) {
        if (h.cfi) {
          void view.addAnnotation({ value: h.cfi, color: h.color }).catch(() => undefined)
        }
      }
    })()

    return () => {
      cancelled = true
      if (mountedView) {
        try {
          mountedView.close()
        } catch {
          // ignore
        }
        mountedView.remove()
      }
      if (viewRef.current === mountedView) viewRef.current = null
      setReady(false)
    }
    // Re-open only when book identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, foliateBook])

  // Global keyboard shortcuts outside the iframe.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        void viewRef.current?.goRight()
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        void viewRef.current?.goLeft()
      } else if (event.key === ' ') {
        event.preventDefault()
        void viewRef.current?.next()
      } else if (event.key === '/' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        setPanelOpen(true)
        setPanelTab('search')
      } else if (event.key.toLowerCase() === 'a' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        setPanelOpen(true)
        setPanelTab('ai')
      } else if (event.key.toLowerCase() === 'b' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        void handleToggleBookmark()
      } else if (event.key.toLowerCase() === 'z' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        const nextFocus = !prefs.focusMode
        update({ focusMode: nextFocus })
        setChromeVisible(!nextFocus)
      } else if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        void toggleFullscreen()
      } else if (event.key === 'Escape') {
        setSelectionState(null)
        setFootnotePopup(null)
        setSettingsOpen(false)
        setPanelOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
        setFullscreen(true)
      } else {
        await document.exitFullscreen()
        setFullscreen(false)
      }
    } catch {
      // ignore
    }
  }

  const currentBookmark = useMemo(
    () =>
      bookmarkList.find(
        (b) => (currentCfi && b.cfi === currentCfi) || (!b.cfi && b.page === currentSection),
      ),
    [bookmarkList, currentCfi, currentSection],
  )

  const handleToggleBookmark = async () => {
    if (!isOwnedLibraryBook) {
      toast.info('Lưu sách vào thư viện để sử dụng dấu trang.')
      return
    }
    if (currentBookmark) {
      await db.bookmarks.delete(currentBookmark.id)
      toast.info('Đã bỏ dấu trang')
    } else {
      const bm: Bookmark = {
        id: uid(),
        bookId: book.id,
        page: currentSection,
        label: chapterLabel || `Chương ${currentSection}`,
        cfi: currentCfi || null,
        createdAt: Date.now(),
      }
      await db.bookmarks.add(bm)
      toast.success(`Đã đánh dấu tại “${bm.label}”`)
    }
    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
  }

  const createHighlightFromSelection = async (
    sel: EbookSelectionState,
    color: HighlightColor,
    note = '',
  ) => {
    if (!isOwnedLibraryBook) {
      toast.info('Lưu sách vào thư viện để lưu đánh dấu.')
      return
    }
    const item: Highlight = {
      id: uid(),
      bookId: book.id,
      page: sel.sectionIndex + 1,
      color,
      text: sel.text,
      note: note.trim(),
      rects: [],
      cfi: sel.cfi,
      createdAt: Date.now(),
    }
    await db.highlights.add(item)
    await viewRef.current?.addAnnotation({ value: sel.cfi, color }).catch(() => undefined)
    setSelectionState(null)
    toast.success(note.trim() ? 'Đã lưu ghi chú & tô sáng' : 'Đã tô sáng đoạn chọn')
    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
  }

  const handleDeleteHighlight = async (item: Highlight) => {
    await db.highlights.delete(item.id)
    if (item.cfi) {
      await viewRef.current?.deleteAnnotation({ value: item.cfi }).catch(() => undefined)
    }
    setEditingHighlight(null)
    toast.info('Đã xoá tô sáng')
    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
  }

  const handleUpdateHighlight = async (item: Highlight, color: HighlightColor, note: string) => {
    await db.highlights.update(item.id, { color, note: note.trim() })
    if (item.cfi) {
      await viewRef.current?.addAnnotation({ value: item.cfi, color }).catch(() => undefined)
    }
    setEditingHighlight(null)
    toast.success('Đã cập nhật ghi chú')
    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
  }

  const handleSearch = async () => {
    const query = searchQuery.trim()
    if (!query) {
      setSearchHits([])
      viewRef.current?.clearSearch()
      return
    }
    const runId = ++searchAbortRef.current
    setSearching(true)
    setSearchHits([])
    setSearchProgress(0)
    const found: SearchHit[] = []

    try {
      const view = viewRef.current
      if (view) {
        view.clearSearch()
        for await (const res of view.search({ query, matchDiacritics: false })) {
          if (searchAbortRef.current !== runId) return
          if (typeof res.progress === 'number') {
            setSearchProgress(Math.round(res.progress * 100))
          }
          if (res.subitems?.length) {
            for (const sub of res.subitems) {
              const snippet = `${sub.excerpt?.pre ?? ''}${sub.excerpt?.match ?? query}${sub.excerpt?.post ?? ''}`.trim()
              found.push({
                page: found.length + 1,
                index: found.length,
                snippet: snippet || query,
                start: (sub.excerpt?.pre ?? '').length,
                length: (sub.excerpt?.match ?? query).length,
                cfi: sub.cfi,
                chapterLabel: res.label || null,
              })
            }
            setSearchHits([...found])
          } else if (res.cfi) {
            const snippet = `${res.excerpt?.pre ?? ''}${res.excerpt?.match ?? query}${res.excerpt?.post ?? ''}`.trim()
            found.push({
              page: found.length + 1,
              index: found.length,
              snippet: snippet || query,
              start: (res.excerpt?.pre ?? '').length,
              length: (res.excerpt?.match ?? query).length,
              cfi: res.cfi,
              chapterLabel: res.label || null,
            })
            setSearchHits([...found])
          }
          if (found.length >= 120) break
        }
      }
    } catch {
      // Fallback Vietnamese plain-text search across sections.
      for (let i = 0; i < totalSections; i += 1) {
        if (searchAbortRef.current !== runId) return
        const text = await getSectionText(i + 1)
        const matches = findVietnameseMatches(text, query)
        for (const m of matches.slice(0, 5)) {
          const from = Math.max(0, m.start - 42)
          const to = Math.min(text.length, m.start + m.length + 68)
          found.push({
            page: i + 1,
            index: found.length,
            snippet: text.slice(from, to).trim(),
            start: m.start - from,
            length: m.length,
            chapterLabel: `Chương ${i + 1}`,
          })
        }
        setSearchProgress(Math.round(((i + 1) / totalSections) * 100))
        if (found.length >= 120) break
      }
      setSearchHits(found)
    } finally {
      if (searchAbortRef.current === runId) {
        setSearching(false)
        setSearchProgress(100)
      }
    }
  }

  const handleOpenTts = async () => {
    if (ttsOpen) {
      speech.stop()
      setTtsOpen(false)
      return
    }
    setTtsOpen(true)
    const text = await getSectionText(currentSection)
    const sentences = splitIntoSentences(text)
    if (sentences.length === 0) {
      toast.info('Chương này không có đoạn văn bản để đọc to.')
      return
    }
    setTtsSentences(sentences)
    speech.start(sentences, {
      rate: prefs.ttsRate,
      voiceUri: prefs.ttsVoice,
      onFinish: () => {
        if (prefs.autoTurn && viewRef.current) {
          void viewRef.current.next()
        }
      },
    })
  }

  const agentContext: PdfAgentContext = useMemo(
    () => ({
      book: activeBook,
      numPages: totalSections,
      currentPage: currentSection,
      toc: tocItems,
      getPageText: getSectionText,
      searchPages: async (query: string) => {
        const hits: { page: number; snippet: string }[] = []
        for (let i = 0; i < totalSections; i += 1) {
          const text = await getSectionText(i + 1)
          const matches = findVietnameseMatches(text, query)
          if (matches.length > 0) {
            const m = matches[0]
            const from = Math.max(0, m.start - 45)
            const to = Math.min(text.length, m.start + m.length + 80)
            hits.push({ page: i + 1, snippet: text.slice(from, to).trim() })
            if (hits.length >= 16) break
          }
        }
        return hits
      },
      jumpToPage: (sectionOneBased: number) => {
        const idx = clamp(sectionOneBased - 1, 0, totalSections - 1)
        void viewRef.current?.goTo(idx)
      },
      addBookmark: async (sectionOneBased: number, label: string) => {
        if (!isOwnedLibraryBook) return
        await db.bookmarks.add({
          id: uid(),
          bookId: book.id,
          page: clamp(sectionOneBased, 1, totalSections),
          label: label.trim() || `Chương ${sectionOneBased}`,
          cfi: sectionOneBased === currentSection ? currentCfi || null : null,
          createdAt: Date.now(),
        })
        if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
      },
      startTranslation: () => {
        toast.info('Với sách EPUB/Kindle, hãy bôi đen đoạn văn rồi chọn “Dịch” để dịch trực tiếp.')
      },
      transformPageBlocks: async () => ({ updatedBlocks: 0 }),
      restoreOriginal: async () => undefined,
      getTranslationStatus: () => ({
        translatedCount: 0,
        totalPages: totalSections,
        lang: aiConfig.targetLang || 'Tiếng Việt',
        display: 'original',
        running: false,
      }),
    }),
    [
      activeBook,
      aiConfig.targetLang,
      book.id,
      currentCfi,
      currentSection,
      getSectionText,
      isOwnedLibraryBook,
      tocItems,
      totalSections,
      user,
    ],
  )

  const openSelectionAi = (mode: SelectionAiMode) => {
    if (!selectionState) return
    const payload: SelectionPayload = {
      page: selectionState.sectionIndex + 1,
      text: selectionState.text,
      rects: [],
      top: selectionState.anchorRect.top,
      left: selectionState.anchorRect.left,
      below: false,
    }
    setSelectionAi({ payload, mode })
    setSelectionState(null)
  }

  const pageFilterStyle: CSSProperties = {
    filter: `brightness(${prefs.brightness})${
      prefs.warmth > 0 ? ` sepia(${(prefs.warmth * 0.25).toFixed(2)})` : ''
    }`,
  }

  const showBars = !prefs.focusMode || chromeVisible

  return (
    <div
      className="reader-shell relative flex h-dvh flex-col overflow-hidden select-none"
      data-reader-theme={prefs.readerTheme}
      data-tone={themeMeta.tone}
      style={{ background: themeMeta.page, color: themeMeta.ink }}
    >
      {/* Top Bar */}
      <header
        className={cn(
          'reader-surface z-30 flex h-[54px] shrink-0 items-center justify-between gap-2 border-b px-2.5 transition-all duration-200 sm:px-3.5',
          !showBars && 'pointer-events-none -translate-y-full opacity-0',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Link
            to="/"
            className="reader-btn h-8 w-8 shrink-0"
            title="Quay lại thư viện"
            aria-label="Quay lại thư viện"
          >
            <ArrowLeft size={16} />
          </Link>
          <IconButton
            className="reader-btn h-8 w-8 shrink-0"
            label="Mục lục & bảng điều khiển"
            onClick={() => {
              setPanelOpen((v) => !v)
              if (!panelOpen) setPanelTab('toc')
            }}
          >
            <List size={16} />
          </IconButton>
          {canGoBack && (
            <IconButton
              className="reader-btn h-8 w-8 shrink-0"
              label="Quay lại vị trí trước"
              onClick={() => viewRef.current?.history.back()}
            >
              <CornerUpLeft size={15} />
            </IconButton>
          )}
          <div className="ml-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  'hidden shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-bold tracking-wider sm:inline-flex',
                  fmtMeta.badgeClass,
                )}
              >
                {fmtMeta.label}
              </span>
              <h1 className="truncate text-[13px] font-semibold tracking-[-0.01em]">
                {activeBook.title}
              </h1>
            </div>
            <p className="truncate text-[10.5px] reader-muted">
              {chapterLabel || activeBook.author}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isFixedLayout && (
            <div className="hidden items-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-hover)]/60 p-0.5 md:flex">
              {(
                [
                  { id: 'paginated-single', label: '1 cột', icon: BookOpen },
                  { id: 'paginated-spread', label: '2 cột', icon: Columns2 },
                  { id: 'scrolled', label: 'Cuộn', icon: ScrollText },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateFlowMode(opt.id)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition',
                    flowMode === opt.id
                      ? 'bg-accent text-white shadow-xs'
                      : 'reader-muted hover:text-current',
                  )}
                >
                  <opt.icon size={12} />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          )}

          <IconButton
            className="reader-btn h-8 w-8"
            label="Tìm kiếm trong sách (/)"
            onClick={() => {
              setPanelOpen(true)
              setPanelTab('search')
            }}
          >
            <Search size={15} />
          </IconButton>
          <IconButton
            className={cn('reader-btn h-8 w-8', currentBookmark && 'text-accent')}
            label={currentBookmark ? 'Bỏ dấu trang (B)' : 'Đánh dấu trang (B)'}
            onClick={() => void handleToggleBookmark()}
          >
            <BookmarkIcon size={15} fill={currentBookmark ? 'currentColor' : 'none'} />
          </IconButton>
          <IconButton
            className={cn('reader-btn h-8 w-8', ttsOpen && 'text-accent')}
            label="Đọc to (T)"
            onClick={() => void handleOpenTts()}
          >
            <Volume2 size={15} />
          </IconButton>
          <button
            type="button"
            onClick={() => {
              setPanelOpen(true)
              setPanelTab('ai')
            }}
            className={cn(
              'inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold transition',
              panelOpen && panelTab === 'ai'
                ? 'border-accent bg-accent text-white'
                : 'border-[var(--reader-line)] bg-[var(--reader-hover)]/70 hover:bg-[var(--reader-hover)]',
            )}
          >
            <Sparkles size={13} />
            <span className="hidden sm:inline">AI</span>
          </button>
          <IconButton
            className="reader-btn h-8 w-8"
            label="Cài đặt chữ & nền"
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <Settings2 size={15} />
          </IconButton>
          {isOwnedLibraryBook && (
            <IconButton
              className="reader-btn hidden h-8 w-8 sm:inline-flex"
              label="Chia sẻ sách"
              onClick={() => setShareOpen(true)}
            >
              <Share2 size={15} />
            </IconButton>
          )}
          <IconButton
            className="reader-btn hidden h-8 w-8 sm:inline-flex"
            label="Tải tệp gốc xuống"
            onClick={() => void downloadBook(activeBook)}
          >
            <Download size={15} />
          </IconButton>
          <IconButton
            className={cn('reader-btn hidden h-8 w-8 lg:inline-flex', prefs.focusMode && 'text-accent')}
            label="Chế độ tập trung (Z)"
            onClick={() => {
              const next = !prefs.focusMode
              update({ focusMode: next })
              setChromeVisible(!next)
            }}
          >
            <Focus size={15} />
          </IconButton>
          <IconButton
            className="reader-btn hidden h-8 w-8 lg:inline-flex"
            label="Toàn màn hình (F)"
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </IconButton>
        </div>
      </header>

      {/* Main Content + Side Panel */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Reading Viewport */}
        <div
          className="relative flex min-w-0 flex-1 items-stretch justify-center overflow-hidden"
          style={pageFilterStyle}
          onClick={() => {
            if (prefs.focusMode) setChromeVisible((v) => !v)
          }}
        >
          {!ready && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3">
              <Spinner className="h-7 w-7" />
              <p className="text-[12px] reader-muted">Đang dàn trang {fmtMeta.label}…</p>
            </div>
          )}

          <div ref={hostRef} className="h-full w-full" />

          {/* Left / Right turn buttons on paginated mode */}
          {flowMode !== 'scrolled' && (
            <>
              <button
                type="button"
                aria-label="Trang trước"
                onClick={(e) => {
                  e.stopPropagation()
                  void viewRef.current?.goLeft()
                }}
                className="group absolute inset-y-12 left-0 z-20 flex w-10 items-center justify-start pl-1.5 opacity-0 transition hover:opacity-100 focus:opacity-100 sm:w-14"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)]/90 shadow-md backdrop-blur">
                  <ChevronLeft size={18} />
                </span>
              </button>
              <button
                type="button"
                aria-label="Trang sau"
                onClick={(e) => {
                  e.stopPropagation()
                  void viewRef.current?.goRight()
                }}
                className="group absolute inset-y-12 right-0 z-20 flex w-10 items-center justify-end pr-1.5 opacity-0 transition hover:opacity-100 focus:opacity-100 sm:w-14"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)]/90 shadow-md backdrop-blur">
                  <ChevronRight size={18} />
                </span>
              </button>
            </>
          )}
        </div>

        {/* Right Side Panel (TOC, Search, Bookmarks, Notes, AI) */}
        {panelOpen && (
          <aside className="reader-surface z-30 flex h-full w-full max-w-[390px] shrink-0 flex-col border-l shadow-2xl max-sm:absolute max-sm:inset-y-0 max-sm:right-0">
            <div className="flex items-center justify-between gap-1 border-b border-[var(--reader-line)] px-2.5 py-2">
              <div className="flex items-center gap-0.5 overflow-x-auto">
                {(
                  [
                    { id: 'toc', label: 'Mục lục', icon: List },
                    { id: 'search', label: 'Tìm', icon: Search },
                    { id: 'marks', label: 'Dấu', icon: BookmarkIcon },
                    { id: 'notes', label: 'Ghi chú', icon: Highlighter },
                    { id: 'ai', label: 'AI', icon: Sparkles },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setPanelTab(t.id)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition',
                      panelTab === t.id
                        ? 'bg-accent text-white'
                        : 'reader-muted hover:bg-[var(--reader-hover)] hover:text-current',
                    )}
                  >
                    <t.icon size={13} />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
              <IconButton
                className="reader-btn h-8 w-8 shrink-0"
                label="Đóng bảng"
                onClick={() => setPanelOpen(false)}
              >
                <X size={15} />
              </IconButton>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {panelTab === 'toc' && (
                <div className="space-y-1">
                  {tocItems.length > 0 ? (
                    <EbookTocTree
                      items={tocItems}
                      activeLabel={chapterLabel}
                      onSelect={(href) => {
                        if (href) void viewRef.current?.goTo(href)
                        if (isCompact) setPanelOpen(false)
                      }}
                    />
                  ) : (
                    <div className="space-y-1">
                      <p className="mb-2 text-[11px] reader-muted">
                        Sách không có mục lục nhúng — duyệt nhanh theo {totalSections} phần:
                      </p>
                      {Array.from({ length: totalSections }, (_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            void viewRef.current?.goTo(idx)
                            if (isCompact) setPanelOpen(false)
                          }}
                          className={cn(
                            'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[12px] transition',
                            currentSection === idx + 1
                              ? 'bg-accent/15 font-semibold text-accent'
                              : 'hover:bg-[var(--reader-hover)]',
                          )}
                        >
                          <span>Phần {idx + 1}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {panelTab === 'search' && (
                <div className="space-y-3">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleSearch()
                    }}
                    className="flex gap-1.5"
                  >
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Tìm từ khoá trong toàn sách…"
                      autoFocus
                      className="reader-input h-9 flex-1 rounded-full px-3.5 text-[12px] outline-none"
                    />
                    <Button type="submit" size="sm" loading={searching}>
                      Tìm
                    </Button>
                  </form>
                  {searching && (
                    <div className="space-y-1">
                      <div className="h-1 overflow-hidden rounded-full bg-[var(--reader-hover)]">
                        <div
                          className="h-full bg-accent transition-[width]"
                          style={{ width: `${Math.max(5, searchProgress)}%` }}
                        />
                      </div>
                      <p className="text-[10.5px] reader-muted">Đang quét… {searchProgress}%</p>
                    </div>
                  )}
                  <p className="text-[11px] reader-muted">
                    {searchHits.length > 0
                      ? `Tìm thấy ${formatNumber(searchHits.length)} kết quả`
                      : searchQuery && !searching
                        ? 'Không có kết quả phù hợp.'
                        : 'Hỗ trợ tìm kiếm xuyên suốt mọi chương.'}
                  </p>
                  <div className="space-y-1.5">
                    {searchHits.map((hit, i) => (
                      <button
                        key={`${hit.cfi ?? hit.page}-${i}`}
                        type="button"
                        onClick={() => {
                          if (hit.cfi) void viewRef.current?.goTo(hit.cfi)
                          else void viewRef.current?.goTo(clamp(hit.page - 1, 0, totalSections - 1))
                          if (isCompact) setPanelOpen(false)
                        }}
                        className="w-full rounded-xl border border-[var(--reader-line)] bg-[var(--reader-hover)]/40 p-2.5 text-left transition hover:bg-[var(--reader-hover)]"
                      >
                        {hit.chapterLabel && (
                          <p className="text-[10px] font-semibold text-accent">{hit.chapterLabel}</p>
                        )}
                        <p className="mt-0.5 line-clamp-3 text-[11.5px] leading-relaxed">
                          {hit.snippet}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {panelTab === 'marks' && (
                <div className="space-y-2.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<BookmarkIcon size={13} />}
                    onClick={() => void handleToggleBookmark()}
                    className="w-full justify-center"
                  >
                    {currentBookmark ? 'Bỏ dấu trang vị trí này' : 'Đánh dấu vị trí hiện tại'}
                  </Button>
                  {bookmarkList.length === 0 ? (
                    <p className="py-6 text-center text-[11.5px] reader-muted">
                      Chưa có dấu trang nào. Nhấn phím B để đánh dấu nhanh.
                    </p>
                  ) : (
                    bookmarkList.map((bm) => (
                      <div
                        key={bm.id}
                        className="flex items-center gap-2 rounded-xl border border-[var(--reader-line)] p-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (bm.cfi) void viewRef.current?.goTo(bm.cfi)
                            else void viewRef.current?.goTo(clamp(bm.page - 1, 0, totalSections - 1))
                            if (isCompact) setPanelOpen(false)
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-[12px] font-medium">{bm.label}</p>
                          <p className="text-[10px] reader-muted">
                            Phần {bm.page} · {relativeTime(bm.createdAt)}
                          </p>
                        </button>
                        <IconButton
                          className="reader-btn h-7 w-7 text-red-500"
                          label="Xoá dấu trang"
                          onClick={async () => {
                            await db.bookmarks.delete(bm.id)
                            if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
                          }}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </div>
                    ))
                  )}
                </div>
              )}

              {panelTab === 'notes' && (
                <div className="space-y-2.5">
                  {highlightList.length === 0 ? (
                    <p className="py-6 text-center text-[11.5px] reader-muted">
                      Bôi đen bất kỳ đoạn văn nào trong sách để tô sáng, ghi chú hoặc hỏi AI.
                    </p>
                  ) : (
                    highlightList.map((h) => (
                      <div
                        key={h.id}
                        className="rounded-xl border border-[var(--reader-line)] p-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (h.cfi) void viewRef.current?.goTo(h.cfi)
                            else void viewRef.current?.goTo(clamp(h.page - 1, 0, totalSections - 1))
                          }}
                          className="w-full text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ background: HIGHLIGHT_FILL[h.color] }}
                            />
                            <span className="text-[10px] reader-muted">
                              Phần {h.page} · {relativeTime(h.createdAt)}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-3 text-[11.5px] italic leading-relaxed">
                            “{h.text}”
                          </p>
                          {h.note && (
                            <p className="mt-1.5 rounded-lg bg-[var(--reader-hover)]/70 px-2 py-1 text-[11px]">
                              {h.note}
                            </p>
                          )}
                        </button>
                        <div className="mt-2 flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditingHighlight(h)}
                            className="h-7 px-2 text-[10.5px]"
                          >
                            Sửa
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleDeleteHighlight(h)}
                            className="h-7 px-2 text-[10.5px] text-red-500"
                          >
                            Xoá
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {panelTab === 'ai' && (
                <AiPanelTab
                  bookId={book.id}
                  numPages={totalSections}
                  currentPage={currentSection}
                  agentContext={agentContext}
                  attachedSelection={attachedAiSelection}
                  onClearAttachedSelection={() => setAttachedAiSelection(null)}
                  onConversationChanged={() => {
                    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
                  }}
                  onJumpPage={(p) => {
                    void viewRef.current?.goTo(clamp(p - 1, 0, totalSections - 1))
                  }}
                  onSwitchToReflow={() => undefined}
                  translationLang={aiConfig.targetLang || 'Tiếng Việt'}
                  onTranslationLangChange={() => undefined}
                  translatedCount={0}
                  translationDisplay="original"
                  translationJob={null}
                  onTranslatePage={() => undefined}
                  onTranslateBook={() => undefined}
                  onTogglePauseTranslation={() => undefined}
                  onCancelTranslation={() => undefined}
                  onClearTranslations={() => undefined}
                  hidePdfTranslation
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* TTS Mini Bar */}
      {ttsOpen && (
        <div className="reader-surface z-30 flex items-center justify-between gap-2 border-t border-[var(--reader-line)] px-4 py-2 text-[11.5px]">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={
                speech.state.speaking && !speech.state.paused ? (
                  <Pause size={13} />
                ) : (
                  <Play size={13} />
                )
              }
              onClick={() => {
                if (speech.state.speaking) {
                  speech.togglePause()
                } else if (ttsSentences.length > 0) {
                  speech.start(ttsSentences, {
                    rate: prefs.ttsRate,
                    voiceUri: prefs.ttsVoice,
                  })
                }
              }}
            >
              {speech.state.speaking && !speech.state.paused ? 'Tạm dừng' : 'Đọc tiếp'}
            </Button>
            <span className="reader-muted">
              Câu {Math.min(speech.state.index + 1, Math.max(1, ttsSentences.length))} /{' '}
              {Math.max(1, ttsSentences.length)} · {prefs.ttsRate.toFixed(1)}×
            </span>
          </div>
          <IconButton
            className="reader-btn h-7 w-7"
            label="Đóng đọc to"
            onClick={() => {
              speech.stop()
              setTtsOpen(false)
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}

      {/* Bottom Progress Bar */}
      <footer
        className={cn(
          'reader-surface z-30 flex h-[48px] shrink-0 items-center gap-3 border-t px-3 transition-all duration-200 sm:px-5',
          !showBars && 'pointer-events-none translate-y-full opacity-0',
        )}
      >
        <button
          type="button"
          onClick={() => void viewRef.current?.goLeft()}
          className="reader-btn h-7 w-7 shrink-0"
          aria-label="Trang trước"
        >
          <ChevronLeft size={15} />
        </button>
        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round(fraction * 1000)}
          onChange={(e) => {
            const next = Number(e.target.value) / 1000
            setFraction(next)
            void viewRef.current?.goToFraction(next)
          }}
          aria-label="Tiến độ đọc sách"
          className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
        />
        <span className="w-12 shrink-0 text-right text-[11px] font-semibold tabular-nums">
          {Math.round(fraction * 100)}%
        </span>
        <button
          type="button"
          onClick={() => void viewRef.current?.goRight()}
          className="reader-btn h-7 w-7 shrink-0"
          aria-label="Trang tiếp theo"
        >
          <ChevronRight size={15} />
        </button>
      </footer>

      {/* Floating Selection Toolbar */}
      {selectionState && (
        <div
          className="fixed z-50 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-surface px-2 py-1.5 text-ink shadow-xl"
          style={{
            top: clamp(selectionState.anchorRect.top - 52, 62, window.innerHeight - 96),
            left: clamp(selectionState.anchorRect.left, 175, window.innerWidth - 175),
          }}
        >
          {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((colorId) => (
            <button
              key={colorId}
              type="button"
              title={`Tô sáng ${HIGHLIGHT_COLORS[colorId].label}`}
              onClick={() => void createHighlightFromSelection(selectionState, colorId)}
              className="h-5 w-5 rounded-full border border-black/15 transition hover:scale-110"
              style={{ background: HIGHLIGHT_FILL[colorId] }}
            />
          ))}
          <span className="mx-1 h-4 w-px bg-line" />
          <button
            type="button"
            onClick={() => {
              setNoteDraft({ selection: selectionState, color: 'amber', note: '' })
              setSelectionState(null)
            }}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium hover:bg-surface-2"
          >
            <Highlighter size={12} /> Ghi chú
          </button>
          <button
            type="button"
            onClick={() => openSelectionAi('translate')}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium hover:bg-surface-2"
          >
            <Languages size={12} /> Dịch
          </button>
          <button
            type="button"
            onClick={() => openSelectionAi('explain')}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-accent hover:bg-accent-soft"
          >
            <Sparkles size={12} /> Hỏi AI
          </button>
          <button
            type="button"
            onClick={() => {
              void copyText(selectionState.text)
              toast.success('Đã sao chép đoạn chọn')
              setSelectionState(null)
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-surface-2"
            title="Sao chép"
          >
            <Copy size={12} />
          </button>
        </div>
      )}

      {/* Typography & Theme Settings Popover Modal */}
      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Giao diện & Kiểu chữ"
        description={`Tùy chỉnh hiển thị riêng cho ${fmtMeta.longLabel}.`}
        size="sm"
      >
        <div className="space-y-4">
          {!isFixedLayout && (
            <div>
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                Chế độ dàn trang
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'paginated-single', label: '1 cột', icon: BookOpen },
                    { id: 'paginated-spread', label: '2 cột', icon: Columns2 },
                    { id: 'scrolled', label: 'Cuộn dọc', icon: ScrollText },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateFlowMode(opt.id)}
                    className={cn(
                      'flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-[11px] font-medium transition',
                      flowMode === opt.id
                        ? 'border-accent bg-accent-soft text-accent-text'
                        : 'border-line bg-surface-2/60 text-muted hover:text-ink',
                    )}
                  >
                    <opt.icon size={15} />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Màu nền trang
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {READER_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => update({ readerTheme: t.id })}
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-2.5 py-2 text-[11px] font-medium transition',
                    prefs.readerTheme === t.id
                      ? 'border-accent ring-1 ring-accent/40'
                      : 'border-line hover:border-ink/25',
                  )}
                  style={{ background: t.page, color: t.ink }}
                >
                  <span className="font-display font-semibold">Aa</span>
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          {!isFixedLayout && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Phông chữ
                  </p>
                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: 'serif', label: 'Serif' },
                        { id: 'sans', label: 'Sans' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => update({ reflowFont: f.id })}
                        className={cn(
                          'inline-flex h-8 items-center justify-center gap-1 rounded-lg border text-[11.5px] font-medium',
                          prefs.reflowFont === f.id
                            ? 'border-accent bg-accent-soft text-accent-text'
                            : 'border-line bg-surface-2 text-muted',
                        )}
                      >
                        <Type size={12} /> {f.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Căn lề
                  </p>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => updateTextAlign('justify')}
                      className={cn(
                        'inline-flex h-8 items-center justify-center gap-1 rounded-lg border text-[11px] font-medium',
                        textAlign === 'justify'
                          ? 'border-accent bg-accent-soft text-accent-text'
                          : 'border-line bg-surface-2 text-muted',
                      )}
                    >
                      <AlignJustify size={12} /> Đều
                    </button>
                    <button
                      type="button"
                      onClick={() => updateTextAlign('left')}
                      className={cn(
                        'inline-flex h-8 items-center justify-center gap-1 rounded-lg border text-[11px] font-medium',
                        textAlign === 'left'
                          ? 'border-accent bg-accent-soft text-accent-text'
                          : 'border-line bg-surface-2 text-muted',
                      )}
                    >
                      <AlignLeft size={12} /> Trái
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-line bg-surface-2/50 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] text-ink-soft">Cỡ chữ ({prefs.reflowSize}px)</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Minus size={12} />}
                      onClick={() => update({ reflowSize: clamp(prefs.reflowSize - 1, 13, 30) })}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Plus size={12} />}
                      onClick={() => update({ reflowSize: clamp(prefs.reflowSize + 1, 13, 30) })}
                    />
                  </div>
                </div>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Giãn dòng</span>
                    <span className="tabular-nums">{prefs.reflowLeading.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={1.3}
                    max={2.2}
                    step={0.05}
                    value={prefs.reflowLeading}
                    onChange={(e) => update({ reflowLeading: Number(e.target.value) })}
                    className="w-full accent-[var(--accent)]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted">
                    <span>Độ rộng cột đọc</span>
                    <span className="tabular-nums">{prefs.reflowWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={520}
                    max={1020}
                    step={20}
                    value={prefs.reflowWidth}
                    onChange={(e) => update({ reflowWidth: Number(e.target.value) })}
                    className="w-full accent-[var(--accent)]"
                  />
                </label>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Footnote Popover Modal */}
      <Modal
        open={Boolean(footnotePopup)}
        onClose={() => setFootnotePopup(null)}
        title={footnotePopup?.title || 'Chú thích'}
        size="sm"
      >
        {footnotePopup && (
          <div
            className="prose prose-sm max-h-[55vh] overflow-y-auto text-[13px] leading-relaxed text-ink"
            dangerouslySetInnerHTML={{ __html: footnotePopup.html }}
          />
        )}
      </Modal>

      {/* Note Draft Dialog */}
      <Modal
        open={Boolean(noteDraft)}
        onClose={() => setNoteDraft(null)}
        title="Thêm ghi chú"
        size="sm"
      >
        {noteDraft && (
          <div className="space-y-3">
            <p className="rounded-xl border border-line bg-surface-2/60 p-2.5 text-[12px] italic text-ink-soft">
              “{noteDraft.selection.text.slice(0, 260)}”
            </p>
            <div className="flex items-center gap-2">
              {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((colorId) => (
                <button
                  key={colorId}
                  type="button"
                  onClick={() => setNoteDraft({ ...noteDraft, color: colorId })}
                  className={cn(
                    'h-6 w-6 rounded-full border-2 transition',
                    noteDraft.color === colorId ? 'border-ink scale-110' : 'border-transparent',
                  )}
                  style={{ background: HIGHLIGHT_FILL[colorId] }}
                />
              ))}
            </div>
            <textarea
              rows={3}
              value={noteDraft.note}
              onChange={(e) => setNoteDraft({ ...noteDraft, note: e.target.value })}
              placeholder="Viết suy nghĩ hoặc ghi chú của bạn…"
              className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setNoteDraft(null)}>
                Huỷ
              </Button>
              <Button
                size="sm"
                onClick={async () => {
                  const draft = noteDraft
                  setNoteDraft(null)
                  await createHighlightFromSelection(draft.selection, draft.color, draft.note)
                }}
              >
                Lưu ghi chú
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit Highlight Dialog */}
      <Modal
        open={Boolean(editingHighlight)}
        onClose={() => setEditingHighlight(null)}
        title="Chỉnh sửa tô sáng"
        size="sm"
      >
        {editingHighlight && (
          <EditEbookHighlightForm
            highlight={editingHighlight}
            onCancel={() => setEditingHighlight(null)}
            onDelete={() => void handleDeleteHighlight(editingHighlight)}
            onSave={(color, note) => void handleUpdateHighlight(editingHighlight, color, note)}
          />
        )}
      </Modal>

      {/* Selection AI Modal */}
      <SelectionAiModal
        selection={selectionAi?.payload ?? null}
        initialMode={selectionAi?.mode ?? 'explain'}
        bookTitle={activeBook.title}
        getPageText={getSectionText}
        onClose={() => setSelectionAi(null)}
        onSaveAsHighlightNote={async (sel, note) => {
          if (!isOwnedLibraryBook) return
          await db.highlights.add({
            id: uid(),
            bookId: book.id,
            page: sel.page,
            color: 'sky',
            text: sel.text,
            note,
            rects: [],
            cfi: currentCfi || null,
            createdAt: Date.now(),
          })
          if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
        }}
        onContinueInChat={(sel) => {
          setAttachedAiSelection({ page: sel.page, text: sel.text })
          setSelectionAi(null)
          setPanelOpen(true)
          setPanelTab('ai')
        }}
        onOpenAiSetup={() => {
          setSelectionAi(null)
          navigate('/settings')
        }}
      />

      <ShareBookModal book={shareOpen ? activeBook : null} onClose={() => setShareOpen(false)} />
    </div>
  )
}

function EbookTocTree({
  items,
  activeLabel,
  onSelect,
}: {
  items: TocItem[]
  activeLabel: string
  onSelect: (href: string | null | undefined) => void
}) {
  return (
    <div className="space-y-0.5">
      {items.map((item) => (
        <EbookTocRow
          key={item.id}
          item={item}
          activeLabel={activeLabel}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}

function EbookTocRow({
  item,
  activeLabel,
  onSelect,
}: {
  item: TocItem
  activeLabel: string
  onSelect: (href: string | null | undefined) => void
}) {
  const [expanded, setExpanded] = useState(item.depth < 1)
  const hasChildren = item.children.length > 0
  const isActive = activeLabel && item.title === activeLabel

  return (
    <div>
      <div
        className={cn(
          'flex items-center gap-1 rounded-xl px-2 py-1.5 transition',
          isActive
            ? 'bg-accent/15 font-semibold text-accent'
            : 'hover:bg-[var(--reader-hover)]',
        )}
        style={{ paddingLeft: `${8 + item.depth * 14}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded reader-muted hover:text-current"
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => onSelect(item.href)}
          className="min-w-0 flex-1 truncate text-left text-[12px]"
        >
          {item.title}
        </button>
      </div>
      {hasChildren && expanded && (
        <EbookTocTree
          items={item.children}
          activeLabel={activeLabel}
          onSelect={onSelect}
        />
      )}
    </div>
  )
}

function EditEbookHighlightForm({
  highlight,
  onCancel,
  onDelete,
  onSave,
}: {
  highlight: Highlight
  onCancel: () => void
  onDelete: () => void
  onSave: (color: HighlightColor, note: string) => void
}) {
  const [color, setColor] = useState<HighlightColor>(highlight.color)
  const [note, setNote] = useState(highlight.note)

  return (
    <div className="space-y-3">
      <p className="rounded-xl border border-line bg-surface-2/60 p-2.5 text-[12px] italic text-ink-soft">
        “{highlight.text.slice(0, 260)}”
      </p>
      <div className="flex items-center gap-2">
        {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((colorId) => (
          <button
            key={colorId}
            type="button"
            onClick={() => setColor(colorId)}
            className={cn(
              'h-6 w-6 rounded-full border-2 transition',
              color === colorId ? 'border-ink scale-110' : 'border-transparent',
            )}
            style={{ background: HIGHLIGHT_FILL[colorId] }}
          />
        ))}
      </div>
      <textarea
        rows={3}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Ghi chú…"
        className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent"
      />
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={onDelete} className="text-red-500">
          Xoá
        </Button>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Huỷ
          </Button>
          <Button size="sm" onClick={() => onSave(color, note)}>
            Lưu
          </Button>
        </div>
      </div>
    </div>
  )
}

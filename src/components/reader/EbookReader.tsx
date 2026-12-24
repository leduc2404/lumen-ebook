import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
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
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  CornerUpLeft,
  Download,
  Focus,
  Highlighter,
  Keyboard,
  Languages,
  List,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  MoreHorizontal,
  Plus,
  Quote,
  ScrollText,
  Search,
  Share2,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Volume2,
  Wand2,
  X,
  Zap,
} from 'lucide-react'
import { ShareBookModal } from '@/components/cloud/ShareBookModal'
import { AiPanelTab } from '@/components/reader/AiPanelTab'
import { DictionaryModal } from '@/components/reader/DictionaryModal'
import { QuoteCardModal } from '@/components/reader/QuoteCardModal'
import {
  AutoScrollFloatingBar,
  ReadingRulerOverlay,
  RsvpSpeedReaderModal,
} from '@/components/reader/ReadingTools'
import {
  MobileReaderDock,
  ReaderShortcutsModal,
  UnifiedTtsBar,
} from '@/components/reader/ReaderChrome'
import { ReplaceRulesModal } from '@/components/reader/ReplaceRulesModal'
import { SelectionAiModal } from '@/components/reader/SelectionAiModal'
import {
  EditHighlightDialog,
  NoteDraftDialog,
  SelectionToolbar,
} from '@/components/reader/SelectionToolbar'
import { Button, IconButton, Spinner } from '@/components/ui/Button'
import { Dropdown, type DropdownOption } from '@/components/ui/Dropdown'
import { Modal } from '@/components/ui/Modal'
import type { PdfAgentContext, SelectionAiMode } from '@/lib/aiPdfAgent'
import type { TranslationDisplayMode } from '@/lib/aiTranslator'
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
import { bookFormat, formatBadgeMeta } from '@/lib/formats'
import { useMediaQuery } from '@/lib/hooks'
import {
  READER_THEMES,
  readerThemeMeta,
  usePreferences,
  type ReaderTheme,
  type ReadingFont,
} from '@/lib/preferencesContext'
import { splitIntoSentences, type SelectionPayload } from '@/lib/readerText'
import { downloadTextFile, exportBookNotesMarkdown, notesMarkdownFilename } from '@/lib/exportNotes'
import { applyBionicToDocument } from '@/lib/readingEnhancers'
import type {
  Book,
  Bookmark,
  Highlight,
  HighlightColor,
  SearchHit,
  TocItem,
  TranslatedPage,
} from '@/lib/types'
import { useAiProfiles } from '@/lib/useAiProfiles'
import {
  applyEbookTranslationToDoc,
  useEbookTranslation,
} from '@/lib/useEbookTranslation'
import { useSpeech } from '@/lib/useSpeech'
import {
  clamp,
  cn,
  copyText,
  formatNumber,
  isEditableTarget,
  relativeTime,
  uid,
} from '@/lib/utils'
import { findVietnameseMatches } from '@/lib/vietnameseSearch'

type EbookFlowMode = 'paginated-single' | 'paginated-spread' | 'scrolled'
type EbookTab = 'toc' | 'search' | 'marks' | 'notes' | 'ai'
type EbookSettingsTab = 'layout' | 'light' | 'voice'

function eveningWarmth(): number {
  const hour = new Date().getHours()
  return hour >= 20 || hour < 6 ? 0.32 : 0
}

const EBOOK_FLOW_KEY = 'lumen.ebook.flow'
const EBOOK_ALIGN_KEY = 'lumen.ebook.align'
const IDLE_HIDE_MS = 4500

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
  const transBorder = meta.tone === 'dark' ? 'rgba(123, 167, 255, 0.55)' : 'rgba(59, 91, 219, 0.45)'
  const transBg = meta.tone === 'dark' ? 'rgba(123, 167, 255, 0.08)' : 'rgba(59, 91, 219, 0.05)'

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
    .lumen-trans-block {
      margin-top: -0.25em !important;
      margin-bottom: 0.95em !important;
      padding: 0.35em 0.75em !important;
      border-left: 2.5px solid ${transBorder} !important;
      background: ${transBg} !important;
      border-radius: 0 8px 8px 0 !important;
      font-size: 0.94em !important;
      opacity: 0.92;
    }
    .lumen-trans-heading {
      margin-top: -0.2em !important;
      margin-bottom: 0.8em !important;
      color: ${linkColor} !important;
      font-size: 0.92em !important;
      font-weight: 600 !important;
      opacity: 0.9;
    }
    .lumen-trans-inline {
      display: block;
      margin-top: 0.25em;
      padding-left: 0.65em;
      border-left: 2px solid ${transBorder};
      font-size: 0.94em;
      opacity: 0.88;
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
  embedded?: boolean
  onReloadBook?: () => void
}

export function EbookReader({
  book,
  foliateBook,
  embedded = false,
  onReloadBook,
}: EbookReaderProps) {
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
  const activeFormat = bookFormat(activeBook)
  const fmtMeta = formatBadgeMeta(activeFormat)
  const isConvertibleText = activeFormat === 'txt' || activeFormat === 'md'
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
  const loadedDocsRef = useRef<Map<number, Document>>(new Map())
  const sectionTextCacheRef = useRef<Map<number, string>>(new Map())
  const idleTimerRef = useRef<number | null>(null)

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
  const [settingsTab, setSettingsTab] = useState<EbookSettingsTab>('layout')
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(!prefs.focusMode)

  const [selectionState, setSelectionState] = useState<EbookSelectionState | null>(null)
  const [noteDraftSelection, setNoteDraftSelection] = useState<EbookSelectionState | null>(null)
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
  const [dictLookup, setDictLookup] = useState<{ word: string; context: string; page: number } | null>(null)
  const [quoteCardTarget, setQuoteCardTarget] = useState<{ text: string; note?: string; page: number } | null>(null)
  const [rsvpOpen, setRsvpOpen] = useState(false)
  const [rsvpText, setRsvpText] = useState('')
  const [replaceRulesOpen, setReplaceRulesOpen] = useState(false)
  const [autoScrollPlaying, setAutoScrollPlaying] = useState(true)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchProgress, setSearchProgress] = useState(0)
  const searchAbortRef = useRef(0)

  const [ttsOpen, setTtsOpen] = useState(false)
  const [ttsSentences, setTtsSentences] = useState<string[]>([])
  const speech = useSpeech()

  const translation = useEbookTranslation({
    book: activeBook,
    foliateBook,
    currentSection,
    config: aiConfig,
  })

  const translatedPagesRef = useRef<Map<number, TranslatedPage>>(translation.translatedPages)
  const translationDisplayRef = useRef<TranslationDisplayMode>(translation.displayMode)
  const bionicRef = useRef(prefs.bionicReading)
  useEffect(() => {
    translatedPagesRef.current = translation.translatedPages
    translationDisplayRef.current = translation.displayMode
    bionicRef.current = prefs.bionicReading
  }, [prefs.bionicReading, translation.displayMode, translation.translatedPages])

  const immersive = isCompact || prefs.focusMode
  const immersiveRef = useRef(immersive)
  const flowModeRef = useRef(flowMode)
  useEffect(() => {
    immersiveRef.current = immersive
    flowModeRef.current = flowMode
  }, [flowMode, immersive])

  const tocItems = useMemo(() => convertFoliateToc(foliateBook.toc), [foliateBook.toc])
  const themeMeta = readerThemeMeta(prefs.readerTheme)

  const revealChrome = useCallback(() => {
    setChromeVisible(true)
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(() => {
      if (immersiveRef.current) setChromeVisible(false)
    }, IDLE_HIDE_MS)
  }, [])

  const chromeBusy =
    settingsOpen ||
    shortcutsOpen ||
    ttsOpen ||
    panelOpen ||
    shareOpen ||
    Boolean(footnotePopup) ||
    Boolean(selectionAi) ||
    Boolean(noteDraftSelection) ||
    Boolean(editingHighlight) ||
    Boolean(selectionState)

  const showChrome = !immersive || chromeVisible || chromeBusy

  useEffect(() => {
    if (!immersive || !chromeVisible || chromeBusy) return
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(() => {
      if (immersiveRef.current) setChromeVisible(false)
    }, IDLE_HIDE_MS)
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    }
  }, [chromeBusy, chromeVisible, currentSection, immersive])

  useEffect(() => {
    if (!prefs.focusMode || isCompact) return
    const handleMove = (event: PointerEvent) => {
      if (event.clientY < 76 || event.clientY > window.innerHeight - 76) {
        revealChrome()
      }
    }
    window.addEventListener('pointermove', handleMove, { passive: true })
    return () => window.removeEventListener('pointermove', handleMove)
  }, [isCompact, prefs.focusMode, revealChrome])

  const toggleFocus = useCallback(() => {
    const next = !prefs.focusMode
    update({ focusMode: next })
    setChromeVisible(!next)
  }, [prefs.focusMode, update])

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
      renderer.setAttribute('margin', isCompact ? '20px' : '34px')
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

  // Re-apply Bionic Reading cleanly whenever toggled or new documents load.
  useEffect(() => {
    if (!ready) return
    for (const [idx, doc] of Array.from(loadedDocsRef.current.entries())) {
      if (!doc.defaultView || !doc.body?.isConnected) {
        loadedDocsRef.current.delete(idx)
        continue
      }
      applyBionicToDocument(doc, prefs.bionicReading)
    }
  }, [prefs.bionicReading, ready])

  // Auto-scroll when scrolled flow mode and autoScrollSpeed > 0.
  useEffect(() => {
    if (!ready || flowMode !== 'scrolled' || prefs.autoScrollSpeed <= 0 || !autoScrollPlaying) return
    const renderer = viewRef.current?.renderer
    if (!renderer) return
    let raf = 0
    let last = performance.now()
    const pxPerSec = 38 * prefs.autoScrollSpeed
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const scrollEl =
        (renderer.shadowRoot?.querySelector('[part="filter"], div[style*="overflow"], main') as HTMLElement | null) ??
        renderer
      if (scrollEl && typeof scrollEl.scrollTop === 'number') {
        scrollEl.scrollTop += pxPerSec * dt
      }
      raf = window.requestAnimationFrame(step)
    }
    raf = window.requestAnimationFrame(step)
    const pauseOnUser = () => setAutoScrollPlaying(false)
    const hostEl = hostRef.current
    hostEl?.addEventListener('wheel', pauseOnUser, { passive: true })
    hostEl?.addEventListener('touchstart', pauseOnUser, { passive: true })
    return () => {
      window.cancelAnimationFrame(raf)
      hostEl?.removeEventListener('wheel', pauseOnUser)
      hostEl?.removeEventListener('touchstart', pauseOnUser)
    }
  }, [autoScrollPlaying, flowMode, prefs.autoScrollSpeed, ready])

  // Re-apply live AI translation overlays whenever translation rows or display mode changes.
  useEffect(() => {
    if (!ready) return
    let touched = false
    for (const [idx, doc] of Array.from(loadedDocsRef.current.entries())) {
      if (!doc.defaultView || !doc.body?.isConnected) {
        loadedDocsRef.current.delete(idx)
        continue
      }
      applyEbookTranslationToDoc(doc, translation.translatedPages.get(idx + 1), translation.displayMode)
      touched = true
    }
    if (touched) {
      applyRendererLayout()
    }
  }, [applyRendererLayout, ready, translation.displayMode, translation.translatedPages])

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
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
    }
  }, [])

  // Mount and wire `<foliate-view>` custom element.
  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    let cancelled = false
    let mountedView: FoliateViewElement | null = null
    const loadedDocs = loadedDocsRef.current
    loadedDocs.clear()

    void (async () => {
      const [{ Overlayer }, { FootnoteHandler }] = await Promise.all([
        import('@/lib/foliate/overlayer.js'),
        import('@/lib/foliate/footnotes.js'),
        import('@/lib/foliate/view.js'),
      ])
      if (cancelled) return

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

        loadedDocsRef.current.set(index, doc)
        // Apply live AI translation immediately if active for this section.
        if (translationDisplayRef.current !== 'original') {
          applyEbookTranslationToDoc(
            doc,
            translatedPagesRef.current.get(index + 1),
            translationDisplayRef.current,
          )
        }
        if (bionicRef.current) {
          applyBionicToDocument(doc, true)
        }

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

        let touchStartX = 0
        let touchStartY = 0
        let touchStartAt = 0
        let lastSwipeAt = 0

        doc.addEventListener(
          'touchstart',
          (te) => {
            if (te.touches.length !== 1) return
            touchStartX = te.touches[0].clientX
            touchStartY = te.touches[0].clientY
            touchStartAt = Date.now()
          },
          { passive: true },
        )

        doc.addEventListener(
          'touchend',
          (te) => {
            window.setTimeout(handleSelect, 65)
            if (te.changedTouches.length !== 1) return
            if (flowModeRef.current === 'scrolled') return
            const selText = doc.defaultView?.getSelection()?.toString().trim()
            if (selText) return
            const dx = te.changedTouches[0].clientX - touchStartX
            const dy = te.changedTouches[0].clientY - touchStartY
            const dt = Date.now() - touchStartAt
            if (dt < 550 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
              lastSwipeAt = Date.now()
              if (dx < 0) void view.goRight()
              else void view.goLeft()
            }
          },
          { passive: true },
        )

        doc.addEventListener('mouseup', () => window.setTimeout(handleSelect, 25))

        // Unified tap zones inside the iframe: left/right turn page, center toggles HUD on mobile/focus.
        doc.addEventListener('click', (ev) => {
          if (Date.now() - lastSwipeAt < 350) return
          const target = ev.target as Element | null
          if (target?.closest('a, button, input, label, summary, [role="button"]')) return
          const selText = doc.defaultView?.getSelection()?.toString().trim()
          if (selText) return

          const frameEl = doc.defaultView?.frameElement as HTMLElement | null
          const frameLeft = frameEl?.getBoundingClientRect().left ?? 0
          const ratio = (frameLeft + ev.clientX) / Math.max(1, window.innerWidth)

          if (flowModeRef.current !== 'scrolled' && ratio < 0.2) {
            void view.goLeft()
          } else if (flowModeRef.current !== 'scrolled' && ratio > 0.8) {
            void view.goRight()
          } else if (immersiveRef.current) {
            setChromeVisible((prev) => {
              if (!prev) {
                if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current)
                idleTimerRef.current = window.setTimeout(() => {
                  if (immersiveRef.current) setChromeVisible(false)
                }, IDLE_HIDE_MS)
              }
              return !prev
            })
          }
        })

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

      for (const h of highlightListRef.current) {
        if (h.cfi) {
          void view.addAnnotation({ value: h.cfi, color: h.color }).catch(() => undefined)
        }
      }
    })()

    return () => {
      cancelled = true
      loadedDocs.clear()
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
      if (
        settingsOpen ||
        shortcutsOpen ||
        noteDraftSelection ||
        editingHighlight ||
        selectionAi ||
        shareOpen ||
        footnotePopup
      ) {
        return
      }
      if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === 'j') {
        event.preventDefault()
        void viewRef.current?.goRight()
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp' || event.key === 'k') {
        event.preventDefault()
        void viewRef.current?.goLeft()
      } else if (event.key === ' ') {
        event.preventDefault()
        if (event.shiftKey) void viewRef.current?.goLeft()
        else void viewRef.current?.next()
      } else if (event.key === '/' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        setPanelOpen(true)
        setPanelTab('search')
      } else if (event.key.toLowerCase() === 'a' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        setPanelOpen((open) => (open && panelTab === 'ai' ? false : true))
        setPanelTab('ai')
      } else if (event.key.toLowerCase() === 'b' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        void handleToggleBookmark()
      } else if (event.key.toLowerCase() === 't' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        void handleOpenTts()
      } else if (event.key.toLowerCase() === 'z' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        toggleFocus()
      } else if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        void toggleFullscreen()
      } else if (event.key === 'Escape') {
        setSelectionState(null)
        setFootnotePopup(null)
        setSettingsOpen(false)
        setPanelOpen(false)
        if (prefs.focusMode) {
          update({ focusMode: false })
          setChromeVisible(true)
        }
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

  const startTtsForSection = useCallback(
    async (oneBasedSection: number) => {
      const text = await getSectionText(oneBasedSection)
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
          if (prefs.autoTurn && oneBasedSection < totalSections && viewRef.current) {
            void viewRef.current.goTo(oneBasedSection).then(() => {
              void startTtsForSection(oneBasedSection + 1)
            })
          }
        },
      })
    },
    [getSectionText, prefs.autoTurn, prefs.ttsRate, prefs.ttsVoice, speech, totalSections],
  )

  const handleOpenTts = async () => {
    if (ttsOpen) {
      speech.stop()
      setTtsOpen(false)
      return
    }
    setTtsOpen(true)
    await startTtsForSection(currentSection)
  }

  const togglePanelTab = (tab: EbookTab) => {
    if (panelOpen && panelTab === tab) {
      setPanelOpen(false)
    } else {
      setPanelTab(tab)
      setPanelOpen(true)
    }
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
      startTranslation: (opts) => {
        void translation.startTranslation(opts)
      },
      transformPageBlocks: (page, instruction, targetLang) =>
        translation.transformPageBlocks(page, instruction, targetLang),
      restoreOriginal: (lang) => translation.clearTranslations(lang),
      getTranslationStatus: () => ({
        translatedCount: translation.translatedCount,
        totalPages: totalSections,
        lang: translation.activeLang,
        display: translation.displayMode,
        running: Boolean(translation.job?.running),
      }),
    }),
    [
      activeBook,
      book.id,
      currentCfi,
      currentSection,
      getSectionText,
      isOwnedLibraryBook,
      tocItems,
      totalSections,
      translation,
      user,
    ],
  )

  const toSelectionPayload = (sel: EbookSelectionState): SelectionPayload => {
    const below = sel.anchorRect.top < 104
    return {
      page: sel.sectionIndex + 1,
      text: sel.text,
      rects: [],
      top: clamp(below ? sel.anchorRect.bottom + 10 : sel.anchorRect.top - 10, 62, window.innerHeight - 80),
      left: clamp(sel.anchorRect.left, 152, window.innerWidth - 152),
      below,
    }
  }

  const selectionPayload = useMemo(
    () => (selectionState ? toSelectionPayload(selectionState) : null),
    [selectionState],
  )

  const noteDraftPayload = useMemo(
    () => (noteDraftSelection ? toSelectionPayload(noteDraftSelection) : null),
    [noteDraftSelection],
  )

  const effectiveWarmth = prefs.autoWarm
    ? Math.max(prefs.warmth, eveningWarmth())
    : prefs.warmth

  const shellStyle = {
    '--page-brightness': String(prefs.brightness),
    '--warmth': String(effectiveWarmth),
    background: themeMeta.page,
    color: themeMeta.ink,
  } as CSSProperties

  const pageFilterStyle: CSSProperties = {
    filter: `brightness(${prefs.brightness})`,
  }

  const progressPct = Math.round(fraction * 100)
  const readAloudActive = ttsOpen || speech.state.speaking || speech.state.paused
  const showTranslationBanner =
    Boolean(translation.job) || translation.translatedCount > 0

  const handleOpenRsvp = useCallback(async () => {
    const text = await getSectionText(currentSection)
    if (!text.trim()) {
      toast.info('Phần hiện tại chưa có đủ văn bản để phát RSVP.')
      return
    }
    setRsvpText(text)
    setRsvpOpen(true)
  }, [currentSection, getSectionText])

  const handleExportBookNotes = useCallback(() => {
    const md = exportBookNotesMarkdown(activeBook, highlightList, bookmarkList, 'section')
    downloadTextFile(notesMarkdownFilename(activeBook.title), md, 'text/markdown;charset=utf-8')
    toast.success('Đã xuất ghi chú chuẩn Obsidian (.md)')
  }, [activeBook, bookmarkList, highlightList])

  const moreOptions: DropdownOption[] = [
    ...(!isFixedLayout
      ? [
          {
            label: '1 cột — Trang đơn gọn mắt',
            icon: <BookOpen size={14} />,
            checked: flowMode === 'paginated-single',
            onSelect: () => updateFlowMode('paginated-single'),
          },
          {
            label: '2 cột — Đọc như sách giấy mở đôi',
            icon: <Columns2 size={14} />,
            checked: flowMode === 'paginated-spread',
            onSelect: () => updateFlowMode('paginated-spread'),
          },
          {
            label: 'Cuộn dọc — Trượt liền mạch',
            icon: <ScrollText size={14} />,
            checked: flowMode === 'scrolled',
            onSelect: () => updateFlowMode('scrolled'),
          },
        ]
      : []),
    {
      label: 'Đọc nhanh RSVP',
      icon: <Zap size={14} />,
      onSelect: () => void handleOpenRsvp(),
      separatorBefore: !isFixedLayout,
    },
    ...(isConvertibleText
      ? [
          {
            label: 'Quy tắc thay thế Convert',
            icon: <Wand2 size={14} />,
            onSelect: () => setReplaceRulesOpen(true),
          },
        ]
      : []),
    {
      label: readAloudActive ? 'Dừng đọc to (T)' : 'Đọc to (T)',
      icon: <Volume2 size={14} />,
      checked: readAloudActive,
      onSelect: () => void handleOpenTts(),
    },
    {
      label: prefs.focusMode ? 'Thoát đọc tối giản (Z)' : 'Chế độ đọc tối giản (Z)',
      icon: <Focus size={14} />,
      checked: prefs.focusMode,
      onSelect: toggleFocus,
    },
    {
      label: fullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình (F)',
      icon: fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />,
      onSelect: () => void toggleFullscreen(),
    },
    {
      label: 'Phím tắt trình đọc',
      icon: <Keyboard size={14} />,
      onSelect: () => setShortcutsOpen(true),
    },
    ...(isOwnedLibraryBook
      ? [
          ...(!embedded
            ? [
                {
                  label: 'Đọc song song (2 sách)',
                  icon: <Columns2 size={14} />,
                  onSelect: () => navigate(`/parallel?left=${book.id}`),
                  separatorBefore: true,
                },
              ]
            : []),
          {
            label: 'Xuất ghi chú (.md)',
            icon: <Download size={14} />,
            onSelect: handleExportBookNotes,
            separatorBefore: embedded,
          },
          {
            label: 'Chia sẻ link rút gọn',
            icon: <Share2 size={14} />,
            onSelect: () => setShareOpen(true),
          },
        ]
      : []),
    {
      label: `Tải tệp ${fmtMeta.label} xuống`,
      icon: <Download size={14} />,
      onSelect: () => void downloadBook(activeBook),
      separatorBefore: !isOwnedLibraryBook,
    },
  ]

  const panelCounts: Record<EbookTab, number | null> = {
    toc: tocItems.length || totalSections,
    search: searchHits.length || null,
    marks: bookmarkList.length || null,
    notes: highlightList.length || null,
    ai: translation.translatedCount > 0 ? translation.translatedCount : null,
  }

  return (
    <div
      className={cn(
        'reader-shell relative flex flex-col overflow-hidden select-none',
        embedded ? 'h-full' : 'h-dvh',
      )}
      data-reader-theme={prefs.readerTheme}
      data-tone={themeMeta.tone}
      data-focus={prefs.focusMode ? 'true' : 'false'}
      data-chrome={immersive ? 'overlay' : 'inline'}
      style={shellStyle}
    >
      {/* Unified Top Bar: ultra-clean on mobile (Back + Title + Bookmark + More), spacious on desktop */}
      <header
        className={cn(
          'reader-surface z-30 flex h-[calc(54px+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b px-1.5 pt-[env(safe-area-inset-top)] transition-all duration-300 sm:gap-1.5 sm:px-3',
          immersive && 'absolute inset-x-0 top-0 border-b-0 shadow-[0_20px_50px_-36px_rgba(0,0,0,0.65)]',
          immersive && !showChrome && 'pointer-events-none -translate-y-[110%] opacity-0',
        )}
      >
        {!embedded && (
          <Link
            to="/"
            className="reader-btn h-10 w-10 shrink-0"
            title="Quay lại thư viện"
            aria-label="Quay lại thư viện"
          >
            <ArrowLeft size={19} />
          </Link>
        )}

        <IconButton
          className="reader-btn hidden h-9 w-9 shrink-0 md:inline-flex"
          label="Mục lục & bảng điều khiển"
          active={panelOpen && panelTab === 'toc'}
          data-active={panelOpen && panelTab === 'toc'}
          onClick={() => togglePanelTab('toc')}
        >
          <List size={17} />
        </IconButton>

        <div className="min-w-0 flex-1 pr-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                'hidden shrink-0 rounded-full border px-1.5 py-0.5 text-[8.5px] font-bold tracking-wider sm:inline-flex',
                fmtMeta.badgeClass,
              )}
            >
              {fmtMeta.label}
            </span>
            <h1 className="truncate font-display text-[13.5px] font-semibold leading-tight tracking-[-0.01em]">
              {activeBook.title}
            </h1>
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[10.5px] reader-muted">
            <span className="truncate">{chapterLabel || activeBook.author}</span>
            <span className="shrink-0 opacity-45">·</span>
            <span className="shrink-0 tabular-nums">{progressPct}%</span>
          </p>
        </div>

        {canGoBack && (
          <button
            type="button"
            onClick={() => viewRef.current?.history.back()}
            title="Quay lại vị trí trước"
            aria-label="Quay lại vị trí trước"
            className="reader-btn inline-flex h-8 shrink-0 items-center gap-1 border border-[var(--reader-line)] px-2 text-[10px] font-medium"
          >
            <CornerUpLeft size={13} />
            <span className="hidden sm:inline">Quay lại</span>
          </button>
        )}

        {/* Desktop-only layout switcher */}
        {!isFixedLayout && (
          <div className="hidden items-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-hover)]/60 p-0.5 lg:flex">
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

        {/* Desktop primary controls (on mobile these live cleanly in MobileReaderDock!) */}
        <button
          type="button"
          onClick={() => togglePanelTab('ai')}
          aria-label="Trợ lý AI & Dịch (A)"
          data-active={panelOpen && panelTab === 'ai'}
          className={cn(
            'reader-btn hidden h-9 shrink-0 items-center gap-1.5 px-2.5 text-[11.5px] font-semibold md:inline-flex',
            panelOpen && panelTab === 'ai'
              ? 'border border-accent/35 bg-accent-soft text-accent-text'
              : 'border border-[var(--reader-line)] bg-[var(--reader-hover)]/70',
          )}
        >
          <Sparkles
            size={14}
            className={cn('text-accent-text', translation.job?.running && 'animate-pulse')}
          />
          <span>AI</span>
          {translation.translatedCount > 0 && (
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          )}
        </button>

        <IconButton
          className="reader-btn hidden h-9 w-9 md:inline-flex"
          label="Tuỳ chỉnh trình đọc"
          active={settingsOpen}
          data-active={settingsOpen}
          onClick={() => {
            setSettingsTab('layout')
            setSettingsOpen(true)
          }}
        >
          <Type size={17} />
        </IconButton>

        <IconButton
          className="reader-btn hidden h-9 w-9 md:inline-flex"
          label="Tìm kiếm trong sách (/)"
          active={panelOpen && panelTab === 'search'}
          data-active={panelOpen && panelTab === 'search'}
          onClick={() => togglePanelTab('search')}
        >
          <Search size={17} />
        </IconButton>

        {/* Always-accessible Bookmark & More Menu on both Mobile & Desktop */}
        <IconButton
          className={cn('reader-btn h-9 w-9 shrink-0', currentBookmark && 'text-accent')}
          label={currentBookmark ? 'Bỏ dấu trang (B)' : 'Đánh dấu trang (B)'}
          onClick={() => void handleToggleBookmark()}
        >
          <BookmarkIcon size={17} fill={currentBookmark ? 'currentColor' : 'none'} />
        </IconButton>

        <Dropdown
          label="Tuỳ chọn khác"
          options={moreOptions}
          trigger={<MoreHorizontal size={18} />}
          triggerClassName="reader-btn h-9 w-9 shrink-0 justify-center rounded-full"
          menuClassName="w-64"
        />
      </header>

      {/* Main Content + Side Panel */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Reading Viewport */}
        <div
          className="relative flex min-w-0 flex-1 items-stretch justify-center overflow-hidden"
          style={pageFilterStyle}
        >
          {!ready && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3">
              <Spinner className="h-7 w-7" />
              <p className="text-[12px] reader-muted">Đang dàn trang {fmtMeta.label}…</p>
            </div>
          )}

          {/* Compact live AI Translation / Bilingual Strip */}
          {showTranslationBanner && (
            <div
              className={cn(
                'reader-surface absolute left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] shadow-md transition-all duration-300',
                immersive && showChrome
                  ? 'top-[calc(62px+env(safe-area-inset-top))]'
                  : 'top-[calc(10px+env(safe-area-inset-top))]',
              )}
            >
              <Languages size={13} className="shrink-0 text-accent" />
              {translation.job ? (
                <>
                  <span className="font-medium tabular-nums">
                    {translation.job.running
                      ? `Đang dịch ${translation.job.done}/${translation.job.total}`
                      : 'Tạm dừng dịch'}
                  </span>
                  <button
                    type="button"
                    onClick={translation.togglePause}
                    className="rounded-full bg-[var(--reader-hover)] px-2 py-0.5 font-medium"
                  >
                    {translation.job.paused ? 'Tiếp' : 'Tạm dừng'}
                  </button>
                  <button
                    type="button"
                    onClick={translation.cancelTranslation}
                    className="rounded-full px-1.5 py-0.5 text-red-500"
                    aria-label="Huỷ dịch"
                  >
                    <X size={12} />
                  </button>
                </>
              ) : (
                <div className="flex items-center gap-0.5">
                  {(
                    [
                      { id: 'original', label: 'Gốc' },
                      { id: 'translated', label: 'Bản dịch' },
                      { id: 'bilingual', label: 'Song ngữ' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => translation.setDisplayMode(m.id)}
                      className={cn(
                        'rounded-full px-2 py-0.5 font-medium transition',
                        translation.displayMode === m.id
                          ? 'bg-accent text-white'
                          : 'reader-muted hover:text-current',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div ref={hostRef} className="h-full w-full" />

          {/* Desktop subtle Left / Right turn buttons on paginated mode */}
          {flowMode !== 'scrolled' && (
            <>
              <button
                type="button"
                aria-label="Trang trước"
                onClick={(e) => {
                  e.stopPropagation()
                  void viewRef.current?.goLeft()
                }}
                className="group absolute inset-y-12 left-0 z-20 hidden w-14 items-center justify-start pl-2 opacity-0 transition hover:opacity-100 focus:opacity-100 md:flex"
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
                className="group absolute inset-y-12 right-0 z-20 hidden w-14 items-center justify-end pr-2 opacity-0 transition hover:opacity-100 focus:opacity-100 md:flex"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)]/90 shadow-md backdrop-blur">
                  <ChevronRight size={18} />
                </span>
              </button>
            </>
          )}

          {/* Eye-care warmth overlay (identical to PDF Reader) */}
          <div className="reader-warmth" aria-hidden="true" />

          {/* Minimal top progress hairline when HUD is hidden / focus mode */}
          {immersive && !showChrome && (
            <>
              <div
                className="reader-focus-progress"
                style={{ transform: `scaleX(${fraction})` }}
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={revealChrome}
                className="reader-focus-pill"
                aria-label="Hiện thanh điều khiển"
              >
                <span className="tabular-nums">{progressPct}%</span>
                <span className="reader-focus-pill-track" aria-hidden="true">
                  <span style={{ width: `${progressPct}%` }} />
                </span>
              </button>
            </>
          )}

          {/* Unified Floating TTS Player */}
          <UnifiedTtsBar
            open={ttsOpen}
            mobileDockVisible={isCompact && showChrome}
            paused={speech.state.paused || !speech.state.speaking}
            statusLabel={
              speech.state.sentence
                ? `Phần ${currentSection}/${totalSections} · Câu ${speech.state.index + 1}/${Math.max(1, ttsSentences.length)}`
                : `Đang chuẩn bị phần ${currentSection}…`
            }
            sentence={speech.state.sentence}
            rate={prefs.ttsRate}
            onTogglePause={() => {
              if (speech.state.speaking) {
                speech.togglePause()
              } else if (ttsSentences.length > 0) {
                speech.start(ttsSentences, {
                  rate: prefs.ttsRate,
                  voiceUri: prefs.ttsVoice,
                })
              } else {
                void startTtsForSection(currentSection)
              }
            }}
            onPrev={() => speech.previous()}
            onNext={() => speech.next()}
            onClose={() => {
              speech.stop()
              setTtsOpen(false)
            }}
          />

          {/* Mobile Thumb-Zone Bottom Dock (zero duplication with top header!) */}
          <MobileReaderDock
            visible={showChrome}
            progressPercent={progressPct}
            rangeMin={0}
            rangeMax={1000}
            rangeValue={Math.round(fraction * 1000)}
            onRangeChange={(val) => {
              const next = val / 1000
              setFraction(next)
              void viewRef.current?.goToFraction(next)
            }}
            progressLabel={`${progressPct}%`}
            onTapProgress={() => togglePanelTab('toc')}
            onPrev={() => void viewRef.current?.goLeft()}
            onNext={() => void viewRef.current?.goRight()}
            actions={[
              {
                id: 'toc',
                label: 'Mục lục',
                icon: <List size={17} />,
                active: panelOpen && panelTab !== 'search' && panelTab !== 'ai',
                onClick: () => togglePanelTab('toc'),
              },
              {
                id: 'search',
                label: 'Tìm',
                icon: <Search size={17} />,
                active: panelOpen && panelTab === 'search',
                onClick: () => togglePanelTab('search'),
              },
              {
                id: 'settings',
                label: 'Giao diện',
                icon: <Type size={17} />,
                active: settingsOpen,
                onClick: () => {
                  setSettingsTab('layout')
                  setSettingsOpen(true)
                },
              },
              {
                id: 'ai',
                label: 'AI',
                icon: (
                  <Sparkles
                    size={17}
                    className={cn(translation.job?.running && 'animate-pulse text-accent')}
                  />
                ),
                active: panelOpen && panelTab === 'ai',
                badgeDot: translation.translatedCount > 0,
                onClick: () => togglePanelTab('ai'),
              },
            ]}
          />
        </div>

        {/* Backdrop Scrim for Mobile Navigation Drawer */}
        {panelOpen && (
          <div
            className="absolute inset-0 z-40 bg-black/35 backdrop-blur-[2px] animate-fade md:hidden"
            onClick={() => setPanelOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Unified Right Navigation Drawer (TOC, Search, Bookmarks, Notes, AI) */}
        <aside
          className={cn(
            'reader-panel absolute inset-y-0 right-0 z-50 flex w-[90vw] flex-col border-l pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-[transform,max-width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
            panelTab === 'ai' ? 'max-w-[440px]' : 'max-w-[380px]',
            panelOpen ? 'translate-x-0' : 'pointer-events-none translate-x-full',
          )}
          aria-label="Bảng điều hướng sách"
          aria-hidden={!panelOpen}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--reader-line)] px-4 py-3">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] reader-muted">
                {fmtMeta.label} · {progressPct}%
              </p>
              <p className="mt-0.5 truncate font-display text-[14px] font-semibold">
                {chapterLabel || `Phần ${currentSection} / ${totalSections}`}
              </p>
            </div>
            <IconButton
              className="reader-btn h-8 w-8 shrink-0"
              label="Đóng bảng"
              onClick={() => setPanelOpen(false)}
            >
              <X size={16} />
            </IconButton>
          </div>

          <div className="no-scrollbar flex shrink-0 border-b border-[var(--reader-line)]">
            {(
              [
                { id: 'toc', label: 'Mục lục', icon: List },
                { id: 'search', label: 'Tìm', icon: Search },
                { id: 'marks', label: 'Dấu trang', icon: BookmarkIcon },
                { id: 'notes', label: 'Ghi chú', icon: Highlighter },
                { id: 'ai', label: 'AI', icon: Sparkles },
              ] as const
            ).map((t) => {
              const active = panelTab === t.id
              const count = panelCounts[t.id]
              return (
                <button
                  key={t.id}
                  type="button"
                  data-active={active}
                  onClick={() => setPanelTab(t.id)}
                  className="reader-tab relative flex flex-1 flex-col items-center gap-1 py-2.5 transition-colors hover:text-[var(--reader-ink)]"
                >
                  <span className="relative">
                    <t.icon size={14.5} strokeWidth={active ? 2.2 : 1.75} />
                    {count !== null && count > 0 && (
                      <span className="absolute -right-3 -top-1.5 rounded-full bg-accent px-1 py-px text-[7.5px] font-semibold leading-tight text-white">
                        {count > 99 ? '99+' : count}
                      </span>
                    )}
                  </span>
                  <span className="text-[9.5px] font-medium">{t.label}</span>
                </button>
              )
            })}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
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
                    Chưa có dấu trang nào. Nhấn biểu tượng dấu trang để lưu nhanh.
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
                {(highlightList.length > 0 || bookmarkList.length > 0) && (
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider reader-muted">
                      {highlightList.length} ghi chú
                    </span>
                    <button
                      type="button"
                      onClick={handleExportBookNotes}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-2.5 py-1 text-[10.5px] font-medium hover:border-accent/40 hover:text-accent-text"
                    >
                      <Download size={11} />
                      Xuất .md (Obsidian)
                    </button>
                  </div>
                )}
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
                          if (isCompact) setPanelOpen(false)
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
                          icon={<Quote size={11} />}
                          onClick={() =>
                            setQuoteCardTarget({ text: h.text, note: h.note, page: h.page })
                          }
                          className="h-7 px-2 text-[10.5px]"
                        >
                          Thẻ ảnh
                        </Button>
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
                  if (isCompact) setPanelOpen(false)
                }}
                onSwitchToReflow={() => undefined}
                translationLang={translation.activeLang}
                onTranslationLangChange={translation.setActiveLang}
                translatedCount={translation.translatedCount}
                translationDisplay={translation.displayMode}
                translationJob={translation.job}
                onTranslatePage={() =>
                  void translation.startTranslation({
                    scope: 'current',
                    targetLang: translation.activeLang,
                  })
                }
                onTranslateBook={() =>
                  void translation.startTranslation({
                    scope: 'all',
                    targetLang: translation.activeLang,
                  })
                }
                onTogglePauseTranslation={translation.togglePause}
                onCancelTranslation={translation.cancelTranslation}
                onClearTranslations={() => void translation.clearTranslations()}
              />
            )}
          </div>
        </aside>
      </div>

      {/* Desktop Bottom Progress Bar (hidden on mobile where MobileReaderDock lives) */}
      <footer
        className={cn(
          'reader-surface z-30 hidden h-[44px] shrink-0 items-center gap-3 border-t px-5 transition-all duration-200 md:flex',
          immersive && 'absolute inset-x-0 bottom-0 border-t-0 shadow-[0_-18px_45px_-28px_rgba(0,0,0,0.45)]',
          immersive && !showChrome && 'pointer-events-none translate-y-full opacity-0',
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
          className="range flex-1"
          style={{ '--range-progress': `${progressPct}%` } as CSSProperties}
        />
        <span className="shrink-0 text-right text-[11px] font-semibold tabular-nums reader-muted">
          <span className="text-[var(--reader-ink)]">{progressPct}%</span> · Phần {currentSection}/
          {totalSections}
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

      {/* Unified Mobile-Safe Floating Selection Toolbar (shared with PDF Reader) */}
      {selectionState && selectionPayload && (
        <SelectionToolbar
          selection={selectionPayload}
          onCreate={(color) => void createHighlightFromSelection(selectionState, color)}
          onNote={() => {
            setNoteDraftSelection(selectionState)
            setSelectionState(null)
          }}
          onCopy={() => {
            void copyText(selectionState.text)
            toast.success('Đã sao chép đoạn chọn')
            setSelectionState(null)
          }}
          onLookup={() => {
            setDictLookup({
              word: selectionState.text,
              context: selectionState.text,
              page: selectionState.sectionIndex + 1,
            })
            setSelectionState(null)
          }}
          onQuoteCard={() => {
            setQuoteCardTarget({
              text: selectionState.text,
              page: selectionState.sectionIndex + 1,
            })
            setSelectionState(null)
          }}
          onTranslate={() => {
            setSelectionAi({ payload: selectionPayload, mode: 'translate' })
            setSelectionState(null)
          }}
          onAskAi={() => {
            setSelectionAi({ payload: selectionPayload, mode: 'ask' })
            setSelectionState(null)
          }}
        />
      )}

      {/* Unified 3-Tab Reader Settings Modal (Layout / Light / Voice — 100% Parity with PDF) */}
      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Tuỳ chỉnh trình đọc"
        description={`Áp dụng ngay cho ${fmtMeta.longLabel}.`}
        size="lg"
        footer={
          <Button size="sm" onClick={() => setSettingsOpen(false)}>
            Xong
          </Button>
        }
      >
        <div className="mb-5 flex items-center gap-1 rounded-full border border-line bg-surface-2/70 p-1">
          {(
            [
              { id: 'layout', label: 'Bố cục', icon: Type },
              { id: 'light', label: 'Ánh sáng', icon: Sun },
              { id: 'voice', label: 'Đọc to', icon: Volume2 },
            ] as const
          ).map((item) => {
            const active = settingsTab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSettingsTab(item.id)}
                aria-pressed={active}
                className={cn(
                  'flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[11.5px] font-medium transition-all',
                  active ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink-soft',
                )}
              >
                <item.icon size={13} />
                {item.label}
              </button>
            )
          })}
        </div>

        {settingsTab === 'layout' && (
          <div className="space-y-4">
            {!isFixedLayout && (
              <div>
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Chế độ dàn trang
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'paginated-single', label: '1 cột', hint: 'Lật trang gọn mắt', icon: BookOpen },
                      { id: 'paginated-spread', label: '2 cột', hint: 'Mở đôi màn lớn', icon: Columns2 },
                      { id: 'scrolled', label: 'Cuộn dọc', hint: 'Trượt liền mạch', icon: ScrollText },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => updateFlowMode(opt.id)}
                      className={cn(
                        'flex flex-col items-start gap-1 rounded-2xl border p-3 text-left transition',
                        flowMode === opt.id
                          ? 'border-accent/50 bg-accent-soft text-accent-text'
                          : 'border-line bg-surface-2/50 text-ink hover:border-ink/20',
                      )}
                    >
                      <opt.icon size={15} />
                      <span className="text-[11.5px] font-semibold">{opt.label}</span>
                      <span className="text-[9.5px] text-muted">{opt.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!isFixedLayout && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                      Kiểu chữ
                    </p>
                    <div className="grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-2/70 p-0.5">
                      {(
                        [
                          { id: 'serif', label: 'Kinh điển' },
                          { id: 'sans', label: 'Hiện đại' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => update({ reflowFont: f.id })}
                          className={cn(
                            'h-8 rounded-full text-[11px] font-medium transition',
                            prefs.reflowFont === f.id
                              ? 'bg-surface text-ink shadow-xs'
                              : 'text-muted',
                          )}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                      Căn lề
                    </p>
                    <div className="grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-2/70 p-0.5">
                      <button
                        type="button"
                        onClick={() => updateTextAlign('justify')}
                        className={cn(
                          'inline-flex h-8 items-center justify-center gap-1 rounded-full text-[11px] font-medium transition',
                          textAlign === 'justify' ? 'bg-surface text-ink shadow-xs' : 'text-muted',
                        )}
                      >
                        <AlignJustify size={12} /> Đều
                      </button>
                      <button
                        type="button"
                        onClick={() => updateTextAlign('left')}
                        className={cn(
                          'inline-flex h-8 items-center justify-center gap-1 rounded-full text-[11px] font-medium transition',
                          textAlign === 'left' ? 'bg-surface text-ink shadow-xs' : 'text-muted',
                        )}
                      >
                        <AlignLeft size={12} /> Trái
                      </button>
                    </div>
                  </div>
                </div>

                <div className="space-y-3.5 rounded-2xl border border-line bg-surface-2/50 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-medium text-ink">
                      Cỡ chữ ({prefs.reflowSize}px)
                    </span>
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

                  <EbookSettingSlider
                    label="Giãn dòng"
                    value={prefs.reflowLeading}
                    min={1.3}
                    max={2.2}
                    step={0.05}
                    display={prefs.reflowLeading.toFixed(2)}
                    onChange={(v) => update({ reflowLeading: v })}
                  />

                  <EbookSettingSlider
                    label="Độ rộng cột đọc"
                    value={prefs.reflowWidth}
                    min={480}
                    max={960}
                    step={20}
                    display={`${prefs.reflowWidth}px`}
                    onChange={(v) => update({ reflowWidth: v })}
                  />
                </div>
              </>
            )}

            <EbookSettingToggle
              title="Chế độ đọc tối giản"
              hint="Ẩn thanh công cụ, chạm giữa trang để bật lại."
              checked={prefs.focusMode}
              onChange={toggleFocus}
            />

            <EbookSettingToggle
              title="Đọc nhanh Bionic Reading"
              hint="Tô đậm phần đầu từ (hỗ trợ chuẩn tiếng Việt) giúp mắt lướt nhanh."
              checked={prefs.bionicReading}
              onChange={() => update({ bionicReading: !prefs.bionicReading })}
            />

            <EbookSettingToggle
              title="Thước kẻ dòng đọc"
              hint="Làm nổi bật vùng dòng đang đọc, hạn chế mỏi mắt khi nhảy dòng."
              checked={prefs.readingRuler}
              onChange={() => update({ readingRuler: !prefs.readingRuler })}
            />

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2/50 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-ink">Tự động cuộn (Cuộn dọc)</p>
                <p className="text-[10.5px] text-muted">Cuộn mượt rảnh tay khi bật chế độ Cuộn dọc.</p>
              </div>
              <div className="flex gap-1">
                {[0, 1, 2, 3].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => {
                      update({ autoScrollSpeed: spd })
                      if (spd > 0 && flowMode !== 'scrolled') updateFlowMode('scrolled')
                      setAutoScrollPlaying(spd > 0)
                    }}
                    className={cn(
                      'rounded-full border px-2 py-1 text-[10.5px] font-semibold',
                      prefs.autoScrollSpeed === spd
                        ? 'border-accent bg-accent-soft text-accent-text'
                        : 'border-line bg-surface text-muted',
                    )}
                  >
                    {spd === 0 ? 'Tắt' : `${spd}×`}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={<Zap size={13} />}
                onClick={() => {
                  setSettingsOpen(false)
                  void handleOpenRsvp()
                }}
              >
                Mở đọc nhanh RSVP
              </Button>
              {isConvertibleText && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Wand2 size={13} />}
                  onClick={() => {
                    setSettingsOpen(false)
                    setReplaceRulesOpen(true)
                  }}
                >
                  Quy tắc Convert TXT
                </Button>
              )}
            </div>
          </div>
        )}

        {settingsTab === 'light' && (
          <div className="space-y-4">
            <div>
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                Nền trang
              </p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {READER_THEMES.map((option) => {
                  const active = prefs.readerTheme === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => update({ readerTheme: option.id })}
                      aria-pressed={active}
                      className={cn(
                        'relative overflow-hidden rounded-xl border p-1 text-left transition-all',
                        active ? 'border-accent/60 ring-1 ring-accent/35' : 'border-line hover:border-ink/25',
                      )}
                    >
                      <span
                        className="flex aspect-[4/5] flex-col justify-between rounded-lg p-2"
                        style={{ background: option.page }}
                      >
                        <span className="space-y-1">
                          <span className="block h-[3px] w-3/4 rounded-full opacity-50" style={{ background: option.ink }} />
                          <span className="block h-[3px] w-full rounded-full opacity-25" style={{ background: option.ink }} />
                          <span className="block h-[3px] w-2/3 rounded-full opacity-25" style={{ background: option.ink }} />
                        </span>
                        <span className="text-[7px] font-semibold uppercase tracking-[0.12em] opacity-60" style={{ color: option.ink }}>
                          Aa
                        </span>
                      </span>
                      <span className="mt-1 block px-0.5 pb-0.5 text-center text-[9.5px] font-medium text-ink-soft">
                        {option.label}
                      </span>
                      {active && (
                        <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-white">
                          <Check size={9} />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-3.5 rounded-2xl border border-line bg-surface-2/50 p-3.5">
              <EbookSettingSlider
                label="Độ sáng trang"
                icon={<Sun size={13} />}
                value={prefs.brightness}
                min={0.45}
                max={1}
                step={0.01}
                display={`${Math.round(prefs.brightness * 100)}%`}
                onChange={(v) => update({ brightness: v })}
              />
              <EbookSettingSlider
                label="Ánh sáng ấm"
                icon={<Moon size={13} />}
                value={prefs.warmth}
                min={0}
                max={1}
                step={0.02}
                display={prefs.warmth === 0 ? 'Tắt' : `${Math.round(prefs.warmth * 100)}%`}
                onChange={(v) => update({ warmth: v })}
              />
            </div>

            <EbookSettingToggle
              title="Tự làm ấm sau hoàng hôn"
              hint="Tự giảm ánh sáng xanh sau 20h để bảo vệ mắt."
              checked={prefs.autoWarm}
              onChange={() => update({ autoWarm: !prefs.autoWarm })}
            />
          </div>
        )}

        {settingsTab === 'voice' && (
          <div className="space-y-4">
            <EbookSettingToggle
              title="Tự chuyển sang chương tiếp theo"
              hint="Đọc to liền mạch qua các phần tiếp theo."
              checked={prefs.autoTurn}
              onChange={() => update({ autoTurn: !prefs.autoTurn })}
            />

            <div className="space-y-2 rounded-2xl border border-line bg-surface-2/50 p-3.5">
              <EbookSettingSlider
                label="Tốc độ đọc to"
                icon={<Volume2 size={13} />}
                value={prefs.ttsRate}
                min={0.5}
                max={2}
                step={0.1}
                display={`${prefs.ttsRate.toFixed(1)}×`}
                onChange={(v) => update({ ttsRate: v })}
              />
              <p className="text-[10.5px] leading-relaxed text-muted">
                Giọng đọc dùng bộ tổng hợp của hệ điều hành. Trên iOS/Android, hãy cài giọng tiếng
                Việt để nghe tự nhiên nhất.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false)
                setShortcutsOpen(true)
              }}
              className="flex w-full items-center gap-2.5 rounded-2xl border border-line/80 bg-surface-2/50 p-3 text-left transition-colors hover:bg-surface-2"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                <Keyboard size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11.5px] font-semibold text-ink">
                  Phím tắt trình đọc
                </span>
                <span className="mt-0.5 block text-[9.5px] text-muted">
                  Lật trang, tìm kiếm, AI, đánh dấu, đọc tối giản
                </span>
              </span>
              <span className="text-[10px] text-muted">Xem</span>
            </button>
          </div>
        )}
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

      {/* Shared Highlight / Note Modals (identical to PDF Reader) */}
      <NoteDraftDialog
        selection={noteDraftPayload}
        onClose={() => setNoteDraftSelection(null)}
        onSave={(color, note) => {
          if (!noteDraftSelection) return
          const target = noteDraftSelection
          setNoteDraftSelection(null)
          void createHighlightFromSelection(target, color, note)
        }}
      />

      <EditHighlightDialog
        highlight={editingHighlight}
        onClose={() => setEditingHighlight(null)}
        onSave={(color, note) => {
          if (editingHighlight) void handleUpdateHighlight(editingHighlight, color, note)
        }}
        onDelete={() => {
          if (editingHighlight) void handleDeleteHighlight(editingHighlight)
        }}
      />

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

      <ReaderShortcutsModal
        open={shortcutsOpen}
        mode="ebook"
        onClose={() => setShortcutsOpen(false)}
      />

      <ShareBookModal book={shareOpen ? activeBook : null} onClose={() => setShareOpen(false)} />

      <ReadingRulerOverlay enabled={prefs.readingRuler} />

      {flowMode === 'scrolled' && (
        <AutoScrollFloatingBar
          speed={prefs.autoScrollSpeed}
          playing={autoScrollPlaying}
          mobileDockVisible={isCompact && showChrome}
          onTogglePlaying={() => setAutoScrollPlaying((p) => !p)}
          onCycleSpeed={() =>
            update({ autoScrollSpeed: prefs.autoScrollSpeed >= 3 ? 1 : prefs.autoScrollSpeed + 1 })
          }
          onClose={() => update({ autoScrollSpeed: 0 })}
        />
      )}

      <DictionaryModal
        open={Boolean(dictLookup)}
        word={dictLookup?.word ?? ''}
        context={dictLookup?.context ?? ''}
        bookId={book.id}
        bookTitle={activeBook.title}
        page={dictLookup?.page ?? currentSection}
        onClose={() => setDictLookup(null)}
      />

      <QuoteCardModal
        open={Boolean(quoteCardTarget)}
        quote={quoteCardTarget?.text ?? ''}
        note={quoteCardTarget?.note}
        bookTitle={activeBook.title}
        author={activeBook.author}
        locationLabel={quoteCardTarget ? `Phần ${quoteCardTarget.page}` : undefined}
        onClose={() => setQuoteCardTarget(null)}
      />

      <RsvpSpeedReaderModal
        open={rsvpOpen}
        title={`${activeBook.title} · Phần ${currentSection}`}
        text={rsvpText}
        onClose={() => setRsvpOpen(false)}
      />

      <ReplaceRulesModal
        open={replaceRulesOpen}
        bookId={book.id}
        onClose={() => setReplaceRulesOpen(false)}
        onApplied={() => {
          toast.success('Đã lưu quy tắc lọc/chuyển chữ Convert — đang áp dụng lại…')
          onReloadBook?.()
        }}
      />
    </div>
  )
}

function EbookSettingSlider({
  label,
  icon,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string
  icon?: ReactNode
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (value: number) => void
}) {
  const pct = ((value - min) / Math.max(0.0001, max - min)) * 100
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="flex items-center gap-1.5 font-medium text-ink">
          {icon && <span className="text-accent-text">{icon}</span>}
          {label}
        </span>
        <span className="tabular-nums text-muted">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="range"
        style={{ '--range-progress': `${pct}%` } as CSSProperties}
      />
    </label>
  )
}

function EbookSettingToggle({
  title,
  hint,
  checked,
  onChange,
}: {
  title: string
  hint: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2/50 px-3.5 py-2.5">
      <div className="min-w-0">
        <p className="text-[12px] font-semibold text-ink">{title}</p>
        <p className="text-[10.5px] text-muted">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={onChange}
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-accent' : 'bg-ink/20',
        )}
      >
        <span
          className={cn(
            'block h-5 w-5 rounded-full bg-white shadow transition-transform',
            checked && 'translate-x-5',
          )}
        />
      </button>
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
  const [expanded, setExpanded] = useState(true)
  const hasChildren = item.children.length > 0
  const isActive = Boolean(activeLabel && item.title === activeLabel)

  return (
    <div>
      <div className="flex items-center gap-0.5">
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="reader-btn h-6 w-6 shrink-0"
            aria-label={expanded ? 'Thu gọn mục' : 'Mở rộng mục'}
          >
            <ChevronDown
              size={12}
              className={cn('transition-transform', !expanded && '-rotate-90')}
            />
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => onSelect(item.href)}
          className={cn(
            'min-w-0 flex-1 truncate rounded-xl px-2.5 py-2 text-left text-[12px] transition',
            isActive
              ? 'bg-accent/15 font-semibold text-accent'
              : 'hover:bg-[var(--reader-hover)]',
          )}
        >
          {item.title}
        </button>
      </div>
      {hasChildren && expanded && (
        <div className="ml-4 border-l border-[var(--reader-line)] pl-1.5">
          <EbookTocTree items={item.children} activeLabel={activeLabel} onSelect={onSelect} />
        </div>
      )}
    </div>
  )
}

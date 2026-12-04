import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  ArrowLeft,
  Bookmark as BookmarkIcon,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Download,
  Focus,
  Keyboard,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Search,
  Settings2,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  Type,
  Volume2,
  X,
} from 'lucide-react'
import { ShareBookModal } from '@/components/cloud/ShareBookModal'
import { PagedView } from '@/components/reader/PagedView'
import { nextPage, previousPage } from '@/components/reader/paging'
import { ReflowView } from '@/components/reader/ReflowView'
import { ScrollView, type ViewHandle } from '@/components/reader/ScrollView'
import { ReaderPanel, type ReaderTab } from '@/components/reader/ReaderPanel'
import { ReaderSettingsDialog, ShortcutsDialog } from '@/components/reader/ReaderSettings'
import { SelectionAiModal } from '@/components/reader/SelectionAiModal'
import {
  EditHighlightDialog,
  NoteDraftDialog,
  SelectionToolbar,
} from '@/components/reader/SelectionToolbar'
import { BookCover } from '@/components/ui/BookCover'
import { IconButton } from '@/components/ui/Button'
import { Dropdown, type DropdownOption } from '@/components/ui/Dropdown'
import { useAiProfiles } from '@/lib/useAiProfiles'
import type { PdfAgentContext, SelectionAiMode } from '@/lib/aiPdfAgent'
import { useBookTranslation } from '@/lib/useBookTranslation'
import { analyzeDocument, describeInsight, inferOutline } from '@/lib/analysis'
import { useAuth } from '@/lib/authContext'
import { syncBookMetaToCloud } from '@/lib/cloudSync'
import {
  addReadingTime,
  db,
  downloadBook,
  markOpened,
  saveBookInsight,
  saveReadingProgress,
} from '@/lib/db'
import { useElementSize, useMediaQuery } from '@/lib/hooks'
import { extractOutline, extractPageText, findTextMatches } from '@/lib/pdf'
import {
  READER_VIEWS,
  readerThemeMeta,
  usePreferences,
  type ViewMode,
} from '@/lib/preferencesContext'
import {
  buildTextRanges,
  readFlowSelection,
  readSelection,
  splitIntoSentences,
  type SelectionPayload,
} from '@/lib/readerText'
import { getFurnitureProfile, type FurnitureProfile } from '@/lib/reflow'
import { useSpeech } from '@/lib/useSpeech'
import { useViewInsets } from '@/lib/useViewInsets'
import type {
  Book,
  Bookmark,
  DocumentInsight,
  Highlight,
  HighlightColor,
  PageSize,
  SearchHit,
  TocItem,
} from '@/lib/types'
import {
  buildSnippet,
  clamp,
  cn,
  copyText,
  formatNumber,
  isEditableTarget,
  uid,
} from '@/lib/utils'

const DEFAULT_SIZE: PageSize = { width: 595, height: 842 }
const NO_HIGHLIGHTS = new Map<number, Highlight[]>()

const VIEW_ICONS: Record<ViewMode, typeof List> = {
  scroll: List,
  single: BookOpen,
  spread: LayoutGrid,
  reflow: Type,
}

/** Chrome auto-hides after this long in minimal mode. */
const IDLE_HIDE_MS = 3300

/** Night-shift warmth applied automatically after sunset when enabled. */
function eveningWarmth() {
  const hour = new Date().getHours()
  return hour >= 19 || hour < 7 ? 0.5 : 0
}

interface ReaderProps {
  book: Book
  doc: PDFDocumentProxy
}

type HighlightRegistry = {
  set: (name: string, value: unknown) => void
  delete: (name: string) => void
}

type HighlightConstructor = new (...ranges: Range[]) => { add: (range: Range) => void }

export function Reader({ book, doc }: ReaderProps) {
  const navigate = useNavigate()
  const { prefs, update } = usePreferences()
  const { user } = useAuth()
  const { activeConfig: aiConfig } = useAiProfiles()
  const isOwnedLibraryBook = book.ownerId !== 'shared'
  const liveBook = useLiveQuery(
    async () => (isOwnedLibraryBook ? db.books.get(book.id) : undefined),
    [book.id, isOwnedLibraryBook],
  )
  const activeBook = liveBook ?? book
  const numPages = doc.numPages
  const initialPage = clamp(book.progress.page || 1, 1, numPages)
  const isCompact = useMediaQuery('(max-width: 767px)')
  const immersive = isCompact || prefs.focusMode
  const immersiveRef = useRef(immersive)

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
  const highlightsByPage = useMemo(() => {
    if (!highlights) return NO_HIGHLIGHTS
    const map = new Map<number, Highlight[]>()
    for (const highlight of highlights) {
      const list = map.get(highlight.page)
      if (list) list.push(highlight)
      else map.set(highlight.page, [highlight])
    }
    return map
  }, [highlights])

  const [sizes, setSizes] = useState<(PageSize | null)[]>(() => Array(numPages).fill(null))
  const [currentPage, setCurrentPage] = useState(initialPage)
  const [rotation, setRotation] = useState(0)
  const [jumpHistory, setJumpHistory] = useState<number[]>([])
  const [editingPage, setEditingPage] = useState(false)
  const [pageInput, setPageInput] = useState('')

  const zoom = prefs.zoom
  const zoomRef = useRef(prefs.zoom)
  useEffect(() => {
    zoomRef.current = prefs.zoom
  }, [prefs.zoom])

  const setZoom = useCallback(
    (value: number | ((current: number) => number)) => {
      const next = typeof value === 'function' ? value(zoomRef.current) : value
      const clamped = clamp(Math.round(next * 100) / 100, 0.7, 2.5)
      zoomRef.current = clamped
      update({ zoom: clamped })
    },
    [update],
  )

  const handleZoomStep = useCallback(
    (delta: number) => {
      setZoom((current) => current + delta)
    },
    [setZoom],
  )

  const [panelOpen, setPanelOpen] = useState(false)
  const [panelTab, setPanelTab] = useState<ReaderTab>('toc')
  const [tocState, setTocState] = useState<{
    doc: PDFDocumentProxy
    items: TocItem[]
    inferred: boolean
  } | null>(null)
  const toc = tocState?.doc === doc ? tocState.items : null
  const tocInferred = tocState?.doc === doc ? tocState.inferred : false

  const [insight, setInsight] = useState<DocumentInsight | null>(book.insight ?? null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchProgress, setSearchProgress] = useState(0)
  const [activeHit, setActiveHit] = useState<{ page: number; index: number } | null>(null)
  const [layersVersion, setLayersVersion] = useState(0)
  const [selection, setSelection] = useState<SelectionPayload | null>(null)
  const [noteDraft, setNoteDraft] = useState<SelectionPayload | null>(null)
  const [selectionAi, setSelectionAi] = useState<{
    payload: SelectionPayload
    mode: SelectionAiMode
  } | null>(null)
  const [attachedAiSelection, setAttachedAiSelection] = useState<{
    page: number
    text: string
  } | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [editingHighlight, setEditingHighlight] = useState<Highlight | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'layout' | 'light' | 'voice'>('layout')
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [ttsOpen, setTtsOpen] = useState(false)
  const [ttsPage, setTtsPage] = useState(initialPage)
  const [fullscreen, setFullscreen] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(!prefs.focusMode)
  const showChrome = chromeVisible || !immersive
  const analyzedRef = useRef(Boolean(book.insight))

  const [measureRef, viewport] = useElementSize<HTMLDivElement>()
  const scrollViewRef = useRef<ViewHandle>(null)
  const reflowViewRef = useRef<ViewHandle>(null)
  const textLayers = useRef(new Map<number, HTMLElement>())
  const textCache = useRef(new Map<number, string>())
  const furnitureRef = useRef<FurnitureProfile | undefined>(undefined)
  const searchToken = useRef(0)
  const currentPageRef = useRef(initialPage)
  const scrollRatioRef = useRef(book.progress.scrollRatio ?? 0)
  const finishedNoticeRef = useRef(false)
  const idleTimer = useRef<number | null>(null)
  const autoTurnRef = useRef(prefs.autoTurn)
  const progressRef = useRef({ page: initialPage, percent: initialPage / numPages })

  const viewMode = prefs.viewMode
  const themeMeta = readerThemeMeta(prefs.readerTheme)

  const {
    state: speechState,
    supported: speechSupported,
    start: startSpeech,
    stop: stopSpeech,
    togglePause: toggleSpeechPause,
    next: nextSentence,
    previous: previousSentence,
  } = useSpeech()

  const fallbackSize = sizes[0] ?? DEFAULT_SIZE
  const trim = prefs.trimMargins && insight?.trim ? insight.trim : null
  const rotated90 = rotation % 180 !== 0

  const { attachHeader, attachFooter, insets } = useViewInsets({
    headerOverlays: immersive,
    footerOverlays: isCompact && !prefs.focusMode,
  })

  const maxBaseWidth = useMemo(() => {
    let widest = rotated90 ? fallbackSize.height : fallbackSize.width
    for (const size of sizes) {
      if (!size) continue
      const w = rotated90 ? size.height : size.width
      if (w > widest) widest = w
    }
    return Math.max(1, widest)
  }, [fallbackSize.height, fallbackSize.width, rotated90, sizes])

  const maxBaseHeight = useMemo(() => {
    let tallest = rotated90 ? fallbackSize.width : fallbackSize.height
    for (const size of sizes) {
      if (!size) continue
      const h = rotated90 ? size.width : size.height
      if (h > tallest) tallest = h
    }
    return Math.max(1, tallest)
  }, [fallbackSize.height, fallbackSize.width, rotated90, sizes])

  const layoutReady = useMemo(() => {
    for (const size of sizes) if (!size) return false
    return true
  }, [sizes])

  const geometry = useMemo(() => {
    const cols = viewMode === 'spread' && !isCompact ? 2 : 1
    const gap = 22
    const padX = viewport.width < 640 ? 16 : 72
    const budgetW = Math.max(140, (viewport.width - padX - (cols - 1) * gap) / cols)
    const budgetH = Math.max(160, viewport.height - insets.top - insets.bottom)
    const baseW = maxBaseWidth * (trim ? trim.w : 1)
    const baseH = maxBaseHeight * (trim ? trim.h : 1)
    const fitWidth = Math.min(budgetW / baseW, 1180 / baseW)
    const fitPage = Math.min(fitWidth, budgetH / baseH)
    const wantsPage = prefs.fitMode === 'page' && viewMode !== 'scroll' && viewMode !== 'reflow'
    const fitScale = wantsPage ? fitPage : fitWidth
    return { scale: clamp(fitScale * zoom, 0.08, 6), cols, gap }
  }, [
    insets.bottom,
    insets.top,
    isCompact,
    maxBaseHeight,
    maxBaseWidth,
    prefs.fitMode,
    trim,
    viewMode,
    viewport.height,
    viewport.width,
    zoom,
  ])

  const scale = geometry.scale

  const dimensions = useCallback(
    (page: number): PageSize => {
      const raw = sizes[page - 1] ?? fallbackSize
      const w = rotated90 ? raw.height : raw.width
      const h = rotated90 ? raw.width : raw.height
      return {
        width: Math.max(60, Math.round(w * (trim ? trim.w : 1) * scale)),
        height: Math.max(80, Math.round(h * (trim ? trim.h : 1) * scale)),
      }
    },
    [fallbackSize, rotated90, scale, sizes, trim],
  )

  const currentBookmark = bookmarkList.find((bookmark) => bookmark.page === currentPage)

  const setPage = useCallback(
    (page: number) => {
      const target = clamp(Math.round(page), 1, numPages)
      currentPageRef.current = target
      setCurrentPage(target)
    },
    [numPages],
  )

  const clearSelection = useCallback(() => {
    setSelection((current) => (current ? null : current))
  }, [])

  const handleScrollRatio = useCallback((ratio: number) => {
    scrollRatioRef.current = ratio
  }, [])

  useEffect(() => {
    void markOpened(book.id, book.status)
  }, [book.id, book.status])

  useEffect(() => {
    autoTurnRef.current = prefs.autoTurn
  }, [prefs.autoTurn])

  useEffect(() => {
    immersiveRef.current = immersive
  }, [immersive])

  useEffect(() => {
    document.title = `${book.title} — Lumen`
  }, [book.title])

  useEffect(() => {
    const handle = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', handle)
    return () => document.removeEventListener('fullscreenchange', handle)
  }, [])

  // Pre-warm furniture profile in the background so Search & TTS benefit immediately.
  useEffect(() => {
    let cancelled = false
    void getFurnitureProfile(doc)
      .then((profile) => {
        if (!cancelled) furnitureRef.current = profile
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [doc])

  // Re-analyze legacy books imported before text-trim analysis was added.
  useEffect(() => {
    if (analyzedRef.current && book.insight?.trim !== undefined) return
    analyzedRef.current = true
    let cancelled = false
    void analyzeDocument(doc)
      .then((value) => {
        if (cancelled) return
        setInsight(value)
        void saveBookInsight(book.id, value).catch(() => undefined)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [book.id, book.insight?.trim, doc])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const outline = await extractOutline(doc)
          if (cancelled) return
          if (outline.length > 0) {
            setTocState({ doc, items: outline, inferred: false })
            return
          }
          const inferred = await inferOutline(doc, 180)
          if (cancelled) return
          setTocState({ doc, items: inferred, inferred: inferred.length > 0 })
        } catch {
          if (!cancelled) setTocState({ doc, items: [], inferred: false })
        }
      })()
    }, 360)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [doc])

  // Progressive page dimension scan prioritized around the initial page,
  // releasing each PDFPageProxy immediately to avoid leaking hundreds of pages.
  useEffect(() => {
    let cancelled = false
    const next: (PageSize | null)[] = Array(numPages).fill(null)

    const priorityOrder: number[] = []
    const added = new Set<number>()
    const enqueue = (p: number) => {
      if (p < 1 || p > numPages || added.has(p)) return
      added.add(p)
      priorityOrder.push(p)
    }
    enqueue(1)
    enqueue(initialPage)
    for (let offset = 1; offset <= 4; offset += 1) {
      enqueue(initialPage + offset)
      enqueue(initialPage - offset)
    }
    for (let p = 1; p <= numPages; p += 1) enqueue(p)

    let cursor = 0
    let loaded = 0

    const worker = async () => {
      while (!cancelled) {
        const idx = cursor
        cursor += 1
        if (idx >= priorityOrder.length) return
        const pageNumber = priorityOrder[idx]
        try {
          const page = await doc.getPage(pageNumber)
          if (cancelled) return
          const viewportSize = page.getViewport({ scale: 1 })
          next[pageNumber - 1] = { width: viewportSize.width, height: viewportSize.height }
          page.cleanup()
        } catch {
          next[pageNumber - 1] = DEFAULT_SIZE
        }
        loaded += 1
        if (!cancelled && (loaded <= 2 || loaded % 16 === 0 || loaded === numPages)) {
          setSizes([...next])
        }
      }
    }

    void Promise.all(Array.from({ length: Math.min(6, numPages) }, () => worker()))
    return () => {
      cancelled = true
    }
  }, [doc, initialPage, numPages])

  useEffect(() => {
    progressRef.current = { page: currentPage, percent: currentPage / numPages }
  }, [currentPage, numPages])

  const scheduleCloudMetaSync = useCallback(() => {
    if (!user || !isOwnedLibraryBook || activeBook.cloudStatus !== 'synced') return
    void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
  }, [activeBook.cloudStatus, book.id, isOwnedLibraryBook, user])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void saveReadingProgress(
        book.id,
        currentPage,
        currentPage / numPages,
        scrollRatioRef.current,
      ).then(() => scheduleCloudMetaSync())
    }, 800)
    return () => window.clearTimeout(timer)
  }, [book.id, currentPage, numPages, scheduleCloudMetaSync])

  useEffect(() => {
    const uid = user?.uid
    const canSync = Boolean(uid && isOwnedLibraryBook && activeBook.cloudStatus === 'synced')
    return () => {
      const { page, percent } = progressRef.current
      void saveReadingProgress(book.id, page, percent, scrollRatioRef.current).then(() => {
        if (canSync && uid) void syncBookMetaToCloud(book.id, uid).catch(() => undefined)
      })
    }
  }, [activeBook.cloudStatus, book.id, isOwnedLibraryBook, user?.uid])

  useEffect(() => {
    if (currentPage !== numPages || finishedNoticeRef.current) return
    if (book.status === 'finished') return
    finishedNoticeRef.current = true
    toast.success('Bạn đã đọc đến trang cuối!', {
      description: 'Lumen đã đánh dấu cuốn sách này là hoàn thành.',
    })
  }, [currentPage, numPages, book.status])

  useEffect(() => {
    let last = Date.now()
    const flush = () => {
      const now = Date.now()
      const seconds = (now - last) / 1000
      last = now
      if (seconds > 1 && seconds < 90 && document.visibilityState === 'visible') {
        void addReadingTime(book.id, seconds)
      }
    }
    const timer = window.setInterval(flush, 30_000)
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') last = Date.now()
      else flush()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
      flush()
    }
  }, [book.id])

  const registerTextLayer = useCallback((page: number, element: HTMLDivElement | null) => {
    if (element) textLayers.current.set(page, element)
    else textLayers.current.delete(page)
    setLayersVersion((version) => version + 1)
  }, [])

  // Highlight search matches in BOTH Page view (TextLayer) and Reflow view!
  const compileHighlights = useCallback(() => {
    const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
    const HighlightClass = (window as unknown as { Highlight?: HighlightConstructor }).Highlight
    if (!registry || !HighlightClass) return

    const all = new HighlightClass()
    const active = new HighlightClass()
    if (searchQuery.trim()) {
      textLayers.current.forEach((element, page) => {
        const ranges = buildTextRanges(element, searchQuery)
        ranges.forEach((range, index) => {
          if (activeHit && activeHit.page === page && activeHit.index === index) active.add(range)
          else all.add(range)
        })
      })
    }
    registry.set('lumen-search', all)
    registry.set('lumen-search-active', active)
  }, [searchQuery, activeHit])

  useEffect(() => {
    compileHighlights()
    const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
    return () => {
      registry?.delete('lumen-search')
      registry?.delete('lumen-search-active')
    }
  }, [compileHighlights, layersVersion])

  // Live TTS sentence highlight (`::highlight(lumen-tts)`) in Page & Reflow views.
  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights
    const HighlightClass = (window as unknown as { Highlight?: HighlightConstructor }).Highlight
    if (!registry || !HighlightClass) return

    const sentence = speechState.sentence.trim()
    if (!ttsOpen || !sentence) {
      registry.delete('lumen-tts')
      return
    }
    const element = textLayers.current.get(ttsPage)
    if (!element) {
      registry.delete('lumen-tts')
      return
    }
    // Match full sentence or its leading 90 chars if punctuation differs slightly in raw layer.
    let ranges = buildTextRanges(element, sentence.slice(0, 140), 1)
    if (ranges.length === 0 && sentence.length > 36) {
      ranges = buildTextRanges(element, sentence.slice(0, 64), 1)
    }
    if (ranges.length > 0) {
      registry.set('lumen-tts', new HighlightClass(...ranges))
    } else {
      registry.delete('lumen-tts')
    }
    return () => {
      registry.delete('lumen-tts')
    }
  }, [speechState.sentence, ttsOpen, ttsPage, layersVersion])

  useEffect(() => {
    return () => {
      searchToken.current += 1
    }
  }, [])

  const getPageText = useCallback(
    async (pageNumber: number) => {
      const cached = textCache.current.get(pageNumber)
      if (cached !== undefined) return cached
      const page = await doc.getPage(pageNumber)
      try {
        const furniture = furnitureRef.current ?? (await getFurnitureProfile(doc).catch(() => undefined))
        furnitureRef.current = furniture
        const text = await extractPageText(doc, page, pageNumber, furniture)
        textCache.current.set(pageNumber, text)
        return text
      } finally {
        page.cleanup()
      }
    },
    [doc],
  )

  const revealPage = useCallback(
    (page: number) => {
      const target = clamp(Math.round(page), 1, numPages)
      if (viewMode === 'scroll') scrollViewRef.current?.goToPage(target)
      else if (viewMode === 'reflow') reflowViewRef.current?.goToPage(target)
      else setPage(target)
    },
    [numPages, setPage, viewMode],
  )

  const stopSpeechAndClose = useCallback(() => {
    stopSpeech()
    setTtsOpen(false)
  }, [stopSpeech])

  const jumpToPage = useCallback(
    (page: number, recordHistory = true) => {
      const target = clamp(Math.round(page), 1, numPages)
      const origin = currentPageRef.current
      if (recordHistory && Math.abs(target - origin) > 2) {
        setJumpHistory((prev) => [...prev.slice(-19), origin])
      }
      stopSpeechAndClose()
      clearSelection()
      revealPage(target)
    },
    [clearSelection, numPages, revealPage, stopSpeechAndClose],
  )

  const goBackInHistory = useCallback(() => {
    setJumpHistory((prev) => {
      if (prev.length === 0) return prev
      const previous = prev[prev.length - 1]
      window.setTimeout(() => {
        stopSpeechAndClose()
        clearSelection()
        revealPage(previous)
      }, 0)
      return prev.slice(0, -1)
    })
  }, [clearSelection, revealPage, stopSpeechAndClose])

  const runSearch = useCallback(async () => {
    const query = searchQuery.trim()
    const token = searchToken.current + 1
    searchToken.current = token
    setActiveHit(null)
    if (!query) {
      setSearchHits([])
      setSearchProgress(0)
      setSearching(false)
      return
    }
    if (insight?.kind === 'scanned') {
      toast.info('PDF dạng ảnh quét chưa có lớp văn bản để tìm kiếm.', {
        description: 'Bạn vẫn có thể chuyển trang bằng thanh trượt hoặc mục lục.',
      })
      return
    }

    setSearching(true)
    setSearchHits([])
    setSearchProgress(0)
    const collected: SearchHit[] = []
    const BATCH = 4

    try {
      for (let start = 1; start <= numPages; start += BATCH) {
        if (token !== searchToken.current) return
        const end = Math.min(numPages, start + BATCH - 1)
        const batchPages = Array.from({ length: end - start + 1 }, (_, i) => start + i)
        const texts = await Promise.all(batchPages.map((p) => getPageText(p)))
        if (token !== searchToken.current) return

        for (let i = 0; i < batchPages.length; i += 1) {
          const page = batchPages[i]
          const text = texts[i]
          const matches = findTextMatches(text, query, 80)
          matches.forEach((match, index) => {
            if (collected.length >= 400) return
            collected.push({
              page,
              index,
              snippet: buildSnippet(text, match.start, match.length),
              start: match.start,
              length: match.length,
            })
          })
        }
        setSearchHits([...collected])
        setSearchProgress(end)
      }
      if (token !== searchToken.current) return
      setSearchHits([...collected])
      setSearchProgress(numPages)
      if (collected.length > 0) {
        setActiveHit({ page: collected[0].page, index: collected[0].index })
        jumpToPage(collected[0].page)
      }
    } catch {
      if (token === searchToken.current) toast.error('Không thể tìm kiếm trong tài liệu này.')
    } finally {
      if (token === searchToken.current) setSearching(false)
    }
  }, [getPageText, insight, jumpToPage, numPages, searchQuery])

  const stepSearchHit = useCallback(
    (direction: 1 | -1) => {
      if (searchHits.length === 0) return
      const currentIdx = activeHit
        ? searchHits.findIndex((h) => h.page === activeHit.page && h.index === activeHit.index)
        : -1
      const nextIdx =
        currentIdx === -1
          ? direction > 0
            ? 0
            : searchHits.length - 1
          : (currentIdx + direction + searchHits.length) % searchHits.length
      const hit = searchHits[nextIdx]
      if (!hit) return
      setActiveHit({ page: hit.page, index: hit.index })
      jumpToPage(hit.page)
    },
    [activeHit, jumpToPage, searchHits],
  )

  const speakPageRef = useRef<(page: number) => void>(() => undefined)

  const speakPage = useCallback(
    async (page: number) => {
      if (!speechSupported) {
        toast.error('Thiết bị hoặc trình duyệt này chưa hỗ trợ đọc to.')
        return
      }
      const target = clamp(Math.round(page), 1, numPages)
      try {
        const text = await getPageText(target)
        const sentences = splitIntoSentences(text)
        if (sentences.length === 0) {
          if (autoTurnRef.current && target < numPages) {
            revealPage(target + 1)
            speakPageRef.current(target + 1)
            return
          }
          toast.info('Trang này không có văn bản để đọc.', {
            description:
              insight?.kind === 'scanned'
                ? 'Tài liệu là ảnh quét nên chưa có chữ để đọc to.'
                : undefined,
          })
          setTtsOpen(false)
          return
        }
        setTtsPage(target)
        setTtsOpen(true)
        revealPage(target)
        startSpeech(sentences, {
          rate: prefs.ttsRate,
          voiceUri: prefs.ttsVoice,
          onFinish: () => {
            if (!autoTurnRef.current) {
              setTtsOpen(false)
              return
            }
            const next = target + 1
            if (next > numPages) {
              setTtsOpen(false)
              return
            }
            revealPage(next)
            speakPageRef.current(next)
          },
        })
      } catch {
        toast.error('Không thể đọc trang này.')
        setTtsOpen(false)
      }
    },
    [
      getPageText,
      insight,
      numPages,
      prefs.ttsRate,
      prefs.ttsVoice,
      revealPage,
      speechSupported,
      startSpeech,
    ],
  )

  useEffect(() => {
    speakPageRef.current = (page) => void speakPage(page)
  }, [speakPage])

  const toggleSpeech = useCallback(() => {
    if (ttsOpen || speechState.speaking || speechState.paused) {
      stopSpeechAndClose()
      return
    }
    speakPageRef.current(currentPageRef.current)
  }, [speechState.paused, speechState.speaking, stopSpeechAndClose, ttsOpen])

  const openPanel = useCallback((tab: ReaderTab) => {
    setSelection(null)
    setPanelTab(tab)
    setPanelOpen(true)
  }, [])

  const togglePanel = useCallback(
    (tab: ReaderTab) => {
      setSelection(null)
      if (panelOpen && panelTab === tab) {
        setPanelOpen(false)
        return
      }
      setPanelTab(tab)
      setPanelOpen(true)
    },
    [panelOpen, panelTab],
  )

  const goToSearchHit = useCallback(
    (hit: SearchHit) => {
      setActiveHit({ page: hit.page, index: hit.index })
      jumpToPage(hit.page)
    },
    [jumpToPage],
  )

  const createHighlight = useCallback(
    async (color: HighlightColor, note = '', explicitPayload?: SelectionPayload) => {
      const payload = explicitPayload ?? noteDraft ?? selection
      if (!payload) return
      try {
        await db.highlights.add({
          id: uid(),
          bookId: book.id,
          page: payload.page,
          color,
          text: payload.text,
          note,
          rects: payload.rects,
          createdAt: Date.now(),
        })
        window.getSelection()?.removeAllRanges()
        setSelection(null)
        setNoteDraft(null)
        scheduleCloudMetaSync()
        toast.success(note ? 'Đã lưu ghi chú' : 'Đã lưu highlight', {
          description: `Trang ${payload.page}`,
        })
      } catch {
        toast.error('Không thể lưu highlight. Vui lòng thử lại.')
      }
    },
    [book.id, noteDraft, scheduleCloudMetaSync, selection],
  )

  const saveHighlight = useCallback(
    async (color: HighlightColor, note: string) => {
      if (!editingHighlight) return
      try {
        await db.highlights.update(editingHighlight.id, { color, note })
        setEditingHighlight(null)
        scheduleCloudMetaSync()
        toast.success('Đã cập nhật highlight')
      } catch {
        toast.error('Không thể cập nhật highlight.')
      }
    },
    [editingHighlight, scheduleCloudMetaSync],
  )

  const deleteHighlight = useCallback(
    async (highlight: Highlight) => {
      try {
        await db.highlights.delete(highlight.id)
        if (editingHighlight?.id === highlight.id) setEditingHighlight(null)
        scheduleCloudMetaSync()
        toast.success('Đã xoá highlight')
      } catch {
        toast.error('Không thể xoá highlight.')
      }
    },
    [editingHighlight, scheduleCloudMetaSync],
  )

  const copySelection = useCallback(() => {
    if (!selection) return
    const text = selection.text
    void copyText(text).then((copied) =>
      copied
        ? toast.success('Đã sao chép đoạn văn')
        : toast.error('Không thể sao chép. Hãy chọn và sao chép thủ công.'),
    )
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }, [selection])

  const toggleBookmark = useCallback(
    async (page = currentPageRef.current, customLabel?: string) => {
      const existing = bookmarks?.find((bookmark) => bookmark.page === page)
      try {
        if (existing && !customLabel) {
          await db.bookmarks.delete(existing.id)
          scheduleCloudMetaSync()
          toast.info(`Đã bỏ dấu trang ${page}`)
        } else if (existing && customLabel) {
          await db.bookmarks.update(existing.id, { label: customLabel })
          scheduleCloudMetaSync()
          toast.success(`Đã cập nhật dấu trang ${page}`)
        } else {
          await db.bookmarks.add({
            id: uid(),
            bookId: book.id,
            page,
            label: customLabel || `Trang ${page}`,
            createdAt: Date.now(),
          })
          scheduleCloudMetaSync()
          toast.success(`Đã đánh dấu trang ${page}`)
        }
      } catch {
        toast.error('Không thể cập nhật dấu trang.')
      }
    },
    [book.id, bookmarks, scheduleCloudMetaSync],
  )

  const removeBookmark = useCallback(
    async (bookmark: Bookmark) => {
      try {
        await db.bookmarks.delete(bookmark.id)
        scheduleCloudMetaSync()
        toast.success(`Đã xoá dấu trang ${bookmark.page}`)
      } catch {
        toast.error('Không thể xoá dấu trang.')
      }
    },
    [scheduleCloudMetaSync],
  )

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return
      if (event.target.closest('.selection-toolbar')) return
      if (event.target.closest('[role="dialog"]')) return
      setSelection(null)
    }
    const handlePointerUp = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return
      if (event.target.closest('.selection-toolbar')) return
      if (event.target.closest('[role="dialog"]')) return
      window.setTimeout(() => {
        const current = window.getSelection()
        if (!current) {
          setSelection(null)
          return
        }
        setSelection(
          prefs.viewMode === 'reflow'
            ? readFlowSelection(current)
            : readSelection(current, trim, rotation) ?? readFlowSelection(current),
        )
      }, 20)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('pointerup', handlePointerUp)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('pointerup', handlePointerUp)
    }
  }, [prefs.viewMode, trim, rotation])

  const handleDownload = useCallback(async () => {
    try {
      await downloadBook(book)
      toast.success('Đang tải tệp PDF')
    } catch {
      toast.error('Không thể tải tệp PDF này.')
    }
  }, [book])

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      toast.error('Trình duyệt không hỗ trợ chế độ toàn màn hình.')
    }
  }, [])

  const revealChrome = useCallback(() => {
    setChromeVisible(true)
    if (idleTimer.current) window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => {
      if (immersiveRef.current) setChromeVisible(false)
    }, IDLE_HIDE_MS)
  }, [])

  const hideChrome = useCallback(() => {
    if (idleTimer.current) window.clearTimeout(idleTimer.current)
    setChromeVisible(false)
  }, [])

  const chromeBusy =
    settingsOpen ||
    shortcutsOpen ||
    ttsOpen ||
    panelOpen ||
    editingPage ||
    shareOpen ||
    Boolean(selectionAi) ||
    Boolean(noteDraft) ||
    Boolean(editingHighlight) ||
    Boolean(selection)

  useEffect(() => {
    if (!immersive || !chromeVisible || chromeBusy) return
    if (idleTimer.current) window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => {
      if (immersiveRef.current) setChromeVisible(false)
    }, IDLE_HIDE_MS)
    return () => {
      if (idleTimer.current) window.clearTimeout(idleTimer.current)
    }
  }, [chromeBusy, chromeVisible, currentPage, immersive])

  const toggleFocus = useCallback(() => {
    const nextFocus = !prefs.focusMode
    update({ focusMode: nextFocus })
    setChromeVisible(!nextFocus)
  }, [prefs.focusMode, update])

  const rotateClockwise = useCallback(() => {
    setRotation((prev) => (prev + 90) % 360)
  }, [])

  const changeView = useCallback(
    (mode: ViewMode) => {
      if (mode === 'reflow' && insight?.kind === 'scanned') {
        toast.info('Tài liệu là ảnh quét nên chưa có chữ để dàn lại.', {
          description: 'Chế độ trang vẫn cho bạn xem nét gốc của bản in.',
        })
      }
      update({ viewMode: mode })
    },
    [insight, update],
  )

  const ensureReflowMode = useCallback(() => {
    if (prefs.viewMode !== 'reflow') {
      update({ viewMode: 'reflow' })
    }
  }, [prefs.viewMode, update])

  const translation = useBookTranslation({
    book: activeBook,
    doc,
    currentPage,
    config: aiConfig,
    onEnsureReflow: ensureReflowMode,
  })

  const searchBookForAi = useCallback(
    async (query: string) => {
      const cleaned = query.trim()
      if (!cleaned) return []
      const hits: { page: number; snippet: string }[] = []
      const BATCH = 6
      for (let start = 1; start <= numPages; start += BATCH) {
        const end = Math.min(numPages, start + BATCH - 1)
        const batchPages = Array.from({ length: end - start + 1 }, (_, i) => start + i)
        const texts = await Promise.all(batchPages.map((p) => getPageText(p)))
        for (let i = 0; i < batchPages.length; i += 1) {
          const matches = findTextMatches(texts[i], cleaned, 4)
          for (const match of matches) {
            hits.push({
              page: batchPages[i],
              snippet: buildSnippet(texts[i], match.start, match.length),
            })
            if (hits.length >= 24) return hits
          }
        }
      }
      return hits
    },
    [getPageText, numPages],
  )

  const agentContext = useMemo<PdfAgentContext>(
    () => ({
      book: activeBook,
      numPages,
      currentPage,
      toc,
      getPageText,
      searchPages: searchBookForAi,
      jumpToPage: (target) => jumpToPage(target),
      addBookmark: async (page, label) => {
        await toggleBookmark(page, label)
      },
      startTranslation: (opts) => {
        void translation.startTranslation(opts)
      },
      transformPageBlocks: (page, instruction, targetLang) =>
        translation.transformPageBlocks(page, instruction, targetLang),
      restoreOriginal: (lang) => translation.clearTranslations(lang),
      getTranslationStatus: () => ({
        translatedCount: translation.translatedCount,
        totalPages: numPages,
        lang: translation.activeLang,
        display: translation.displayMode,
        running: Boolean(translation.job?.running),
      }),
    }),
    [
      activeBook,
      currentPage,
      getPageText,
      jumpToPage,
      numPages,
      searchBookForAi,
      toc,
      toggleBookmark,
      translation,
    ],
  )

  const goNext = useCallback(() => {
    const page = currentPageRef.current
    if (viewMode === 'spread' && !isCompact) setPage(nextPage(page, numPages, true))
    else revealPage(page + 1)
  }, [isCompact, numPages, revealPage, setPage, viewMode])

  const goPrevious = useCallback(() => {
    const page = currentPageRef.current
    if (viewMode === 'spread' && !isCompact) setPage(previousPage(page, true))
    else revealPage(page - 1)
  }, [isCompact, revealPage, setPage, viewMode])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.altKey && event.key === 'ArrowLeft' && jumpHistory.length > 0) {
        event.preventDefault()
        goBackInHistory()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (settingsOpen || shortcutsOpen || noteDraft || editingHighlight || selectionAi || shareOpen)
        return
      if (isEditableTarget(event.target)) return

      switch (event.key) {
        case 'ArrowRight':
        case 'j':
          event.preventDefault()
          goNext()
          break
        case 'ArrowLeft':
        case 'k':
          event.preventDefault()
          goPrevious()
          break
        case 'PageDown':
        case ' ':
          if (event.key === ' ' && event.shiftKey) {
            event.preventDefault()
            goPrevious()
          } else {
            event.preventDefault()
            goNext()
          }
          break
        case 'PageUp':
          event.preventDefault()
          goPrevious()
          break
        case 'Home':
          event.preventDefault()
          jumpToPage(1)
          break
        case 'End':
          event.preventDefault()
          jumpToPage(numPages)
          break
        case 'f':
        case 'F':
          event.preventDefault()
          void toggleFullscreen()
          break
        case 'b':
        case 'B':
          event.preventDefault()
          void toggleBookmark()
          break
        case 'r':
        case 'R':
          if (prefs.viewMode !== 'reflow') {
            event.preventDefault()
            rotateClockwise()
          }
          break
        case 'v':
        case 'V': {
          event.preventDefault()
          const order = READER_VIEWS.map((item) => item.id)
          const index = order.indexOf(prefs.viewMode)
          changeView(order[(index + 1) % order.length])
          break
        }
        case 'z':
        case 'Z':
          event.preventDefault()
          toggleFocus()
          break
        case '/':
          event.preventDefault()
          openPanel('search')
          break
        case 'a':
        case 'A':
          event.preventDefault()
          togglePanel('ai')
          break
        case 't':
        case 'T':
          event.preventDefault()
          toggleSpeech()
          break
        case '+':
        case '=':
          event.preventDefault()
          setZoom((value) => value + 0.15)
          break
        case '-':
        case '_':
          event.preventDefault()
          setZoom((value) => value - 0.15)
          break
        case '0':
          event.preventDefault()
          setZoom(1)
          break
        case 'Escape':
          if (panelOpen) {
            event.preventDefault()
            setPanelOpen(false)
          } else if (prefs.focusMode) {
            event.preventDefault()
            update({ focusMode: false })
            setChromeVisible(true)
          }
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [
    changeView,
    editingHighlight,
    goBackInHistory,
    goNext,
    goPrevious,
    jumpHistory.length,
    jumpToPage,
    noteDraft,
    numPages,
    openPanel,
    panelOpen,
    prefs.focusMode,
    prefs.viewMode,
    rotateClockwise,
    selectionAi,
    settingsOpen,
    setZoom,
    shareOpen,
    shortcutsOpen,
    toggleBookmark,
    toggleFocus,
    toggleFullscreen,
    togglePanel,
    toggleSpeech,
    update,
  ])

  const handleSurfaceTap = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (window.getSelection()?.toString()) return
      if ((event.target as Element).closest('button, a, input, [role="dialog"]')) return
      const toggleChrome = () => {
        if (!immersive) return
        if (showChrome) hideChrome()
        else revealChrome()
      }
      if (viewMode === 'scroll') {
        toggleChrome()
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const ratio = (event.clientX - rect.left) / Math.max(1, rect.width)
      if (ratio < 0.16) goPrevious()
      else if (ratio > 0.84) goNext()
      else toggleChrome()
    },
    [goNext, goPrevious, hideChrome, immersive, revealChrome, showChrome, viewMode],
  )

  useEffect(() => {
    if (!prefs.focusMode || isCompact) return
    const handleMove = (event: PointerEvent) => {
      const nearEdge = event.clientY < 84 || event.clientY > window.innerHeight - 84
      if (nearEdge) revealChrome()
    }
    window.addEventListener('pointermove', handleMove, { passive: true })
    return () => window.removeEventListener('pointermove', handleMove)
  }, [isCompact, prefs.focusMode, revealChrome])

  const commitPageInput = () => {
    setEditingPage(false)
    const parsed = Number.parseInt(pageInput.trim(), 10)
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
      jumpToPage(parsed)
    }
  }

  const readAloudActive = ttsOpen || speechState.speaking || speechState.paused
  const progressPercent =
    numPages > 1 ? (Math.max(0, currentPage - 1) / (numPages - 1)) * 100 : 100
  const remainingMinutes = insight
    ? Math.max(1, Math.round(((numPages - currentPage) * insight.secondsPerPage) / 60))
    : null
  const protectArtwork = insight?.kind !== 'scanned'
  const lastHistoryPage = jumpHistory[jumpHistory.length - 1]

  const viewOptions: DropdownOption[] = READER_VIEWS.map((item) => {
    const Icon = VIEW_ICONS[item.id]
    return {
      label: `${item.label} — ${item.hint}`,
      icon: <Icon size={14} />,
      checked: prefs.viewMode === item.id,
      onSelect: () => changeView(item.id),
    }
  })

  const moreOptions: DropdownOption[] = [
    ...viewOptions,
    ...(viewMode !== 'reflow'
      ? [
          {
            label: rotation === 0 ? 'Xoay trang 90°' : `Xoay trang (đang ${rotation}°)`,
            icon: <RotateCw size={14} />,
            onSelect: rotateClockwise,
            separatorBefore: true,
          },
        ]
      : []),
    {
      label: currentBookmark ? 'Bỏ dấu trang' : 'Đánh dấu trang',
      icon: <BookmarkIcon size={14} className={currentBookmark ? 'fill-current' : ''} />,
      onSelect: () => void toggleBookmark(),
      checked: Boolean(currentBookmark),
      separatorBefore: viewMode === 'reflow',
    },
    {
      label: readAloudActive ? 'Dừng đọc to' : 'Đọc to',
      icon: <Volume2 size={14} />,
      onSelect: toggleSpeech,
      checked: readAloudActive,
    },
    {
      label: prefs.focusMode ? 'Thoát đọc tối giản' : 'Chế độ đọc tối giản',
      icon: <Focus size={14} />,
      onSelect: toggleFocus,
      checked: prefs.focusMode,
    },
    {
      label: 'Phím tắt',
      icon: <Keyboard size={14} />,
      onSelect: () => setShortcutsOpen(true),
    },
    {
      label: fullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình',
      icon: fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />,
      onSelect: () => void toggleFullscreen(),
    },
    ...(isOwnedLibraryBook
      ? [
          {
            label: 'Chia sẻ link rút gọn',
            icon: <Share2 size={14} />,
            onSelect: () => setShareOpen(true),
            separatorBefore: true,
          },
        ]
      : []),
    {
      label: 'Tải PDF xuống',
      icon: <Download size={14} />,
      onSelect: () => void handleDownload(),
      separatorBefore: !isOwnedLibraryBook,
    },
    {
      label: 'Về thư viện',
      icon: <ArrowLeft size={14} />,
      onSelect: () => navigate('/'),
    },
  ]

  const shellStyle = {
    '--page-brightness': String(prefs.brightness),
    '--warmth': String(prefs.autoWarm ? Math.max(prefs.warmth, eveningWarmth()) : prefs.warmth),
    '--chrome-top': `${insets.top}px`,
    '--chrome-bottom': `${insets.bottom}px`,
  } as CSSProperties

  return (
    <div
      className="reader-shell relative flex h-dvh flex-col overflow-hidden"
      data-reader-theme={prefs.readerTheme}
      data-tone={themeMeta.tone}
      data-focus={prefs.focusMode ? 'true' : 'false'}
      data-chrome={immersive ? 'overlay' : 'inline'}
      style={shellStyle}
    >
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        Trang {currentPage} trên {numPages}
      </p>
      <header
        ref={attachHeader}
        className={cn(
          'reader-surface z-30 flex h-[calc(58px+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b px-1.5 pt-[env(safe-area-inset-top)] transition-all duration-300 sm:gap-1.5 sm:px-3',
          immersive && 'absolute inset-x-0 top-0 border-b-0 shadow-[0_20px_50px_-36px_rgba(0,0,0,0.7)]',
          immersive && !showChrome && 'pointer-events-none -translate-y-[110%] opacity-0',
        )}
      >
        <Link to="/" aria-label="Về thư viện" className="reader-btn h-10 w-10 shrink-0">
          <ArrowLeft size={19} />
        </Link>

        <div className="hidden h-9 w-[27px] shrink-0 overflow-hidden rounded-[4px] border border-black/10 shadow-sm sm:block dark:border-white/10">
          <BookCover book={book} compact />
        </div>

        <div className="min-w-0 flex-1 pr-1">
          <p className="truncate font-display text-[13.5px] font-semibold leading-tight tracking-[-0.01em]">
            {book.title}
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[10px] reader-muted">
            <span className="truncate">{book.author}</span>
            {insight && (
              <>
                <span className="h-0.5 w-0.5 shrink-0 rounded-full bg-current opacity-40" />
                <span
                  className="shrink-0 rounded-full bg-[var(--reader-hover)] px-1.5 py-px text-[8px] font-semibold uppercase tracking-[0.06em]"
                  title={describeInsight(insight)}
                >
                  {insight.kind === 'text'
                    ? 'PDF chữ'
                    : insight.kind === 'scanned'
                      ? 'PDF ảnh'
                      : insight.kind === 'mixed'
                        ? 'Hỗn hợp'
                        : 'Trống'}
                </span>
              </>
            )}
          </p>
        </div>

        {lastHistoryPage !== undefined && (
          <button
            type="button"
            onClick={goBackInHistory}
            title={`Quay lại trang ${lastHistoryPage} (Alt + ←)`}
            className="reader-btn mr-0.5 inline-flex h-8 shrink-0 items-center gap-1 border border-[var(--reader-line)] px-2.5 text-[9.5px] font-medium"
          >
            <CornerUpLeft size={12} />
            <span className="hidden sm:inline">Tr. {lastHistoryPage}</span>
          </button>
        )}

        <div className="mr-0.5 hidden items-center gap-0.5 rounded-full border border-[var(--reader-line)] px-0.5 md:flex">
          <button
            type="button"
            onClick={goPrevious}
            disabled={currentPage <= 1}
            aria-label="Trang trước"
            className="reader-btn h-7 w-7 disabled:opacity-30"
          >
            <ChevronLeft size={14} />
          </button>
          {editingPage ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                commitPageInput()
              }}
              className="flex items-center px-1"
            >
              <input
                type="number"
                min={1}
                max={numPages}
                value={pageInput}
                onChange={(event) => setPageInput(event.target.value)}
                onBlur={commitPageInput}
                autoFocus
                aria-label="Nhập số trang cần đến"
                className="w-12 rounded bg-[var(--reader-hover)] px-1 py-0.5 text-center text-[10px] font-semibold tabular-nums text-[var(--reader-ink)] outline-none"
              />
              <span className="ml-1 text-[9.5px] tabular-nums reader-muted">
                / {formatNumber(numPages)}
              </span>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPageInput(String(currentPage))
                setEditingPage(true)
              }}
              title="Nhấn để nhập số trang"
              className="min-w-[70px] rounded-full px-1.5 py-1 text-center text-[9.5px] font-medium tabular-nums reader-muted transition-colors hover:bg-[var(--reader-hover)]"
            >
              <span className="font-semibold text-[var(--reader-ink)]">
                {formatNumber(currentPage)}
              </span>
              {' / '}
              {formatNumber(numPages)}
            </button>
          )}
          <button
            type="button"
            onClick={goNext}
            disabled={currentPage >= numPages}
            aria-label="Trang sau"
            className="reader-btn h-7 w-7 disabled:opacity-30"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        {remainingMinutes !== null && (
          <span className="mr-1 hidden shrink-0 text-[8.5px] font-medium tabular-nums reader-muted xl:inline">
            còn ~{remainingMinutes} phút
          </span>
        )}

        <button
          type="button"
          onClick={() => togglePanel('ai')}
          aria-label="Trợ lý AI (A)"
          title="Trợ lý AI (A)"
          aria-pressed={panelOpen && panelTab === 'ai'}
          data-active={panelOpen && panelTab === 'ai'}
          className={cn(
            'reader-btn relative inline-flex h-9 shrink-0 items-center gap-1.5 px-2.5 text-[11.5px] font-semibold',
            panelOpen && panelTab === 'ai'
              ? 'border border-accent/35 bg-accent-soft text-accent-text'
              : 'border border-[var(--reader-line)] bg-[var(--reader-hover)]/70',
          )}
        >
          <Sparkles
            size={14.5}
            className={cn(
              'text-accent-text',
              translation.job?.running && 'animate-pulse',
            )}
          />
          <span className="hidden sm:inline">AI</span>
          {translation.translatedCount > 0 && (
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          )}
        </button>
        <IconButton
          label="Tuỳ chỉnh đọc"
          size="sm"
          onClick={() => {
            setSettingsTab('layout')
            setSettingsOpen(true)
          }}
          active={settingsOpen}
          data-active={settingsOpen}
          className="reader-btn h-9 w-9"
        >
          <Type size={17} />
        </IconButton>
        <IconButton
          label="Tìm trong sách"
          size="sm"
          onClick={() => togglePanel('search')}
          active={panelOpen && panelTab === 'search'}
          data-active={panelOpen && panelTab === 'search'}
          className="reader-btn h-9 w-9"
        >
          <Search size={17} />
        </IconButton>
        <IconButton
          label="Mục lục và các trang"
          size="sm"
          onClick={() => togglePanel('toc')}
          active={panelOpen && panelTab !== 'search' && panelTab !== 'ai'}
          data-active={panelOpen && panelTab !== 'search' && panelTab !== 'ai'}
          className="reader-btn h-9 w-9"
        >
          <List size={17} />
        </IconButton>
        <Dropdown
          label="Tuỳ chọn khác"
          options={moreOptions}
          trigger={<MoreHorizontal size={18} />}
          triggerClassName="reader-btn h-9 w-9 justify-center rounded-full"
          menuClassName="w-64"
        />
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div ref={measureRef} className="relative min-w-0 flex-1" onClick={handleSurfaceTap}>
          {viewMode === 'reflow' ? (
            <ReflowView
              ref={reflowViewRef}
              doc={doc}
              numPages={numPages}
              initialPage={currentPage}
              size={prefs.reflowSize}
              leading={prefs.reflowLeading}
              width={Math.min(prefs.reflowWidth, Math.max(220, viewport.width - 32))}
              font={prefs.reflowFont}
              highlights={highlightList}
              topInset={insets.top}
              translatedPages={translation.translatedPages}
              translationDisplay={translation.displayMode}
              translationLang={translation.activeLang}
              translationJob={translation.job}
              onChangeTranslationDisplay={translation.setDisplayMode}
              onTogglePauseTranslation={translation.togglePause}
              onCancelTranslation={translation.cancelTranslation}
              onResumeRemainingTranslation={() =>
                void translation.startTranslation({
                  scope: 'all',
                  targetLang: translation.activeLang,
                  switchToReflow: true,
                })
              }
              onClearTranslations={() => void translation.clearTranslations()}
              onOpenPageView={(page) => {
                setPage(page)
                changeView('single')
              }}
              onRegisterTextLayer={registerTextLayer}
              onCurrentPage={setPage}
              onInteract={clearSelection}
            />
          ) : viewMode === 'single' || viewMode === 'spread' ? (
            <PagedView
              doc={doc}
              numPages={numPages}
              mode={viewMode === 'spread' && !isCompact ? 'spread' : 'single'}
              dimensions={dimensions}
              trim={trim}
              rotation={rotation}
              highlightsByPage={highlightsByPage}
              onOpenHighlight={setEditingHighlight}
              onRegisterTextLayer={registerTextLayer}
              onNavigateLink={(target) => jumpToPage(target)}
              onZoomStep={handleZoomStep}
              currentPage={currentPage}
              onTurn={setPage}
              insetTop={insets.top}
              insetBottom={insets.bottom}
              protectArtwork={protectArtwork}
            />
          ) : (
            <ScrollView
              ref={scrollViewRef}
              doc={doc}
              numPages={numPages}
              dimensions={dimensions}
              trim={trim}
              rotation={rotation}
              highlightsByPage={highlightsByPage}
              onOpenHighlight={setEditingHighlight}
              onRegisterTextLayer={registerTextLayer}
              onNavigateLink={(target) => jumpToPage(target)}
              onZoomStep={handleZoomStep}
              currentPage={currentPage}
              initialPage={currentPage}
              scale={scale}
              layoutReady={layoutReady}
              protectArtwork={protectArtwork}
              onCurrentPage={setPage}
              onScrollRatio={handleScrollRatio}
              onInteract={clearSelection}
            />
          )}

          <div className="reader-warmth" aria-hidden="true" />

          {prefs.focusMode && (
            <div
              className="reader-focus-progress"
              style={{ transform: `scaleX(${progressPercent / 100})` }}
              aria-hidden="true"
            />
          )}

          {ttsOpen && (
            <div className="reader-tts absolute bottom-[86px] left-1/2 z-30 w-[calc(100%-1.5rem)] max-w-[560px] -translate-x-1/2 rounded-2xl p-2.5 md:bottom-5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleSpeechPause}
                  aria-label={speechState.paused ? 'Tiếp tục đọc' : 'Tạm dừng đọc'}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full accent-gradient text-white shadow-[0_8px_22px_-10px_var(--accent)]"
                >
                  {speechState.paused ? (
                    <Play size={16} className="ml-0.5 fill-current" />
                  ) : (
                    <Pause size={16} className="fill-current" />
                  )}
                </button>

                <div className="min-w-0 flex-1 px-1">
                  <div className="flex items-center gap-1.5 text-[8px] font-medium uppercase tracking-[0.1em] reader-muted">
                    <Volume2 size={9} />
                    {speechState.sentence
                      ? `Trang ${ttsPage} · ${speechState.index + 1}/${speechState.total}`
                      : `Đang chuẩn bị trang ${ttsPage}…`}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug">
                    {speechState.sentence || 'Đang tải nội dung để đọc…'}
                  </p>
                </div>

                <IconButton
                  label="Câu trước"
                  size="sm"
                  onClick={previousSentence}
                  className="reader-btn h-8 w-8"
                >
                  <SkipBack size={14} />
                </IconButton>
                <IconButton
                  label="Câu tiếp theo"
                  size="sm"
                  onClick={nextSentence}
                  className="reader-btn h-8 w-8"
                >
                  <SkipForward size={14} />
                </IconButton>
                <span className="hidden shrink-0 rounded-full border border-[var(--reader-line)] px-1.5 py-1 text-[8.5px] font-semibold tabular-nums reader-muted sm:inline">
                  {prefs.ttsRate.toFixed(1)}×
                </span>
                <IconButton
                  label="Dừng đọc"
                  size="sm"
                  onClick={stopSpeechAndClose}
                  className="reader-btn h-8 w-8"
                >
                  <X size={15} />
                </IconButton>
              </div>
            </div>
          )}

          {immersive && !showChrome && (
            <button
              type="button"
              onClick={revealChrome}
              className="reader-focus-pill"
              aria-label="Hiện thanh điều khiển"
            >
              <span className="tabular-nums">
                {formatNumber(currentPage)}
                <span className="opacity-50"> / {formatNumber(numPages)}</span>
              </span>
              <span className="reader-focus-pill-track" aria-hidden="true">
                <span style={{ width: `${progressPercent}%` }} />
              </span>
            </button>
          )}

          {isCompact && !prefs.focusMode && (
            <div
              ref={attachFooter}
              className={cn(
                'pointer-events-none absolute inset-x-2 bottom-2 z-30 pb-[env(safe-area-inset-bottom)] transition-all duration-300 md:hidden',
                !showChrome && 'translate-y-[140%] opacity-0',
              )}
            >
              <div className="reader-surface pointer-events-auto flex items-center gap-1.5 rounded-2xl border p-1.5 shadow-[0_18px_45px_-24px_rgba(0,0,0,0.5)]">
                <button
                  type="button"
                  onClick={goPrevious}
                  disabled={currentPage <= 1}
                  aria-label="Trang trước"
                  className="reader-btn h-9 w-9 shrink-0 disabled:opacity-30"
                >
                  <ChevronLeft size={18} />
                </button>
                <div className="min-w-0 flex-1 px-0.5">
                  <div className="flex items-center justify-between text-[8px] font-medium tabular-nums reader-muted">
                    <span>
                      Trang{' '}
                      <span className="font-semibold text-[var(--reader-ink)]">{currentPage}</span>
                    </span>
                    <span>{formatNumber(numPages)}</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={numPages}
                    step={1}
                    value={currentPage}
                    onChange={(event) => {
                      stopSpeechAndClose()
                      revealPage(Number(event.target.value))
                    }}
                    className="range mt-0.5"
                    style={{ '--range-progress': `${progressPercent}%` } as CSSProperties}
                    aria-label="Chọn trang"
                  />
                </div>
                <button
                  type="button"
                  onClick={goNext}
                  disabled={currentPage >= numPages}
                  aria-label="Trang sau"
                  className="reader-btn h-9 w-9 shrink-0 disabled:opacity-30"
                >
                  <ChevronRight size={18} />
                </button>
                <span className="mx-0.5 h-5 w-px bg-[var(--reader-line)]" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => openPanel('ai')}
                  aria-label="Mở Trợ lý AI"
                  className="reader-btn h-9 w-9 shrink-0"
                >
                  <Sparkles size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => openPanel('toc')}
                  aria-label="Mở mục lục"
                  className="reader-btn h-9 w-9 shrink-0"
                >
                  <List size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsTab('layout')
                    setSettingsOpen(true)
                  }}
                  aria-label="Tuỳ chỉnh trình đọc"
                  className="reader-btn h-9 w-9 shrink-0"
                >
                  <Settings2 size={16} />
                </button>
              </div>
            </div>
          )}

          {selection && (
            <SelectionToolbar
              selection={selection}
              onCreate={(color) => void createHighlight(color)}
              onNote={() => {
                setNoteDraft(selection)
                setSelection(null)
              }}
              onCopy={copySelection}
              onTranslate={() => {
                setSelectionAi({ payload: selection, mode: 'translate' })
                setSelection(null)
              }}
              onAskAi={() => {
                setSelectionAi({ payload: selection, mode: 'ask' })
                setSelection(null)
              }}
            />
          )}
        </div>

        <ReaderPanel
          open={panelOpen}
          tab={panelTab}
          onTabChange={setPanelTab}
          onClose={() => setPanelOpen(false)}
          bookId={book.id}
          doc={doc}
          numPages={numPages}
          currentPage={currentPage}
          onJumpPage={(target) => jumpToPage(target)}
          toc={toc}
          tocInferred={tocInferred}
          insight={insight}
          bookmarks={bookmarkList}
          currentBookmark={currentBookmark}
          onToggleBookmark={() => void toggleBookmark()}
          onDeleteBookmark={(bookmark) => void removeBookmark(bookmark)}
          highlights={highlightList}
          onOpenHighlight={(highlight) => setEditingHighlight(highlight)}
          onDeleteHighlight={(highlight) => void deleteHighlight(highlight)}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onSearch={() => void runSearch()}
          searchHits={searchHits}
          searching={searching}
          searchProgress={searchProgress}
          activeHit={activeHit}
          onSelectHit={goToSearchHit}
          onStepHit={stepSearchHit}
          agentContext={agentContext}
          attachedSelection={attachedAiSelection}
          onClearAttachedSelection={() => setAttachedAiSelection(null)}
          onConversationChanged={scheduleCloudMetaSync}
          onSwitchToReflow={ensureReflowMode}
          translationLang={translation.activeLang}
          onTranslationLangChange={translation.setActiveLang}
          translatedCount={translation.translatedCount}
          translationDisplay={translation.displayMode}
          translationJob={translation.job}
          onTranslatePage={() =>
            void translation.startTranslation({
              scope: 'current',
              targetLang: translation.activeLang,
              switchToReflow: true,
              force: true,
            })
          }
          onTranslateBook={() =>
            void translation.startTranslation({
              scope: 'all',
              targetLang: translation.activeLang,
              switchToReflow: true,
            })
          }
          onTogglePauseTranslation={translation.togglePause}
          onCancelTranslation={translation.cancelTranslation}
          onClearTranslations={() => void translation.clearTranslations()}
        />
      </div>

      <ReaderSettingsDialog
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        theme={prefs.readerTheme}
        onTheme={(readerTheme) => update({ readerTheme })}
        viewMode={prefs.viewMode}
        onViewMode={changeView}
        fitMode={prefs.fitMode}
        onFitMode={(fitMode) => update({ fitMode })}
        zoom={zoom}
        onZoomIn={() => setZoom((value) => value + 0.15)}
        onZoomOut={() => setZoom((value) => value - 0.15)}
        onZoomReset={() => setZoom(1)}
        rotation={rotation}
        onRotate={rotateClockwise}
        onRotateReset={() => setRotation(0)}
        brightness={prefs.brightness}
        onBrightness={(brightness) => update({ brightness })}
        warmth={prefs.warmth}
        onWarmth={(warmth) => update({ warmth })}
        autoWarm={prefs.autoWarm}
        onAutoWarm={(autoWarm) => update({ autoWarm })}
        trimMargins={prefs.trimMargins}
        onTrimMargins={(trimMargins) => update({ trimMargins })}
        hasTrim={Boolean(insight?.trim)}
        focusMode={prefs.focusMode}
        onFocusMode={toggleFocus}
        reflowSize={prefs.reflowSize}
        onReflowSize={(reflowSize) => update({ reflowSize })}
        reflowLeading={prefs.reflowLeading}
        onReflowLeading={(reflowLeading) => update({ reflowLeading })}
        reflowWidth={prefs.reflowWidth}
        onReflowWidth={(reflowWidth) => update({ reflowWidth })}
        reflowFont={prefs.reflowFont}
        onReflowFont={(reflowFont) => update({ reflowFont })}
        autoTurn={prefs.autoTurn}
        onAutoTurn={(autoTurn) => update({ autoTurn })}
        rate={prefs.ttsRate}
        onRate={(ttsRate) => update({ ttsRate })}
        onShowShortcuts={() => {
          setSettingsOpen(false)
          window.setTimeout(() => setShortcutsOpen(true), 180)
        }}
      />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <NoteDraftDialog
        selection={noteDraft}
        onClose={() => setNoteDraft(null)}
        onSave={(color, note) => void createHighlight(color, note)}
      />
      <EditHighlightDialog
        highlight={editingHighlight}
        onClose={() => setEditingHighlight(null)}
        onSave={(color, note) => void saveHighlight(color, note)}
        onDelete={() => {
          if (editingHighlight) void deleteHighlight(editingHighlight)
        }}
      />
      <SelectionAiModal
        selection={selectionAi?.payload ?? null}
        initialMode={selectionAi?.mode ?? 'translate'}
        bookTitle={activeBook.title}
        getPageText={getPageText}
        onClose={() => setSelectionAi(null)}
        onSaveAsHighlightNote={async (payload, note) => {
          await createHighlight('sky', note, payload)
        }}
        onContinueInChat={(payload) => {
          setAttachedAiSelection({ page: payload.page, text: payload.text })
          openPanel('ai')
        }}
        onOpenAiSetup={() => openPanel('ai')}
      />
      {isOwnedLibraryBook && (
        <ShareBookModal
          book={shareOpen ? activeBook : null}
          onClose={() => setShareOpen(false)}
        />
      )}
    </div>
  )
}

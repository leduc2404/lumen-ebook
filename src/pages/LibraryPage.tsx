import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import {
  BookOpen,
  CheckCircle2,
  Clock,
  CloudUpload,
  Globe,
  Grid2X2,
  Hash,
  Heart,
  Library,
  List,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  User,
  X,
} from 'lucide-react'
import { ShareBookModal } from '@/components/cloud/ShareBookModal'
import { WebClipperModal } from '@/components/library/WebClipperModal'
import { BookCard, BookListRow } from '@/components/library/BookCard'
import { ContinueHero, WelcomeHero } from '@/components/library/ContinueHero'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog, Modal } from '@/components/ui/Modal'
import { Dropdown, type DropdownOption } from '@/components/ui/Dropdown'
import { useAuth } from '@/lib/authContext'
import {
  deleteBookFromCloud,
  migrateLocalBooksToAccount,
  syncBookMetaToCloud,
  uploadBookToCloud,
} from '@/lib/cloudSync'
import {
  bookOwner,
  db,
  deleteBookDeep,
  downloadBook,
  LOCAL_OWNER,
  toggleFavorite,
} from '@/lib/db'
import { firebaseErrorMessage } from '@/lib/firebase'
import { bookCategory, SUPPORTED_FILE_ACCEPT } from '@/lib/formats'
import { downloadTextFile, exportBookNotesMarkdown, notesMarkdownFilename } from '@/lib/exportNotes'
import { useImporter } from '@/lib/importerContext'
import { renameBook } from '@/lib/library'
import { usePreferences, type SortMode } from '@/lib/preferencesContext'
import type { Book, BookCategory } from '@/lib/types'
import {
  BOOK_STATUS_LABEL,
  cn,
  dateKey,
  formatMinutes,
  formatNumber,
  greeting,
  isEditableTarget,
  normalizeText,
  todayLongLabel,
  weekdayShort,
} from '@/lib/utils'

const SORT_LABELS: Record<SortMode, string> = {
  recent: 'Gần đây',
  added: 'Mới thêm',
  title: 'Tên A→Z',
  author: 'Tác giả',
  progress: 'Tiến độ',
}

const SHELF_TITLES = {
  all: 'Tất cả sách',
  reading: 'Đang đọc',
  unread: 'Chưa đọc',
  finished: 'Đã đọc xong',
  favorite: 'Yêu thích',
} as const

type Shelf = keyof typeof SHELF_TITLES

type IconType = ComponentType<{ size?: number | string; className?: string; strokeWidth?: number }>

function isShelf(value: string | null): value is Shelf {
  return value !== null && value in SHELF_TITLES
}

export function LibraryPage() {
  const navigate = useNavigate()
  const { prefs, update } = usePreferences()
  const { user, ownerId, openAuth } = useAuth()
  const { importFiles } = useImporter()
  const [searchParams, setSearchParams] = useSearchParams()
  const rawShelf = searchParams.get('shelf')
  const shelf: Shelf = isShelf(rawShelf) ? rawShelf : 'all'

  const [query, setQuery] = useState('')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [activeCategory, setActiveCategory] = useState<'all' | BookCategory>('all')
  const [dragging, setDragging] = useState(false)
  const [editingBook, setEditingBook] = useState<Book | null>(null)
  const [sharingBook, setSharingBook] = useState<Book | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Book | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [clipperOpen, setClipperOpen] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const allBooks = useLiveQuery(() => db.books.toArray(), [])
  const books = useMemo(
    () => (allBooks ? allBooks.filter((book) => bookOwner(book) === ownerId) : undefined),
    [allBooks, ownerId],
  )
  const localGuestCount = useMemo(
    () =>
      user && allBooks
        ? allBooks.filter((book) => bookOwner(book) === LOCAL_OWNER).length
        : 0,
    [allBooks, user],
  )
  const sessions = useLiveQuery(() => db.sessions.toArray(), [])

  useEffect(() => {
    document.title = 'Thư viện — Lumen'
  }, [])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return
      if (event.key === '/' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')) {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  useEffect(() => {
    let depth = 0
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')

    const handleEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }
    const handleOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const handleLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const handleDrop = (event: DragEvent) => {
      event.preventDefault()
      depth = 0
      setDragging(false)
      if (event.dataTransfer?.files?.length) importFiles(event.dataTransfer.files)
    }
    const handleDragEnd = () => {
      depth = 0
      setDragging(false)
    }

    window.addEventListener('dragenter', handleEnter)
    window.addEventListener('dragover', handleOver)
    window.addEventListener('dragleave', handleLeave)
    window.addEventListener('drop', handleDrop)
    window.addEventListener('dragend', handleDragEnd)
    return () => {
      window.removeEventListener('dragenter', handleEnter)
      window.removeEventListener('dragover', handleOver)
      window.removeEventListener('dragleave', handleLeave)
      window.removeEventListener('drop', handleDrop)
      window.removeEventListener('dragend', handleDragEnd)
    }
  }, [importFiles])

  const setShelf = useCallback(
    (next: Shelf) => {
      const params = new URLSearchParams(searchParams)
      if (next === 'all') params.delete('shelf')
      else params.set('shelf', next)
      setSearchParams(params, { replace: true })
    },
    [searchParams, setSearchParams],
  )

  const openUploader = () => fileInputRef.current?.click()

  const handleOpen = (book: Book) => navigate(`/read/${book.id}`)

  const handleFavorite = async (book: Book) => {
    await toggleFavorite(book)
    if (user) void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
    toast.success(book.favorite ? 'Đã bỏ khỏi yêu thích' : 'Đã thêm vào yêu thích')
  }

  const handleUploadCloud = async (book: Book) => {
    if (!user) {
      openAuth()
      return
    }
    const toastId = toast.loading(`Đang tải “${book.title}” lên đám mây…`)
    try {
      await uploadBookToCloud(book, user.uid, (percent) => {
        toast.loading(`Đang tải “${book.title}” lên đám mây (${percent}%)…`, { id: toastId })
      })
      toast.success(`Đã đồng bộ “${book.title}” lên đám mây`, { id: toastId })
      window.dispatchEvent(new Event('lumen:library-changed'))
    } catch (error) {
      toast.error('Không thể tải lên đám mây', {
        id: toastId,
        description: firebaseErrorMessage(error),
      })
    }
  }

  const handleMigrateLocal = async () => {
    if (!user || migrating) return
    setMigrating(true)
    const toastId = toast.loading('Đang đồng bộ sách cục bộ lên tài khoản…')
    try {
      const count = await migrateLocalBooksToAccount(user.uid, (done, total, title) => {
        if (title) {
          toast.loading(`Đang tải ${done + 1}/${total}: ${title}`, { id: toastId })
        }
      })
      toast.success(`Đã chuyển ${count} sách cục bộ lên tài khoản đám mây`, { id: toastId })
      window.dispatchEvent(new Event('lumen:library-changed'))
    } catch (error) {
      toast.error('Đồng bộ chưa hoàn tất', {
        id: toastId,
        description: firebaseErrorMessage(error),
      })
    } finally {
      setMigrating(false)
    }
  }

  const handleDownload = async (book: Book) => {
    try {
      await downloadBook(book)
      toast.success(`Đang tải “${book.title}”`)
    } catch {
      toast.error('Không thể tải tệp PDF này')
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      if (user && (deleteTarget.cloudUrl || deleteTarget.storagePath)) {
        await deleteBookFromCloud(deleteTarget, user.uid).catch(() => undefined)
      }
      await deleteBookDeep(deleteTarget.id)
      toast.success(`Đã xoá “${deleteTarget.title}”`)
      window.dispatchEvent(new Event('lumen:library-changed'))
      setDeleteTarget(null)
    } catch {
      toast.error('Không thể xoá sách. Vui lòng thử lại.')
    } finally {
      setDeleting(false)
    }
  }

  const actionProps = {
    onOpen: handleOpen,
    onToggleFavorite: (book: Book) => void handleFavorite(book),
    onRename: (book: Book) => setEditingBook(book),
    onParallel: (book: Book) => navigate(`/parallel?left=${book.id}`),
    onExportNotes: (book: Book) => {
      void Promise.all([
        db.highlights.where('bookId').equals(book.id).toArray(),
        db.bookmarks.where('bookId').equals(book.id).toArray(),
      ]).then(([hl, bm]) => {
        const md = exportBookNotesMarkdown(book, hl, bm)
        downloadTextFile(notesMarkdownFilename(book.title), md, 'text/markdown;charset=utf-8')
        toast.success(`Đã xuất ghi chú của “${book.title}” (.md)`)
      })
    },
    onUploadCloud: (book: Book) => void handleUploadCloud(book),
    onShare: (book: Book) => setSharingBook(book),
    onDownload: (book: Book) => void handleDownload(book),
    onDelete: (book: Book) => setDeleteTarget(book),
  }

  const availableTags = useMemo(() => {
    if (!books) return [] as { tag: string; count: number }[]
    const counts = new Map<string, number>()
    for (const book of books) {
      for (const tag of book.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    return Array.from(counts, ([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'vi'))
      .slice(0, 14)
  }, [books])

  const filteredBooks = useMemo(() => {
    if (!books) return []
    let result = [...books]

    switch (shelf) {
      case 'reading':
        result = result.filter((book) => book.status === 'reading')
        break
      case 'unread':
        result = result.filter((book) => book.status === 'unread')
        break
      case 'finished':
        result = result.filter((book) => book.status === 'finished')
        break
      case 'favorite':
        result = result.filter((book) => book.favorite === 1)
        break
      default:
        break
    }

    if (activeCategory !== 'all') {
      result = result.filter((book) => bookCategory(book) === activeCategory)
    }

    if (activeTag) result = result.filter((book) => book.tags.includes(activeTag))

    const needle = normalizeText(query)
    if (needle) {
      result = result.filter((book) => {
        const haystack = normalizeText(
          `${book.title} ${book.author} ${book.series ?? ''} ${book.fileName} ${book.tags.join(' ')}`,
        )
        return haystack.includes(needle)
      })
    }

    const byRecent = (a: Book, b: Book) =>
      (b.lastOpenedAt || b.addedAt) - (a.lastOpenedAt || a.addedAt)
    switch (prefs.sort) {
      case 'added':
        result.sort((a, b) => b.addedAt - a.addedAt)
        break
      case 'title':
        result.sort((a, b) => a.title.localeCompare(b.title, 'vi'))
        break
      case 'author':
        result.sort((a, b) => a.author.localeCompare(b.author, 'vi') || a.title.localeCompare(b.title, 'vi'))
        break
      case 'progress':
        result.sort((a, b) => b.progress.percent - a.progress.percent || byRecent(a, b))
        break
      default:
        result.sort(byRecent)
    }

    return result
  }, [books, shelf, activeCategory, activeTag, query, prefs.sort])

  const categoryCounts = useMemo(() => {
    const all = books ?? []
    return {
      pdf: all.filter((b) => bookCategory(b) === 'pdf').length,
      ebook: all.filter((b) => bookCategory(b) === 'ebook').length,
      comic: all.filter((b) => bookCategory(b) === 'comic').length,
    }
  }, [books])
  const hasMultipleCategories =
    [categoryCounts.pdf, categoryCounts.ebook, categoryCounts.comic].filter((n) => n > 0).length > 1

  const featured = useMemo(() => {
    if (!books || books.length === 0) return null
    return (
      [...books].sort((a, b) => (b.lastOpenedAt || b.addedAt) - (a.lastOpenedAt || a.addedAt))[0] ?? null
    )
  }, [books])

  const [todayMs] = useState(() => Date.now())

  const weekly = useMemo(() => {
    const days: { key: string; label: string; seconds: number }[] = []
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(todayMs)
      date.setDate(date.getDate() - offset)
      const key = dateKey(date)
      const seconds = (sessions ?? [])
        .filter((session) => session.date === key)
        .reduce((total, session) => total + session.seconds, 0)
      days.push({ key, label: weekdayShort(date), seconds })
    }
    return days
  }, [sessions, todayMs])

  const weekSeconds = weekly.reduce((total, day) => total + day.seconds, 0)
  const counts = useMemo(() => {
    const all = books ?? []
    return {
      all: all.length,
      reading: all.filter((book) => book.status === 'reading').length,
      unread: all.filter((book) => book.status === 'unread').length,
      finished: all.filter((book) => book.status === 'finished').length,
      favorite: all.filter((book) => book.favorite === 1).length,
    }
  }, [books])

  const shelfChips: { id: Shelf; label: string; count: number; icon?: IconType }[] = [
    { id: 'all', label: 'Tất cả', count: counts.all },
    { id: 'reading', label: 'Đang đọc', count: counts.reading },
    { id: 'unread', label: 'Chưa đọc', count: counts.unread },
    { id: 'finished', label: 'Đã xong', count: counts.finished },
    { id: 'favorite', label: 'Yêu thích', count: counts.favorite, icon: Heart },
  ]

  const hasActiveFilters = shelf !== 'all' || Boolean(activeTag) || Boolean(query)
  const clearFilters = () => {
    setShelf('all')
    setActiveCategory('all')
    setActiveTag(null)
    setQuery('')
  }

  return (
    <div className="relative mx-auto w-full max-w-[1500px] px-4 pb-16 pt-5 sm:px-6 sm:pt-7 lg:px-8 lg:pb-10 xl:px-10">
      <input
        ref={fileInputRef}
        type="file"
        accept={SUPPORTED_FILE_ACCEPT}
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files?.length) importFiles(event.target.files)
          event.target.value = ''
        }}
      />

      <header className="animate-rise border-b border-line pb-5">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.18em] text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_0_3px_var(--accent-soft)]" />
              {todayLongLabel()}
            </p>
            <h1 className="mt-2.5 font-display text-[30px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[38px]">
              {greeting()}
            </h1>
            <p className="mt-2 text-[13px] text-muted">
              {counts.reading > 0
                ? `Bạn đang mở ${counts.reading} ấn phẩm trên bàn đọc.`
                : 'Thư viện PDF, EPUB, Amazon Kindle và Truyện tranh cá nhân của bạn.'}
            </p>
          </div>

          <div className="flex items-center gap-2.5 sm:pb-0.5">
            <SearchField
              value={query}
              onChange={setQuery}
              inputRef={searchRef}
              className="min-w-0 flex-1 sm:w-[270px] sm:flex-none"
            />
            <Button
              variant="secondary"
              onClick={() => setClipperOpen(true)}
              icon={<Globe size={15} />}
              title="Lưu bài báo web hoặc dán truyện chữ"
              className="h-11 shrink-0 px-3.5 text-[12.5px]"
            >
              <span className="hidden lg:inline">Lưu bài web</span>
            </Button>
            <Button
              onClick={openUploader}
              icon={<Plus size={16} />}
              className="hidden h-11 shrink-0 px-5 text-[13px] sm:inline-flex"
            >
              Thêm sách
            </Button>
          </div>
        </div>
      </header>

      <div className="mt-6 space-y-5 lg:mt-8">
        {localGuestCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent/25 bg-accent-soft/45 px-4 py-3">
            <div className="flex items-center gap-2.5 text-[12px] text-ink">
              <CloudUpload size={16} className="shrink-0 text-accent-text" />
              <span>
                Bạn có <strong>{localGuestCount}</strong> sách cục bộ trên máy này chưa chuyển sang
                tài khoản.
              </span>
            </div>
            <Button
              size="sm"
              loading={migrating}
              onClick={() => void handleMigrateLocal()}
              className="h-8 px-3.5 text-[11px]"
            >
              Đồng bộ lên tài khoản
            </Button>
          </div>
        )}
        {!books ? (
          <LibrarySkeleton />
        ) : books.length === 0 ? (
          <WelcomeHero onUpload={openUploader} />
        ) : (
          <>
            {featured && <ContinueHero book={featured} onOpen={handleOpen} />}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              <StatCard
                icon={Library}
                label="Tổng sách"
                value={formatNumber(counts.all)}
                hint={`${formatNumber(counts.unread)} chưa đọc`}
                delay={0}
              />
              <StatCard
                icon={BookOpen}
                label="Đang đọc"
                value={formatNumber(counts.reading)}
                hint={counts.reading > 0 ? 'Tiếp tục hành trình' : 'Bắt đầu cuốn mới'}
                delay={1}
              />
              <StatCard
                icon={CheckCircle2}
                label="Đã xong"
                value={formatNumber(counts.finished)}
                hint={counts.all > 0 ? `${Math.round((counts.finished / counts.all) * 100)}% thư viện` : 'Chưa có sách'}
                delay={2}
              />
              <StatCard
                icon={Clock}
                label="7 ngày qua"
                value={weekSeconds > 0 ? formatMinutes(weekSeconds) : '0 phút'}
                hint="Thời gian đọc"
                delay={3}
                bars={weekly.map((day) => day.seconds)}
              />
            </div>
          </>
        )}
      </div>

      {books && books.length > 0 && (
        <section className="mt-8 animate-rise" style={{ animationDelay: '120ms' }}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">
                {SHELF_TITLES[shelf]}
              </h2>
              <p className="mt-0.5 text-[12px] text-muted">
                {formatNumber(filteredBooks.length)} cuốn sách
                {activeTag ? ` · #${activeTag}` : ''}
                {query ? ` cho “${query}”` : ''}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <SortDropdown value={prefs.sort} onChange={(value) => update({ sort: value })} />
              <div className="flex items-center rounded-full border border-line bg-surface/60 p-0.5">
                <ViewButton
                  active={prefs.view === 'grid'}
                  label="Xem dạng lưới"
                  onClick={() => update({ view: 'grid' })}
                >
                  <Grid2X2 size={14.5} />
                </ViewButton>
                <ViewButton
                  active={prefs.view === 'list'}
                  label="Xem dạng danh sách"
                  onClick={() => update({ view: 'list' })}
                >
                  <List size={15} />
                </ViewButton>
              </div>
            </div>
          </div>

          <div className="no-scrollbar -mx-1 mt-3.5 flex items-center gap-1.5 overflow-x-auto px-1 pb-1">
            {shelfChips.map((chip) => {
              const ChipIcon = chip.icon
              const active = shelf === chip.id
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setShelf(chip.id)}
                  aria-pressed={active}
                  className={cn(
                    'flex h-8.5 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[11.5px] font-medium transition-all',
                    active
                      ? 'border-transparent bg-ink text-shell shadow-sm'
                      : 'border-line bg-surface/70 text-ink-soft hover:border-ink/20 hover:bg-surface',
                  )}
                >
                  {ChipIcon && <ChipIcon size={11} className={active ? '' : 'text-muted'} />}
                  {chip.label}
                  <span className={cn('tabular-nums', active ? 'text-shell/60' : 'text-muted/70')}>
                    {chip.count}
                  </span>
                </button>
              )
            })}

            {hasMultipleCategories && (
              <>
                <span className="mx-1 h-5 w-px shrink-0 bg-line" />
                {(
                  [
                    { id: 'all', label: 'Mọi định dạng', count: books.length },
                    { id: 'pdf', label: 'PDF', count: categoryCounts.pdf },
                    { id: 'ebook', label: 'EPUB / Kindle', count: categoryCounts.ebook },
                    { id: 'comic', label: 'Truyện tranh', count: categoryCounts.comic },
                  ] as const
                )
                  .filter((item) => item.id === 'all' || item.count > 0)
                  .map((item) => {
                    const active = activeCategory === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveCategory(item.id)}
                        className={cn(
                          'flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition-all',
                          active
                            ? 'border-accent/35 bg-accent-soft text-accent-text'
                            : 'border-line/80 bg-transparent text-muted hover:bg-surface/80 hover:text-ink-soft',
                        )}
                      >
                        {item.label}
                        <span className="tabular-nums opacity-70">{item.count}</span>
                      </button>
                    )
                  })}
              </>
            )}

            {availableTags.length > 0 && <span className="mx-1 h-5 w-px shrink-0 bg-line" />}

            {availableTags.map(({ tag }) => {
              const active = activeTag === tag
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setActiveTag(active ? null : tag)}
                  className={cn(
                    'flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[10.5px] font-medium transition-all',
                    active
                      ? 'border-accent/30 bg-accent-soft text-accent-text'
                      : 'border-line/80 bg-transparent text-muted hover:bg-surface/80 hover:text-ink-soft',
                  )}
                >
                  {active ? <X size={10} /> : <Hash size={10} />}
                  {tag}
                </button>
              )
            })}
          </div>

          <div className="mt-4">
            {filteredBooks.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[26px] border border-dashed border-line bg-surface/30 px-6 py-16 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface text-muted shadow-sm">
                  <Search size={22} />
                </span>
                <h3 className="mt-4 text-[15px] font-semibold text-ink">Không tìm thấy sách phù hợp</h3>
                <p className="mt-1.5 max-w-sm text-[11.5px] leading-relaxed text-muted">
                  Thử một từ khoá khác hoặc xoá bộ lọc để xem toàn bộ thư viện.
                </p>
                {hasActiveFilters && (
                  <Button variant="secondary" size="sm" className="mt-5" onClick={clearFilters}>
                    Xoá bộ lọc
                  </Button>
                )}
              </div>
            ) : prefs.view === 'grid' ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 sm:gap-x-5 lg:gap-x-6 xl:grid-cols-4 2xl:grid-cols-5">
                {filteredBooks.map((book, index) => (
                  <BookCard key={book.id} book={book} index={index} {...actionProps} />
                ))}
              </div>
            ) : (
              <div className="editorial-card rounded-[24px] p-1.5 sm:p-2">
                <div className="space-y-0.5">
                  {filteredBooks.map((book, index) => (
                    <BookListRow key={book.id} book={book} index={index} {...actionProps} />
                  ))}
                </div>
              </div>
            )}
          </div>

          {filteredBooks.length > 0 && (
            <div className="mt-8 flex items-center justify-center gap-2 text-[10px] uppercase tracking-[0.15em] text-muted/70">
              <Sparkles size={11} />
              {user
                ? 'Sách, tiến độ và model AI tự động đồng bộ với tài khoản của bạn'
                : 'Sách và model AI được lưu an toàn trên thiết bị này'}
            </div>
          )}
        </section>
      )}

      <button
        type="button"
        onClick={openUploader}
        aria-label="Thêm sách hoặc truyện"
        className="library-fab flex h-14 w-14 items-center justify-center rounded-full accent-gradient text-white shadow-[0_18px_40px_-12px_var(--accent)] transition-transform active:scale-95 md:hidden"
      >
        <Plus size={22} />
      </button>

      {dragging && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-shell/80 p-4 backdrop-blur-md animate-fade">
          <div className="flex h-full w-full flex-col items-center justify-center rounded-[32px] border-2 border-dashed border-accent/45 bg-accent-soft/30">
            <div className="animate-float flex h-20 w-20 items-center justify-center rounded-[26px] accent-gradient text-white shadow-[0_24px_60px_-16px_var(--accent)]">
              <Upload size={30} />
            </div>
            <p className="mt-6 text-center text-xl font-semibold tracking-tight text-ink sm:text-2xl">
              Thả sách hoặc truyện để thêm vào thư viện
            </p>
            <p className="mt-2 text-center text-xs text-muted">
              Hỗ trợ PDF · EPUB · Kindle (AZW3, MOBI) · TXT · MD · DOCX · HTML · DJVU · Truyện tranh (CBZ, CBR, CBT, CB7)
            </p>
          </div>
        </div>
      )}

      <EditBookDialog book={editingBook} onClose={() => setEditingBook(null)} />
      <ShareBookModal book={sharingBook} onClose={() => setSharingBook(null)} />
      <WebClipperModal
        open={clipperOpen}
        onClose={() => setClipperOpen(false)}
        onImported={(bookId) => navigate(`/read/${bookId}`)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Xoá sách khỏi thư viện?"
        description={
          deleteTarget ? (
            <>
              <span className="font-medium text-ink">“{deleteTarget.title}”</span> và toàn bộ tiến độ, dấu
              trang, ghi chú của sách sẽ bị xoá khỏi thiết bị này. Hành động không thể hoàn tác.
            </>
          ) : null
        }
        confirmLabel="Xoá sách"
        danger
        loading={deleting}
      />
    </div>
  )
}

function SearchField({
  value,
  onChange,
  inputRef,
  className,
}: {
  value: string
  onChange: (value: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  className?: string
}) {
  return (
    <label
      className={cn(
        'group flex h-11 items-center gap-2 rounded-full border border-line bg-surface px-3.5 shadow-[0_1px_2px_rgba(18,19,24,0.03)] transition-all focus-within:border-accent/45 focus-within:ring-3 focus-within:ring-accent/10',
        className,
      )}
    >
      <Search size={15} className="shrink-0 text-muted transition-colors group-focus-within:text-accent-text" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Tìm sách, tác giả, chủ đề…"
        aria-label="Tìm kiếm trong thư viện"
        className="min-w-0 flex-1 bg-transparent text-[12px] text-ink outline-none placeholder:text-muted/70"
      />
      {value ? (
        <button
          type="button"
          aria-label="Xoá tìm kiếm"
          onClick={() => onChange('')}
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/10 hover:text-ink"
        >
          <X size={11} />
        </button>
      ) : (
        <kbd className="hidden shrink-0 items-center rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[9px] text-muted sm:flex">
          /
        </kbd>
      )}
    </label>
  )
}

function SortDropdown({ value, onChange }: { value: SortMode; onChange: (value: SortMode) => void }) {
  const options: DropdownOption[] = [
    { label: 'Gần đây', icon: <Clock size={14} />, onSelect: () => onChange('recent'), checked: value === 'recent' },
    { label: 'Mới thêm', icon: <Sparkles size={14} />, onSelect: () => onChange('added'), checked: value === 'added' },
    { label: 'Tên A→Z', icon: <List size={14} />, onSelect: () => onChange('title'), checked: value === 'title' },
    { label: 'Tác giả', icon: <User size={14} />, onSelect: () => onChange('author'), checked: value === 'author' },
    { label: 'Tiến độ', icon: <BookOpen size={14} />, onSelect: () => onChange('progress'), checked: value === 'progress' },
  ]

  return (
    <Dropdown
      label="Sắp xếp thư viện"
      options={options}
      showChevron
      trigger={
        <>
          <SlidersHorizontal size={13.5} />
          <span className="hidden text-[10.5px] font-medium sm:inline">{SORT_LABELS[value]}</span>
        </>
      }
      triggerClassName="flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface/60 px-3 text-ink-soft transition-colors hover:bg-surface hover:text-ink"
      menuClassName="w-44"
    />
  )
}

function ViewButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded-full transition-all',
        active ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  )
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  delay = 0,
  bars,
}: {
  icon: IconType
  label: string
  value: string
  hint: string
  delay?: number
  bars?: number[]
}) {
  return (
    <div
      className="editorial-card animate-rise rounded-[20px] p-4 transition-colors hover:border-ink/15 sm:p-4.5"
      style={{ animationDelay: `${140 + delay * 45}ms` }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted">
          {label}
        </span>
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-soft text-accent-text">
          <Icon size={14} />
        </span>
      </div>
      <div className="mt-3 flex items-end justify-between gap-2">
        <p className="min-w-0 truncate font-display text-[23px] font-semibold leading-none tracking-[-0.02em] text-ink sm:text-[26px]">
          {value}
        </p>
        {bars && (
          <div className="flex h-6 shrink-0 items-end gap-[3px] pb-0.5">
            {bars.map((seconds, index) => {
              const max = Math.max(...bars, 1)
              return (
                <span
                  key={index}
                  className={cn(
                    'w-[3.5px] rounded-full',
                    index === bars.length - 1 ? 'bg-accent' : 'bg-ink/15',
                  )}
                  style={{ height: `${Math.max(3, (seconds / max) * 22)}px` }}
                />
              )
            })}
          </div>
        )}
      </div>
      <p className="mt-2 text-[11px] text-muted">{hint}</p>
    </div>
  )
}

function LibrarySkeleton() {
  return (
    <div>
      <div className="skeleton h-40 rounded-[26px] sm:h-44" />
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="skeleton h-[92px] rounded-[20px]" />
        ))}
      </div>
      <div className="mt-8 grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index}>
            <div className="skeleton aspect-[3/4] rounded-[18px]" />
            <div className="skeleton mt-3 h-3 w-4/5 rounded-full" />
            <div className="skeleton mt-2 h-2 w-1/2 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  )
}

function EditBookDialog({ book, onClose }: { book: Book | null; onClose: () => void }) {
  return <EditBookInner key={book?.id ?? 'closed'} book={book} onClose={onClose} />
}

function EditBookInner({ book, onClose }: { book: Book | null; onClose: () => void }) {
  const { user } = useAuth()
  const [title, setTitle] = useState(book?.title ?? '')
  const [author, setAuthor] = useState(book?.author ?? '')
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (!book) return
    setSaving(true)
    try {
      await renameBook(book.id, title, author)
      if (user && book.cloudStatus === 'synced') {
        void syncBookMetaToCloud(book.id, user.uid).catch(() => undefined)
      }
      toast.success('Đã cập nhật thông tin sách')
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không thể lưu thông tin')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={Boolean(book)}
      onClose={onClose}
      title="Thông tin sách"
      description="Đặt tên dễ nhớ hơn cho tài liệu của bạn."
      size="sm"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            Huỷ
          </Button>
          <Button size="sm" onClick={() => void save()} loading={saving}>
            Lưu thay đổi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-muted">
            Tên sách
          </span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            autoFocus
            className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-sm text-ink outline-none transition focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-wider text-muted">
            Tác giả
          </span>
          <input
            value={author}
            onChange={(event) => setAuthor(event.target.value)}
            className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3.5 text-sm text-ink outline-none transition focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
          />
        </label>
        <p className="text-[10px] leading-relaxed text-muted">
          {book && `${BOOK_STATUS_LABEL[book.status]} · ${formatNumber(book.pageCount)} trang`}
        </p>
      </div>
    </Modal>
  )
}

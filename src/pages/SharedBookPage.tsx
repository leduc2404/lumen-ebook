import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Download,
  Eye,
  Plus,
  Share2,
} from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { toast } from 'sonner'
import { Reader } from '@/components/reader/Reader'
import { Button, Spinner } from '@/components/ui/Button'
import { LogoMark } from '@/components/ui/Logo'
import { useAuth } from '@/lib/authContext'
import {
  cacheSharedBookBlob,
  fetchBlobWithProgress,
  fetchSharedBook,
  uploadBookToCloud,
} from '@/lib/cloudSync'
import type { ComicArchiveDocument } from '@/lib/comic'
import { computeBlobSha256, db, findLocalReusableBlob, getBooksForOwner } from '@/lib/db'
import { ebookErrorMessage } from '@/lib/ebook'
import { firebaseErrorMessage, isFirebaseConfigured } from '@/lib/firebase'
import type { FoliateBook } from '@/lib/foliate/view.js'
import { bookCategory, bookFormat, formatBadgeMeta } from '@/lib/formats'
import { openPdf, pdfErrorMessage } from '@/lib/pdf'
import { usePreferences } from '@/lib/preferencesContext'
import type { Book, SharedBookRecord } from '@/lib/types'
import { formatBytes, formatNumber, uid } from '@/lib/utils'

const EbookReader = lazy(() =>
  import('@/components/reader/EbookReader').then((m) => ({ default: m.EbookReader })),
)
const ComicReader = lazy(() =>
  import('@/components/reader/ComicReader').then((m) => ({ default: m.ComicReader })),
)

type ViewState =
  | { status: 'loading' }
  | { status: 'missing'; message: string }
  | { status: 'preview'; record: SharedBookRecord }
  | { status: 'downloading'; record: SharedBookRecord; percent: number }
  | { status: 'reading-pdf'; book: Book; doc: PDFDocumentProxy }
  | { status: 'reading-ebook'; book: Book; foliateBook: FoliateBook }
  | { status: 'reading-comic'; book: Book; archive: ComicArchiveDocument }

export function SharedBookPage() {
  const { code } = useParams()
  const navigate = useNavigate()
  const { prefs } = usePreferences()
  const { user, ownerId } = useAuth()
  const [state, setState] = useState<ViewState>(() => {
    if (!code) return { status: 'missing', message: 'Đường link chia sẻ không hợp lệ.' }
    if (!isFirebaseConfigured()) {
      return {
        status: 'missing',
        message: 'Ứng dụng chưa được cấu hình Firebase để đọc link chia sẻ đám mây.',
      }
    }
    return { status: 'loading' }
  })
  const [saving, setSaving] = useState(false)
  const [downloadingFile, setDownloadingFile] = useState(false)
  const [openedCleanup, setOpenedCleanup] = useState<(() => Promise<void>) | null>(null)

  useEffect(() => {
    if (!code || !isFirebaseConfigured()) return
    let cancelled = false

    void fetchSharedBook(code)
      .then((record) => {
        if (cancelled) return
        if (!record) {
          setState({
            status: 'missing',
            message: 'Link chia sẻ không tồn tại hoặc đã bị chủ sở hữu thu hồi.',
          })
          return
        }
        document.title = `${record.title} — Chia sẻ trên Lumen`
        setState({ status: 'preview', record })
      })
      .catch((error) => {
        if (!cancelled) {
          setState({ status: 'missing', message: firebaseErrorMessage(error) })
        }
      })

    return () => {
      cancelled = true
    }
  }, [code])

  useEffect(() => {
    return () => {
      if (openedCleanup) void openedCleanup().catch(() => undefined)
    }
  }, [openedCleanup])

  const resolveSharedBlob = async (
    record: SharedBookRecord,
    onProgress?: (percent: number) => void,
  ): Promise<{ blob: Blob; contentHash: string }> => {
    const localMatch = await findLocalReusableBlob({
      bookId: record.bookId,
      contentHash: record.contentHash,
      fileName: record.fileName,
      size: record.size,
      shareCode: record.code,
    })
    if (localMatch) {
      onProgress?.(100)
      return { blob: localMatch.blob, contentHash: localMatch.contentHash }
    }
    const blob = await fetchBlobWithProgress(record.downloadUrl, onProgress)
    const contentHash = record.contentHash || (await computeBlobSha256(blob))
    await cacheSharedBookBlob({ ...record, contentHash }, blob).catch(() => undefined)
    return { blob, contentHash }
  }

  const openSharedReader = async (record: SharedBookRecord) => {
    setState({ status: 'downloading', record, percent: 5 })
    try {
      const { blob, contentHash } = await resolveSharedBlob(record, (percent) => {
        setState({ status: 'downloading', record, percent })
      })
      const format = bookFormat(record)
      const category = bookCategory(record)
      const baseBook: Book = {
        id: `shared-${record.code}`,
        ownerId: 'shared',
        format,
        title: record.title,
        author: record.author,
        fileName: record.fileName,
        size: record.size,
        pageCount: record.pageCount,
        cover: record.cover,
        accent: record.accent,
        tags: record.tags ?? [],
        favorite: 0,
        status: 'reading',
        progress: { page: 1, percent: 0, scrollRatio: 0, updatedAt: Date.now() },
        addedAt: record.createdAt,
        lastOpenedAt: Date.now(),
        finishedAt: null,
        language: null,
        subject: null,
        series: record.series ?? null,
        seriesIndex: record.seriesIndex ?? null,
        comicMeta: record.comicMeta ?? null,
        insight: null,
        cloudUrl: record.downloadUrl,
        contentHash,
      }

      if (category === 'pdf') {
        const loaded = await openPdf(blob)
        setOpenedCleanup(() => loaded.destroy)
        setState({
          status: 'reading-pdf',
          book: { ...baseBook, pageCount: loaded.doc.numPages },
          doc: loaded.doc,
        })
      } else if (category === 'ebook') {
        const { openFoliateBook } = await import('@/lib/ebook')
        const foliateBook = await openFoliateBook(blob, record.fileName, format)
        setOpenedCleanup(() => async () => foliateBook.destroy?.())
        setState({
          status: 'reading-ebook',
          book: { ...baseBook, pageCount: Math.max(1, foliateBook.sections?.length ?? record.pageCount) },
          foliateBook,
        })
      } else {
        const { openComicArchive } = await import('@/lib/comic')
        const archive = await openComicArchive(blob, record.fileName)
        setOpenedCleanup(() => async () => archive.destroy())
        setState({
          status: 'reading-comic',
          book: { ...baseBook, pageCount: archive.pages.length },
          archive,
        })
      }
    } catch (error) {
      const category = bookCategory(record)
      toast.error('Không thể mở tệp được chia sẻ', {
        description: category === 'pdf' ? pdfErrorMessage(error) : ebookErrorMessage(error),
      })
      setState({ status: 'preview', record })
    }
  }

  const saveToLibrary = async (record: SharedBookRecord) => {
    setSaving(true)
    try {
      const { blob, contentHash } = await resolveSharedBlob(record)
      const ownerBooks = await getBooksForOwner(ownerId)
      const duplicate = ownerBooks.find(
        (b) =>
          (b.contentHash && b.contentHash === contentHash) ||
          (b.fileName === record.fileName && b.size === (record.size || blob.size)),
      )
      if (duplicate) {
        if (!(await db.files.get(duplicate.id))) {
          await db.files.put({ id: duplicate.id, blob })
        }
        toast.info(`“${duplicate.title}” đã có sẵn trong thư viện của bạn`)
        navigate(`/read/${duplicate.id}`)
        return
      }

      const id = uid()
      const now = Date.now()
      const newBook: Book = {
        id,
        ownerId,
        format: bookFormat(record),
        title: record.title,
        author: record.author,
        fileName: record.fileName,
        size: record.size || blob.size,
        pageCount: record.pageCount,
        cover: record.cover,
        accent: record.accent,
        tags: record.tags ?? [],
        favorite: 0,
        status: 'unread',
        progress: { page: 0, percent: 0, scrollRatio: 0, updatedAt: 0 },
        addedAt: now,
        lastOpenedAt: 0,
        finishedAt: null,
        language: null,
        subject: null,
        series: record.series ?? null,
        seriesIndex: record.seriesIndex ?? null,
        comicMeta: record.comicMeta ?? null,
        insight: null,
        cloudStatus: 'local',
        contentHash,
        updatedAt: now,
      }
      await db.transaction('rw', [db.books, db.files], async () => {
        await db.books.add(newBook)
        await db.files.add({ id, blob })
      })
      if (user) {
        void uploadBookToCloud(newBook, user.uid).catch(() => undefined)
      }
      window.dispatchEvent(new Event('lumen:library-changed'))
      toast.success(`Đã lưu “${record.title}” vào thư viện`)
      navigate(`/read/${id}`)
    } catch (error) {
      toast.error('Không thể lưu sách vào thư viện', {
        description: firebaseErrorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }

  const downloadSharedPdf = async (record: SharedBookRecord) => {
    setDownloadingFile(true)
    try {
      const { blob } = await resolveSharedBlob(record)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = record.fileName || `${record.title}.pdf`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      toast.success('Đã tải tệp PDF xuống')
    } catch (error) {
      toast.error('Không thể tải tệp PDF', {
        description: firebaseErrorMessage(error),
      })
    } finally {
      setDownloadingFile(false)
    }
  }

  if (state.status === 'reading-pdf') {
    return <Reader book={state.book} doc={state.doc} />
  }
  if (state.status === 'reading-ebook') {
    return (
      <Suspense
        fallback={
          <div className="reader-shell flex h-dvh items-center justify-center">
            <Spinner className="h-6 w-6" />
          </div>
        }
      >
        <EbookReader book={state.book} foliateBook={state.foliateBook} />
      </Suspense>
    )
  }
  if (state.status === 'reading-comic') {
    return (
      <Suspense
        fallback={
          <div className="reader-shell flex h-dvh items-center justify-center">
            <Spinner className="h-6 w-6" />
          </div>
        }
      >
        <ComicReader book={state.book} archive={state.archive} />
      </Suspense>
    )
  }

  return (
    <div
      className="reader-shell flex h-dvh flex-col overflow-hidden"
      data-reader-theme={prefs.readerTheme}
    >
      <header className="reader-surface flex h-[58px] shrink-0 items-center justify-between gap-2 border-b px-3">
        <Link to="/" className="flex items-center gap-2 text-[12px] font-semibold">
          <LogoMark className="h-7 w-7" />
          <span>Lumen</span>
        </Link>
        <Link
          to="/"
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--reader-line)] px-3 text-[11px] font-medium hover:bg-[var(--reader-hover)]"
        >
          <ArrowLeft size={13} /> Thư viện của tôi
        </Link>
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-10">
        {state.status === 'loading' && (
          <div className="flex flex-col items-center gap-3 text-center">
            <Spinner className="h-7 w-7" />
            <p className="text-[12px] reader-muted">Đang mở liên kết chia sẻ…</p>
          </div>
        )}

        {state.status === 'missing' && (
          <div className="max-w-sm text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-panel-solid)]">
              <AlertTriangle size={20} className="text-amber-500" />
            </span>
            <h1 className="mt-4 text-[19px] font-semibold">Không thể mở liên kết</h1>
            <p className="mt-2 text-[12px] leading-relaxed reader-muted">{state.message}</p>
            <Link
              to="/"
              className="mt-6 inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-[12px] font-medium text-white hover:bg-accent-hover"
            >
              Về trang chủ Lumen
            </Link>
          </div>
        )}

        {(state.status === 'preview' || state.status === 'downloading') && (
          <div className="w-full max-w-[440px] rounded-[24px] border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] p-7 text-center shadow-[0_30px_80px_-40px_rgba(24,16,8,0.5)]">
            <div className="book-object mx-auto h-[204px] w-[144px] overflow-hidden bg-surface-2">
              {state.record.cover ? (
                <img
                  src={state.record.cover}
                  alt={state.record.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div
                  className="flex h-full w-full items-center justify-center p-4 text-center font-display text-sm font-semibold text-white"
                  style={{ background: state.record.accent || '#3b5bdb' }}
                >
                  {state.record.title}
                </div>
              )}
            </div>

            <p className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-[var(--reader-hover)] px-3 py-1 text-[10.5px] font-medium reader-muted">
              <Share2 size={11} /> Chia sẻ bởi {state.record.ownerName}
            </p>
            <h1 className="mt-3 text-balance font-display text-[23px] font-semibold leading-snug tracking-[-0.02em]">
              {state.record.title}
            </h1>
            <p className="mt-1 text-[13px] reader-muted">{state.record.author}</p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-3 text-[10.5px] reader-muted">
              <span>{formatNumber(state.record.pageCount)} trang</span>
              <span>·</span>
              <span>{formatBytes(state.record.size)}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                <Eye size={11} /> {formatNumber(state.record.views + 1)} lượt xem
              </span>
            </div>

            {state.status === 'downloading' ? (
              <div className="mt-6 space-y-2">
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--reader-hover)]">
                  <div
                    className="h-full rounded-full accent-gradient transition-[width] duration-200"
                    style={{ width: `${Math.max(5, state.percent)}%` }}
                  />
                </div>
                <p className="text-[11px] tabular-nums reader-muted">
                  Đang tải sách để mở… {state.percent}%
                </p>
              </div>
            ) : (
              <div className="mt-6 flex flex-col gap-2.5">
                <Button
                  icon={<BookOpen size={15} />}
                  onClick={() => void openSharedReader(state.record)}
                  className="h-11 w-full justify-center"
                >
                  Đọc ngay trên trình duyệt
                </Button>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={saving}
                    icon={<Plus size={14} />}
                    onClick={() => void saveToLibrary(state.record)}
                    className="h-10 flex-1 justify-center"
                  >
                    Lưu vào thư viện
                  </Button>
                  {state.record.allowDownload && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={downloadingFile}
                      icon={<Download size={14} />}
                      onClick={() => void downloadSharedPdf(state.record)}
                      className="h-10 px-3.5"
                    >
                      Tải {formatBadgeMeta(bookFormat(state.record)).label}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

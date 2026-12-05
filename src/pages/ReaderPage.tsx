import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { AlertTriangle, ArrowLeft, Eye, EyeOff, Lock, RefreshCw, WifiOff } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { Reader } from '@/components/reader/Reader'
import { BookCover } from '@/components/ui/BookCover'
import { Button, Spinner } from '@/components/ui/Button'
import { ensureBookBlob } from '@/lib/cloudSync'
import type { ComicArchiveDocument } from '@/lib/comic'
import { db } from '@/lib/db'
import { ebookErrorMessage } from '@/lib/ebook'
import type { FoliateBook } from '@/lib/foliate/view.js'
import { bookCategory, bookFormat, formatBadgeMeta } from '@/lib/formats'
import {
  forgetBookPassword,
  getRememberedPassword,
  openPdf,
  passwordErrorKind,
  pdfErrorMessage,
  rememberBookPassword,
} from '@/lib/pdf'
import { usePreferences, type ReaderTheme } from '@/lib/preferencesContext'
import type { Book } from '@/lib/types'

const EbookReader = lazy(() =>
  import('@/components/reader/EbookReader').then((m) => ({ default: m.EbookReader })),
)
const ComicReader = lazy(() =>
  import('@/components/reader/ComicReader').then((m) => ({ default: m.ComicReader })),
)

type LoadState =
  | { status: 'loading'; downloadPercent?: number }
  | { status: 'password'; incorrect: boolean }
  | { status: 'error'; message: string }
  | { status: 'ready-pdf'; doc: PDFDocumentProxy }
  | { status: 'ready-ebook'; foliateBook: FoliateBook }
  | { status: 'ready-comic'; archive: ComicArchiveDocument }

export function ReaderPage() {
  const { bookId } = useParams()
  const { prefs } = usePreferences()
  const book = useLiveQuery(
    async () => (bookId ? ((await db.books.get(bookId)) ?? null) : null),
    [bookId],
  )
  const [attempt, setAttempt] = useState(0)

  if (book === undefined) return <ReaderLoading theme={prefs.readerTheme} />
  if (book === null) return <ReaderMissing theme={prefs.readerTheme} />

  return (
    <BookReader
      key={`${book.id}:${attempt}`}
      book={book}
      theme={prefs.readerTheme}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  )
}

function BookReader({
  book,
  theme,
  onRetry,
}: {
  book: Book
  theme: ReaderTheme
  onRetry: () => void
}) {
  const [password, setPassword] = useState<string | undefined>(() =>
    getRememberedPassword(book.id),
  )
  const [passwordInput, setPasswordInput] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const bookRef = useRef(book)

  useEffect(() => {
    bookRef.current = book
  }, [book])

  useEffect(() => {
    let cancelled = false
    let cleanup: (() => void | Promise<void>) | null = null

    void (async () => {
      try {
        const latest = (await db.books.get(book.id)) ?? bookRef.current
        const blob = await ensureBookBlob(latest, (percent) => {
          if (!cancelled) setState({ status: 'loading', downloadPercent: percent })
        })
        const format = bookFormat(latest)
        const category = bookCategory(latest)

        if (category === 'pdf') {
          const loaded = await openPdf(blob, { password })
          if (cancelled) {
            void loaded.destroy()
            return
          }
          if (password) rememberBookPassword(book.id, password)
          cleanup = loaded.destroy
          setState({ status: 'ready-pdf', doc: loaded.doc })
        } else if (category === 'ebook') {
          const { openFoliateBook } = await import('@/lib/ebook')
          const foliateBook = await openFoliateBook(blob, latest.fileName, format)
          if (cancelled) {
            foliateBook.destroy?.()
            return
          }
          cleanup = () => foliateBook.destroy?.()
          setState({ status: 'ready-ebook', foliateBook })
        } else {
          const { openComicArchive } = await import('@/lib/comic')
          const archive = await openComicArchive(blob, latest.fileName, password)
          if (cancelled) {
            archive.destroy()
            return
          }
          cleanup = () => archive.destroy()
          setState({ status: 'ready-comic', archive })
        }
      } catch (error) {
        if (cancelled) return
        const pwKind = passwordErrorKind(error)
        if (pwKind) {
          if (pwKind === 'incorrect') forgetBookPassword(book.id)
          setState({ status: 'password', incorrect: pwKind === 'incorrect' })
          return
        }
        const category = bookCategory(bookRef.current)
        setState({
          status: 'error',
          message:
            error instanceof Error && error.message === 'missing-file'
              ? 'Tệp sách của cuốn này không còn trên thiết bị.'
              : category === 'pdf'
                ? pdfErrorMessage(error)
                : ebookErrorMessage(error),
        })
      }
    })()

    return () => {
      cancelled = true
      if (cleanup) void Promise.resolve(cleanup()).catch(() => undefined)
    }
  }, [book.id, password])

  if (state.status === 'ready-pdf') return <Reader book={book} doc={state.doc} />
  if (state.status === 'ready-ebook') {
    return (
      <Suspense fallback={<ReaderLoading theme={theme} />}>
        <EbookReader book={book} foliateBook={state.foliateBook} />
      </Suspense>
    )
  }
  if (state.status === 'ready-comic') {
    return (
      <Suspense fallback={<ReaderLoading theme={theme} />}>
        <ComicReader book={book} archive={state.archive} />
      </Suspense>
    )
  }

  if (state.status === 'password') {
    const unlock = () => {
      if (!passwordInput) return
      setState({ status: 'loading' })
      setPassword(passwordInput)
    }
    return (
      <ReaderStateScreen
        theme={theme}
        book={book}
        icon={<Lock size={21} className="text-accent-text" />}
        eyebrow="Tệp được mã hoá"
        title="Nhập mật khẩu để đọc"
        message={
          state.incorrect
            ? 'Mật khẩu chưa chính xác. Vui lòng thử lại.'
            : 'Tài liệu này yêu cầu mật khẩu. Mật khẩu chỉ dùng trong phiên đọc hiện tại.'
        }
        actions={
          <form
            onSubmit={(event) => {
              event.preventDefault()
              unlock()
            }}
            className="flex w-full flex-col items-center gap-3"
          >
            <div className="relative flex w-full max-w-[290px] items-center">
              <input
                type={showPassword ? 'text' : 'password'}
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                autoFocus
                placeholder="Mật khẩu PDF…"
                className="reader-input h-10 w-full rounded-full pl-4 pr-10 text-[12px] outline-none"
                aria-label="Mật khẩu PDF"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="reader-btn absolute right-1.5 h-7 w-7"
              >
                {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="submit" size="sm" disabled={!passwordInput}>
                Mở sách
              </Button>
              <LibraryLink />
            </div>
          </form>
        }
      />
    )
  }

  if (state.status === 'error') {
    const fmt = formatBadgeMeta(bookFormat(book))
    return (
      <ReaderStateScreen
        theme={theme}
        book={book}
        icon={<AlertTriangle size={22} className="text-amber-500" />}
        eyebrow="Không thể mở sách"
        title={`Tệp ${fmt.label} gặp sự cố`}
        message={state.message}
        actions={
          <>
            <Button size="sm" icon={<RefreshCw size={14} />} onClick={onRetry}>
              Thử mở lại
            </Button>
            <LibraryLink />
          </>
        }
      />
    )
  }

  return (
    <ReaderStateScreen
      theme={theme}
      book={book}
      icon={<Spinner className="h-6 w-6" />}
      eyebrow={state.downloadPercent !== undefined ? 'Đang tải từ đám mây' : 'Đang chuẩn bị'}
      title={book.title}
      message={
        state.downloadPercent !== undefined
          ? `Đang tải bản ${formatBadgeMeta(bookFormat(book)).label} về máy để đọc mượt và dùng ngoại tuyến (${state.downloadPercent}%)…`
          : 'Lumen đang mở tài liệu và dựng các trang. Tệp lớn có thể mất vài giây.'
      }
      progress={state.downloadPercent}
      actions={
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--reader-muted)] transition-colors hover:text-[var(--reader-ink)]"
        >
          <ArrowLeft size={12} /> Quay lại thư viện
        </Link>
      }
    />
  )
}

function ReaderLoading({ theme }: { theme: ReaderTheme }) {
  return (
    <div
      className="reader-shell flex h-dvh items-center justify-center"
      data-reader-theme={theme}
    >
      <Spinner className="h-6 w-6" />
    </div>
  )
}

function ReaderMissing({ theme }: { theme: ReaderTheme }) {
  return (
    <ReaderStateScreen
      theme={theme}
      icon={<WifiOff size={22} className="text-amber-500" />}
      eyebrow="Không tìm thấy"
      title="Cuốn sách này không còn trong thư viện"
      message="Có thể sách đã bị xoá hoặc đường dẫn không còn đúng. Hãy quay lại thư viện để chọn một cuốn khác."
      actions={<LibraryLink />}
    />
  )
}

function ReaderStateScreen({
  theme,
  book,
  icon,
  eyebrow,
  title,
  message,
  progress,
  actions,
}: {
  theme: ReaderTheme
  book?: Book
  icon: ReactNode
  eyebrow: string
  title: string
  message: string
  progress?: number
  actions: ReactNode
}) {
  return (
    <div
      className="reader-shell flex h-dvh flex-col overflow-hidden"
      data-reader-theme={theme}
    >
      <header className="reader-surface flex h-[58px] shrink-0 items-center gap-1.5 border-b px-2">
        <Link to="/" aria-label="Về thư viện" className="reader-btn h-10 w-10">
          <ArrowLeft size={19} />
        </Link>
        <p className="min-w-0 flex-1 truncate text-[12px] font-semibold">
          {book?.title ?? 'Lumen'}
        </p>
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
        <div
          className="pointer-events-none absolute inset-0 opacity-45"
          style={{
            background:
              'radial-gradient(60% 50% at 50% 30%, color-mix(in oklab, var(--accent) 12%, transparent) 0%, transparent 70%)',
          }}
          aria-hidden="true"
        />
        <div className="relative w-full max-w-[390px] text-center">
          {book && (
            <div className="book-object mx-auto mb-6 h-[156px] w-[108px] overflow-hidden bg-surface-2">
              <BookCover book={book} priority />
            </div>
          )}

          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] shadow-sm">
            {icon}
          </span>

          <p className="mt-4 text-[10px] font-semibold uppercase tracking-[0.18em] reader-muted">
            {eyebrow}
          </p>
          <h1 className="mt-1.5 text-balance font-display text-[22px] font-semibold leading-tight tracking-[-0.02em]">
            {title}
          </h1>
          <p className="mx-auto mt-2.5 max-w-[330px] text-[12px] leading-relaxed reader-muted">
            {message}
          </p>

          {progress !== undefined && (
            <div className="mx-auto mt-4 h-1.5 w-full max-w-[240px] overflow-hidden rounded-full bg-[var(--reader-hover)]">
              <div
                className="h-full rounded-full accent-gradient transition-[width] duration-200"
                style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
              />
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{actions}</div>
        </div>
      </div>
    </div>
  )
}

function LibraryLink() {
  return (
    <Link
      to="/"
      className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-3.5 text-[13px] font-medium transition-colors hover:bg-[var(--reader-hover)]"
    >
      <ArrowLeft size={14} />
      Về thư viện
    </Link>
  )
}

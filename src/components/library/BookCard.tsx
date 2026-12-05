import type { CSSProperties } from 'react'
import {
  BookOpen,
  Cloud,
  CloudAlert,
  CloudDownload,
  CloudUpload,
  Download,
  Heart,
  Link2,
  MoreHorizontal,
  Pencil,
  Play,
  Share2,
  Trash2,
} from 'lucide-react'
import { BookCover } from '@/components/ui/BookCover'
import { ProgressRing } from '@/components/ui/ProgressRing'
import { Dropdown, type DropdownOption } from '@/components/ui/Dropdown'
import { bookCategory, bookFormat, formatBadgeMeta } from '@/lib/formats'
import type { Book } from '@/lib/types'
import { formatNumber, formatPercent, hexToRgba, relativeTime } from '@/lib/utils'

export interface BookActionProps {
  onOpen: (book: Book) => void
  onToggleFavorite: (book: Book) => void
  onRename: (book: Book) => void
  onUploadCloud?: (book: Book) => void
  onShare?: (book: Book) => void
  onDownload: (book: Book) => void
  onDelete: (book: Book) => void
}

function buildMenuOptions(book: Book, actions: BookActionProps): DropdownOption[] {
  const options: DropdownOption[] = [
    {
      label: 'Đọc sách',
      icon: <BookOpen size={14} />,
      onSelect: () => actions.onOpen(book),
    },
    {
      label: book.favorite ? 'Bỏ yêu thích' : 'Yêu thích',
      icon: <Heart size={14} className={book.favorite ? 'fill-current text-rose-500' : undefined} />,
      onSelect: () => actions.onToggleFavorite(book),
    },
    {
      label: 'Đổi tên',
      icon: <Pencil size={14} />,
      onSelect: () => actions.onRename(book),
    },
  ]

  if (actions.onUploadCloud && book.cloudStatus !== 'synced' && book.cloudStatus !== 'cloud-only') {
    options.push({
      label: book.cloudStatus === 'uploading' ? 'Đang tải lên đám mây…' : 'Tải lên đám mây',
      icon: <CloudUpload size={14} />,
      onSelect: () => actions.onUploadCloud?.(book),
      separatorBefore: true,
    })
  }
  if (actions.onShare) {
    options.push({
      label: book.shareCode ? 'Quản lý link chia sẻ' : 'Chia sẻ link rút gọn',
      icon: book.shareCode ? <Link2 size={14} className="text-accent-text" /> : <Share2 size={14} />,
      onSelect: () => actions.onShare?.(book),
      separatorBefore: !actions.onUploadCloud || book.cloudStatus === 'synced' || book.cloudStatus === 'cloud-only',
    })
  }

  options.push(
    {
      label: 'Tải xuống',
      icon: <Download size={14} />,
      onSelect: () => actions.onDownload(book),
    },
    {
      label: 'Xoá khỏi thư viện',
      icon: <Trash2 size={14} />,
      onSelect: () => actions.onDelete(book),
      danger: true,
      separatorBefore: true,
    },
  )

  return options
}

interface BookCardProps extends BookActionProps {
  book: Book
  index?: number
}

/** Only non-text documents need a label — a normal PDF is the expected case. */
function documentKindLabel(book: Book) {
  const kind = book.insight?.kind
  if (kind === 'scanned') return 'PDF ảnh'
  if (kind === 'mixed') return 'Hỗn hợp'
  if (kind === 'empty') return 'Trống'
  return null
}

export function BookCard({ book, index = 0, ...actions }: BookCardProps) {
  const options = buildMenuOptions(book, actions)
  const percent = book.progress.percent
  const showProgress = percent > 0
  const kindLabel = documentKindLabel(book)
  const fmt = formatBadgeMeta(bookFormat(book))
  const category = bookCategory(book)
  const unitLabel = category === 'ebook' ? 'phần' : 'trang'

  return (
    <article
      className="group relative animate-rise"
      style={{ animationDelay: `${Math.min(index, 14) * 28}ms` }}
    >
      <button
        type="button"
        onClick={() => actions.onOpen(book)}
        aria-label={`Đọc ${book.title}`}
        className="block w-full rounded-[14px] text-left focus-visible:outline-offset-4"
      >
        <div
          className="book-object aspect-[3/4] overflow-hidden bg-surface-2"
          style={{ '--cover-glow': hexToRgba(book.accent, 0.52) } as CSSProperties}
        >
          <BookCover book={book} />

          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/72 via-black/22 to-transparent" />

          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex h-11 w-11 translate-y-2 scale-90 items-center justify-center rounded-full bg-white/95 text-[#121318] opacity-0 shadow-xl transition-all duration-300 group-hover:translate-y-0 group-hover:scale-100 group-hover:opacity-100">
              <Play size={15} className="ml-0.5 fill-current" />
            </span>
          </div>

          <div className="absolute left-2.5 top-2.5 flex items-center gap-1">
            <span className="inline-flex h-6 items-center rounded-full border border-white/20 bg-black/50 px-2 text-[9px] font-bold tracking-wider text-white backdrop-blur-md">
              {fmt.label}
              {book.comicMeta?.isManga ? ' · RTL' : ''}
            </span>
            {book.favorite === 1 && (
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/35 text-rose-300 backdrop-blur-md">
                <Heart size={11} className="fill-current" />
              </span>
            )}
            {book.shareCode && (
              <span
                title="Đang chia sẻ qua link rút gọn"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/40 text-sky-300 backdrop-blur-md"
              >
                <Link2 size={11} />
              </span>
            )}
            {book.cloudStatus === 'cloud-only' && (
              <span
                title="Lưu trên đám mây — nhấn để tải về đọc"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/40 text-emerald-300 backdrop-blur-md"
              >
                <CloudDownload size={11} />
              </span>
            )}
            {book.cloudStatus === 'synced' && !book.shareCode && (
              <span
                title="Đã đồng bộ đám mây"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/35 text-emerald-300 backdrop-blur-md"
              >
                <Cloud size={11} />
              </span>
            )}
            {book.cloudStatus === 'uploading' && (
              <span
                title="Đang tải PDF lên đám mây…"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/45 text-sky-300 backdrop-blur-md"
              >
                <CloudUpload size={11} className="animate-pulse" />
              </span>
            )}
            {book.cloudStatus === 'error' && (
              <span
                title="Đồng bộ đám mây thất bại — nhấn menu để tải lại"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-white/15 bg-black/45 text-amber-300 backdrop-blur-md"
              >
                <CloudAlert size={11} />
              </span>
            )}
          </div>

          <div className="absolute inset-x-0 bottom-0 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[10.5px] font-medium text-white/90">
                {book.status === 'finished'
                  ? 'Đã đọc xong'
                  : showProgress
                    ? `Trang ${book.progress.page}`
                    : `${formatNumber(book.pageCount)} trang`}
              </span>
              {showProgress && (
                <span className="shrink-0 text-[10.5px] font-semibold tabular-nums text-white">
                  {formatPercent(percent)}
                </span>
              )}
            </div>
            <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-white/25">
              <div
                className="h-full rounded-full bg-white transition-[width] duration-500"
                style={{ width: `${Math.max(showProgress ? 3 : 0, percent * 100)}%` }}
              />
            </div>
          </div>
        </div>
      </button>

      <div className="absolute right-2.5 top-2.5">
        <Dropdown
          label={`Tuỳ chọn cho ${book.title}`}
          options={options}
          trigger={<MoreHorizontal size={16} />}
          triggerClassName="flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/35 text-white opacity-100 backdrop-blur-md transition-all hover:bg-black/55 sm:opacity-0 sm:group-hover:opacity-100"
          menuClassName="w-52"
        />
      </div>

      <div className="mt-3.5 flex items-start justify-between gap-2 px-0.5">
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 font-display text-[14px] font-semibold leading-[1.35] tracking-[-0.01em] text-ink">
            {book.title}
          </h3>
          <p className="mt-1 truncate text-[11.5px] text-muted">{book.author}</p>
          <p className="mt-1 truncate text-[10.5px] text-muted/80">
            {formatNumber(book.pageCount)} {unitLabel}
            {kindLabel ? ` · ${kindLabel}` : ''} ·{' '}
            {relativeTime(book.lastOpenedAt || book.addedAt)}
          </p>
        </div>
        {showProgress && (
          <ProgressRing
            value={percent}
            size={32}
            stroke={2.5}
            showValue
            className="mt-0.5 shrink-0"
          />
        )}
      </div>
    </article>
  )
}

export function BookListRow({ book, index = 0, ...actions }: BookCardProps) {
  const options = buildMenuOptions(book, actions)
  const percent = book.progress.percent
  const showProgress = percent > 0
  const kindLabel = documentKindLabel(book)
  const fmt = formatBadgeMeta(bookFormat(book))

  return (
    <article
      className="group flex animate-rise items-center gap-2 rounded-2xl border border-transparent px-2 py-2.5 transition-colors hover:border-line/80 hover:bg-surface/70 sm:gap-3 sm:px-3"
      style={{ animationDelay: `${Math.min(index, 14) * 20}ms` }}
    >
      <button
        type="button"
        onClick={() => actions.onOpen(book)}
        aria-label={`Đọc ${book.title}`}
        className="flex min-w-0 flex-1 items-center gap-3 text-left sm:gap-4"
      >
        <div className="book-object h-[84px] w-[60px] shrink-0 overflow-hidden">
          <BookCover book={book} compact />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">
              {book.title}
            </h3>
            <span
              className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[8.5px] font-bold tracking-wider ${fmt.badgeClass}`}
            >
              {fmt.label}
            </span>
            {book.favorite === 1 && <Heart size={11} className="shrink-0 fill-current text-rose-500" />}
            {kindLabel && (
              <span className="shrink-0 rounded-full bg-ink/[0.06] px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-wider text-muted">
                {kindLabel}
              </span>
            )}
            {book.status === 'finished' && (
              <span className="hidden shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-wider text-emerald-600 sm:inline dark:text-emerald-400">
                Xong
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11px] text-muted">{book.author}</p>

          <div className="mt-2 flex items-center gap-2.5">
            <div className="h-1 w-full max-w-[180px] overflow-hidden rounded-full bg-ink/[0.08]">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-500"
                style={{ width: `${Math.max(showProgress ? 2 : 0, percent * 100)}%` }}
              />
            </div>
            <span className="shrink-0 text-[9.5px] tabular-nums text-muted">
              {showProgress
                ? `${book.progress.page}/${formatNumber(book.pageCount)} trang`
                : `${formatNumber(book.pageCount)} trang`}
            </span>
          </div>

          <p className="mt-1.5 hidden text-[9.5px] text-muted/80 sm:block">
            {relativeTime(book.lastOpenedAt || book.addedAt)} · {formatPercent(percent)}
          </p>
        </div>
      </button>

      <Dropdown
        label={`Tuỳ chọn cho ${book.title}`}
        options={options}
        trigger={<MoreHorizontal size={17} />}
        triggerClassName="flex h-8 w-8 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
        menuClassName="w-48"
      />
    </article>
  )
}

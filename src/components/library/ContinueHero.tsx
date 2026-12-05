import type { CSSProperties } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  HardDrive,
  Highlighter,
  Languages,
  Play,
  Search,
  Sparkles,
  Upload,
  WifiOff,
} from 'lucide-react'
import { BookCover } from '@/components/ui/BookCover'
import { Button } from '@/components/ui/Button'
import { bookCategory, bookFormat, formatBadgeMeta } from '@/lib/formats'
import type { Book } from '@/lib/types'
import { formatNumber, formatPercent, hexToRgba } from '@/lib/utils'

export function ContinueHero({ book, onOpen }: { book: Book; onOpen: (book: Book) => void }) {
  const fmt = formatBadgeMeta(bookFormat(book))
  const unit = bookCategory(book) === 'ebook' ? 'phần' : 'trang'
  return (
    <section
      className="editorial-card relative isolate overflow-hidden rounded-[24px]"
      style={{ '--hero-accent': book.accent } as CSSProperties}
    >
      {book.cover && (
        <img
          src={book.cover}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover object-top opacity-[0.11] blur-3xl dark:opacity-15"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-surface/95 via-surface/85 to-surface/40" />
      <div
        className="pointer-events-none absolute -right-12 -top-20 h-64 w-64 rounded-full blur-3xl"
        style={{ background: hexToRgba(book.accent, 0.16) }}
      />

      <div className="relative flex items-center gap-5 p-5 sm:gap-8 sm:p-7 lg:p-8">
        <button
          type="button"
          onClick={() => onOpen(book)}
          aria-label={`Đọc tiếp ${book.title}`}
          className="group relative hidden w-[108px] shrink-0 text-left sm:block lg:w-[126px]"
        >
          <div
            className="book-object book-object-interactive aspect-[3/4] overflow-hidden"
            style={{ '--cover-glow': hexToRgba(book.accent, 0.55) } as CSSProperties}
          >
            <BookCover book={book} priority />
          </div>
          <div className="absolute -bottom-2.5 -right-2.5 flex h-11 w-11 items-center justify-center rounded-full border border-line bg-elevated shadow-md">
            <span className="text-[11px] font-bold tabular-nums text-accent-text">
              {formatPercent(book.progress.percent)}
            </span>
          </div>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/20 bg-accent-soft px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-accent-text">
              <Sparkles size={11} />
              {book.progress.percent > 0 ? 'Đang mở trên bàn đọc' : 'Ấn phẩm mới thêm'}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[9.5px] font-bold tracking-wider ${fmt.badgeClass}`}
            >
              {fmt.label}
              {book.comicMeta?.isManga ? ' · Manga' : ''}
            </span>
            <span className="hidden text-[11px] tabular-nums text-muted sm:inline">
              {book.progress.chapterLabel
                ? book.progress.chapterLabel
                : book.progress.percent > 0
                  ? `Trang ${formatNumber(book.progress.page)} / ${formatNumber(book.pageCount)}`
                  : `${formatNumber(book.pageCount)} ${unit}`}
            </span>
          </div>

          <h2 className="mt-3.5 line-clamp-2 font-display text-[24px] font-semibold leading-[1.18] tracking-[-0.02em] text-ink sm:text-[31px]">
            {book.title}
          </h2>
          <p className="mt-1.5 truncate text-[13px] text-muted">{book.author}</p>

          <div className="mt-5 flex flex-wrap items-center gap-4">
            <Button
              size="md"
              className="h-10 px-5 text-[13px]"
              icon={<Play size={13} className="fill-current" />}
              onClick={() => onOpen(book)}
            >
              {book.progress.percent > 0 ? 'Đọc tiếp' : 'Bắt đầu đọc'}
            </Button>

            <div className="flex min-w-[160px] max-w-[260px] flex-1 items-center gap-2.5">
              <div className="h-[5px] flex-1 overflow-hidden rounded-full bg-ink/[0.09]">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-700"
                  style={{
                    width: `${Math.max(book.progress.percent > 0 ? 3 : 0, book.progress.percent * 100)}%`,
                  }}
                />
              </div>
              <span className="text-[11px] font-semibold tabular-nums text-muted">
                {formatPercent(book.progress.percent)}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpen(book)}
          aria-label="Mở sách"
          className="absolute right-5 top-5 hidden h-9 w-9 items-center justify-center rounded-full border border-line bg-surface/80 text-muted transition-colors hover:border-ink/20 hover:bg-surface hover:text-ink lg:flex"
        >
          <ArrowUpRight size={16} />
        </button>
      </div>
    </section>
  )
}

export function WelcomeHero({ onUpload }: { onUpload: () => void }) {
  return (
    <section className="editorial-card relative isolate overflow-hidden rounded-[26px] p-6 sm:p-9 lg:p-11">
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-28 right-0 h-72 w-72 rounded-full bg-amber-500/10 blur-3xl" />

      <div className="relative grid items-center gap-10 lg:grid-cols-[1.15fr_0.85fr]">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/20 bg-accent-soft px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent-text">
            <BookOpen size={12} />
            Đa định dạng · PDF · EPUB · Kindle · Manga
          </span>
          <h1 className="mt-4 max-w-xl font-display text-[34px] font-semibold leading-[1.12] tracking-[-0.025em] text-ink sm:text-[44px] lg:text-[48px]">
            Không gian đọc sách &amp; truyện
            <br />
            <span className="text-gradient">yên tĩnh & thông minh.</span>
          </h1>
          <p className="mt-4 max-w-lg text-[14px] leading-relaxed text-muted">
            Hỗ trợ trọn bộ chuẩn <strong>PDF, EPUB, Amazon Kindle (AZW3, MOBI, AZW, PRC), FB2</strong> và{' '}
            <strong>Truyện tranh / Manga (CBZ, CBR, CBT, CB7)</strong> — tự nhận diện bìa, đọc RTL/Webtoon,
            đồng bộ đám mây và Trợ lý AI ngay trong trang đọc.
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3.5">
            <Button
              size="lg"
              icon={<Upload size={16} />}
              onClick={onUpload}
              className="h-11 px-6 text-[13.5px]"
            >
              Thêm sách / truyện đầu tiên
            </Button>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
              <HardDrive size={14} />
              Kéo thả nhiều tệp PDF, EPUB, AZW3, CBZ, CBR…
            </span>
          </div>

          <div className="mt-8 grid grid-cols-2 gap-3 border-t border-line pt-6 sm:grid-cols-4">
            {[
              { icon: WifiOff, label: 'Đọc ngoại tuyến' },
              { icon: Languages, label: 'AI dịch cả sách' },
              { icon: Highlighter, label: 'Highlight & ghi chú' },
              { icon: Search, label: 'Tìm tiếng Việt' },
            ].map((feature) => (
              <div
                key={feature.label}
                className="flex items-center gap-2 text-[12px] font-medium text-ink-soft"
              >
                <feature.icon size={14} className="shrink-0 text-accent-text" />
                <span>{feature.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Tactile editorial manuscript & hardcover visual */}
        <div
          className="relative mx-auto hidden h-[310px] w-full max-w-[360px] md:block"
          aria-hidden="true"
        >
          <div className="book-object absolute left-2 top-9 h-[215px] w-[152px] rotate-[-7deg] overflow-hidden border border-white/10 bg-[#121622] p-4 text-[#f4f6fb]">
            <div className="absolute inset-2 rounded-[3px] border border-white/12" />
            <p className="relative text-[8.5px] uppercase tracking-[0.24em] text-indigo-200/70">
              Monograph
            </p>
            <p className="relative mt-4 font-display text-[15px] font-semibold leading-snug">
              Nghệ thuật đọc sâu
            </p>
            <div className="relative mt-6 space-y-2">
              {[92, 76, 86, 58].map((width, index) => (
                <div
                  key={index}
                  className="h-[3px] rounded-full bg-white/18"
                  style={{ width: `${width}%` }}
                />
              ))}
            </div>
            <p className="relative mt-7 border-t border-white/14 pt-2 text-[8px] uppercase tracking-[0.2em] text-indigo-200/55">
              Lumen · 2026
            </p>
          </div>

          <div className="absolute left-1/2 top-1/2 w-[238px] -translate-x-1/2 -translate-y-1/2 rotate-[1.5deg] rounded-[18px] border border-line bg-white p-5 text-[#121318] shadow-[0_28px_64px_-22px_rgba(18,19,24,0.34)]">
            <div className="flex items-center justify-between border-b border-black/8 pb-2.5">
              <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-[#6c707d]">
                Chương IV · Trang 42
              </span>
              <Sparkles size={13} className="text-[#3b5bdb]" />
            </div>
            <p className="mt-3.5 font-display text-[16px] font-semibold leading-snug text-[#121318]">
              Đọc chậm để hiểu sâu,
              <br />
              ghi lại điều đáng nhớ.
            </p>
            <div className="mt-3.5 space-y-2">
              <div className="h-1.5 w-full rounded bg-black/[0.06]" />
              <div className="h-1.5 w-[88%] rounded bg-black/[0.06]" />
              <div className="h-1.5 w-[76%] rounded bg-amber-300/75" />
              <div className="h-1.5 w-[92%] rounded bg-black/[0.06]" />
            </div>
            <div className="mt-4 flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#3b5bdb]/10 px-2.5 py-1 text-[9px] font-semibold text-[#2c46b5]">
                <Languages size={10} /> Đã dịch song ngữ
              </span>
              <span className="rounded-full bg-black/[0.05] px-2 py-1 text-[9px] font-medium text-[#6c707d]">
                3 ghi chú
              </span>
            </div>
          </div>

          <div className="absolute -right-1 top-5 flex items-center gap-2 rounded-full border border-line bg-elevated px-3 py-1.5 text-[10.5px] font-medium text-ink-soft shadow-md">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Sẵn sàng ngoại tuyến
          </div>
        </div>
      </div>
    </section>
  )
}

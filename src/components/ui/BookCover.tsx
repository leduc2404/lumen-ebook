import type { Book } from '@/lib/types'
import { cn, hexToRgba } from '@/lib/utils'

interface BookCoverProps {
  book: Pick<Book, 'title' | 'author' | 'cover' | 'accent'>
  className?: string
  compact?: boolean
  priority?: boolean
}

export function BookCover({ book, className, compact = false, priority = false }: BookCoverProps) {
  return (
    <div
      className={cn(
        'relative isolate h-full w-full overflow-hidden bg-surface-2',
        className,
      )}
    >
      {book.cover ? (
        <img
          src={book.cover}
          alt={`Bìa sách ${book.title}`}
          className="h-full w-full object-cover object-top"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
        />
      ) : (
        <div
          className="flex h-full w-full flex-col justify-between overflow-hidden p-4 text-[#faf5ea]"
          style={{
            background: `radial-gradient(120% 100% at 15% 0%, ${hexToRgba(book.accent, 0.92)} 0%, ${book.accent} 42%, #181410 100%)`,
          }}
        >
          <div
            className="pointer-events-none absolute inset-2 rounded-[4px] border border-[#fff7e6]/18"
            aria-hidden="true"
          />
          <span className="relative text-[8.5px] font-semibold uppercase tracking-[0.28em] text-[#fff6e3]/70">
            Lumen Press
          </span>
          <span
            className={cn(
              'relative font-display font-semibold leading-[1.18] tracking-[-0.015em]',
              compact ? 'line-clamp-3 text-sm' : 'line-clamp-5 text-lg',
            )}
          >
            {book.title}
          </span>
          <span className="relative truncate border-t border-[#fff6e3]/15 pt-2 text-[9.5px] uppercase tracking-[0.14em] text-[#fff6e3]/70">
            {book.author}
          </span>
        </div>
      )}

      {/* Tactile spine crease & bookplate edge sheen */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-[8%] bg-gradient-to-r from-black/32 via-black/10 to-transparent" />
      <div className="pointer-events-none absolute inset-y-0 left-[6.5%] w-px bg-white/25 mix-blend-overlay" />
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-black/12 dark:ring-white/10" />
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] bg-gradient-to-tr from-black/10 via-transparent to-white/12 opacity-65" />
    </div>
  )
}

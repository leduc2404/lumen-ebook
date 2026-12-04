import { useId } from 'react'
import { cn } from '@/lib/utils'

export function LogoMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg
      viewBox="0 0 512 512"
      className={cn('shrink-0', className)}
      role="img"
      aria-label="Lumen"
    >
      <defs>
        <linearGradient id={`${id}-bg`} x1="48" y1="24" x2="464" y2="488" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="#0f172a" />
        </linearGradient>
        <radialGradient
          id={`${id}-shine`}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(136 86) rotate(40) scale(410)"
        >
          <stop stopColor="#fff8eb" stopOpacity="0.28" />
          <stop offset="1" stopColor="#fff8eb" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill={`url(#${id}-bg)`} />
      <rect width="512" height="512" rx="112" fill={`url(#${id}-shine)`} />
      <rect
        x="26"
        y="26"
        width="460"
        height="460"
        rx="90"
        fill="none"
        stroke="#fff7e8"
        strokeOpacity="0.18"
        strokeWidth="6"
      />
      <path
        d="M256 382c-38-24-82-36-132-34-8 .3-12-5-12-13V206c0-9 5-14 14-14 50-2 95 10 130 34 35-24 80-36 130-34 9 0 14 5 14 14v129c0 8-4 14-12 13-50-2-94 10-132 34Z"
        fill="#fdfaf2"
        fillOpacity="0.97"
      />
      <path d="M256 202v176" stroke="var(--accent)" strokeWidth="11" strokeLinecap="round" opacity="0.85" />
      <path
        d="M154 240c26 1 52 7 72 19M154 281c26 1 52 7 72 19M154 322c26 1 52 7 72 19"
        stroke="var(--accent)"
        strokeWidth="9"
        strokeLinecap="round"
        opacity="0.24"
      />
      <path
        d="M358 240c-26 1-52 7-72 19M358 281c-26 1-52 7-72 19M358 322c-26 1-52 7-72 19"
        stroke="var(--accent)"
        strokeWidth="9"
        strokeLinecap="round"
        opacity="0.24"
      />
      <path
        d="M256 106l9 24 24 9-24 9-9 24-9-24-24-9 24-9 9-24Z"
        fill="#f6dfa8"
        opacity="0.95"
      />
    </svg>
  )
}

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <LogoMark className="h-9 w-9 shadow-[0_8px_20px_-8px_rgba(24,18,10,0.45)]" />
      {!compact && (
        <div className="min-w-0 leading-tight">
          <div className="font-display text-[20px] font-semibold tracking-[-0.025em] text-ink">
            Lumen
          </div>
          <div className="text-[9.5px] font-medium uppercase tracking-[0.22em] text-muted">
            Reading Atelier
          </div>
        </div>
      )}
    </div>
  )
}

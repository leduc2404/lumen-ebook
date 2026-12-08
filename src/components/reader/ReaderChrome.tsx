import type { CSSProperties, ReactNode, Ref } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react'
import { Button, IconButton } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { cn } from '@/lib/utils'

export interface MobileDockAction {
  id: string
  label: string
  icon: ReactNode
  active?: boolean
  badgeDot?: boolean
  onClick: () => void
}

interface MobileReaderDockProps {
  visible: boolean
  attachRef?: Ref<HTMLDivElement>
  progressPercent: number
  rangeMin: number
  rangeMax: number
  rangeValue: number
  rangeDir?: 'ltr' | 'rtl'
  onRangeChange: (value: number) => void
  progressLabel: string
  onTapProgress?: () => void
  onPrev: () => void
  onNext: () => void
  prevDisabled?: boolean
  nextDisabled?: boolean
  prevLabel?: string
  nextLabel?: string
  actions: MobileDockAction[]
}

/**
 * Unified thumb-zone bottom bar for mobile viewports (< 768px).
 * Row 1: full-width page/progress scrubber.
 * Row 2: 4–5 touch-first actions (>= 46px targets) with zero duplication of header buttons.
 */
export function MobileReaderDock({
  visible,
  attachRef,
  progressPercent,
  rangeMin,
  rangeMax,
  rangeValue,
  rangeDir = 'ltr',
  onRangeChange,
  progressLabel,
  onTapProgress,
  onPrev,
  onNext,
  prevDisabled = false,
  nextDisabled = false,
  prevLabel = 'Trang trước',
  nextLabel = 'Trang sau',
  actions,
}: MobileReaderDockProps) {
  const clampedPct = Math.max(0, Math.min(100, progressPercent))
  return (
    <div
      ref={attachRef}
      className={cn(
        'reader-surface absolute inset-x-0 bottom-0 z-30 border-t pb-[env(safe-area-inset-bottom)] shadow-[0_-18px_45px_-28px_rgba(0,0,0,0.45)] transition-all duration-300 md:hidden',
        !visible && 'pointer-events-none translate-y-[115%] opacity-0',
      )}
    >
      {/* Row 1: Progress scrubber */}
      <div className="flex items-center gap-1 px-2 pb-1 pt-1.5">
        <button
          type="button"
          onClick={onPrev}
          disabled={prevDisabled}
          aria-label={prevLabel}
          className="reader-btn h-9 w-9 shrink-0 disabled:opacity-30"
        >
          <ChevronLeft size={18} />
        </button>

        <input
          type="range"
          min={rangeMin}
          max={Math.max(rangeMin, rangeMax)}
          step={1}
          value={rangeValue}
          dir={rangeDir}
          onChange={(event) => onRangeChange(Number(event.target.value))}
          className="range flex-1"
          style={{ '--range-progress': `${clampedPct}%` } as CSSProperties}
          aria-label="Thanh tiến độ đọc"
        />

        {onTapProgress ? (
          <button
            type="button"
            onClick={onTapProgress}
            title="Nhấn để nhảy nhanh"
            className="min-w-[54px] shrink-0 rounded-full border border-[var(--reader-line)] bg-[var(--reader-hover)]/70 px-2 py-1 text-center text-[10.5px] font-semibold tabular-nums"
          >
            {progressLabel}
          </button>
        ) : (
          <span className="min-w-[46px] shrink-0 text-center text-[10.5px] font-semibold tabular-nums reader-muted">
            {progressLabel}
          </span>
        )}

        <button
          type="button"
          onClick={onNext}
          disabled={nextDisabled}
          aria-label={nextLabel}
          className="reader-btn h-9 w-9 shrink-0 disabled:opacity-30"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      {/* Row 2: Thumb-zone primary actions */}
      <div
        className="grid border-t border-[var(--reader-line)]/70 px-1 py-1"
        style={{ gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))` }}
      >
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            onClick={action.onClick}
            aria-label={action.label}
            aria-pressed={action.active}
            data-active={action.active ? 'true' : undefined}
            className={cn(
              'relative flex min-h-[46px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition-colors',
              action.active
                ? 'bg-[var(--reader-active)] text-accent-text'
                : 'text-[var(--reader-ink)]/85 active:bg-[var(--reader-hover)]',
            )}
          >
            <span className="relative inline-flex items-center justify-center">
              {action.icon}
              {action.badgeDot && (
                <span className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />
              )}
            </span>
            <span className="truncate text-[10px] font-medium leading-tight">{action.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

interface UnifiedTtsBarProps {
  open: boolean
  mobileDockVisible: boolean
  paused: boolean
  statusLabel: string
  sentence: string
  rate: number
  onTogglePause: () => void
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}

/**
 * Shared floating Read-Aloud player for PDF & Ebook readers.
 * Automatically clears MobileReaderDock when mobile chrome is visible.
 */
export function UnifiedTtsBar({
  open,
  mobileDockVisible,
  paused,
  statusLabel,
  sentence,
  rate,
  onTogglePause,
  onPrev,
  onNext,
  onClose,
}: UnifiedTtsBarProps) {
  if (!open) return null
  return (
    <div
      className={cn(
        'reader-tts absolute left-1/2 z-30 w-[calc(100%-1rem)] max-w-[560px] -translate-x-1/2 rounded-2xl p-2 transition-[bottom] duration-300 md:bottom-5',
        mobileDockVisible
          ? 'bottom-[calc(118px+env(safe-area-inset-bottom))]'
          : 'bottom-[calc(16px+env(safe-area-inset-bottom))]',
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onTogglePause}
          aria-label={paused ? 'Tiếp tục đọc' : 'Tạm dừng đọc'}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full accent-gradient text-white shadow-[0_8px_22px_-10px_var(--accent)]"
        >
          {paused ? (
            <Play size={16} className="ml-0.5 fill-current" />
          ) : (
            <Pause size={16} className="fill-current" />
          )}
        </button>

        <div className="min-w-0 flex-1 px-1">
          <div className="flex items-center gap-1.5 text-[8.5px] font-medium uppercase tracking-[0.1em] reader-muted">
            <Volume2 size={9.5} />
            <span className="truncate">{statusLabel}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug">
            {sentence || 'Đang tải nội dung để đọc…'}
          </p>
        </div>

        <IconButton label="Câu trước" size="sm" onClick={onPrev} className="reader-btn h-8 w-8">
          <SkipBack size={14} />
        </IconButton>
        <IconButton label="Câu tiếp theo" size="sm" onClick={onNext} className="reader-btn h-8 w-8">
          <SkipForward size={14} />
        </IconButton>
        <span className="hidden shrink-0 rounded-full border border-[var(--reader-line)] px-1.5 py-1 text-[8.5px] font-semibold tabular-nums reader-muted sm:inline">
          {rate.toFixed(1)}×
        </span>
        <IconButton label="Dừng đọc" size="sm" onClick={onClose} className="reader-btn h-8 w-8">
          <X size={15} />
        </IconButton>
      </div>
    </div>
  )
}

interface ReaderShortcutsModalProps {
  open: boolean
  mode: 'pdf' | 'ebook' | 'comic'
  onClose: () => void
}

const SHORTCUT_LISTS: Record<'pdf' | 'ebook' | 'comic', [string, string][]> = {
  pdf: [
    ['← / →  hoặc  J / K', 'Trang trước / Trang sau'],
    ['Space / Shift + Space', 'Lật trang tiếp / Quay lại'],
    ['V', 'Chuyển nhanh chế độ xem'],
    ['R', 'Xoay trang 90°'],
    ['+ / - / 0', 'Phóng to / Thu nhỏ / Về vừa khít'],
    ['/', 'Tìm kiếm trong sách'],
    ['A', 'Mở / đóng Trợ lý AI'],
    ['B', 'Đánh dấu trang hiện tại'],
    ['T', 'Bật / tắt Đọc to (TTS)'],
    ['Z', 'Chế độ đọc tối giản'],
    ['F', 'Toàn màn hình'],
    ['Alt + ←', 'Quay lại trang vừa nhảy tới'],
  ],
  ebook: [
    ['← / →  hoặc  J / K', 'Trang trước / Trang sau'],
    ['Space / PageDown', 'Chuyển sang trang tiếp theo'],
    ['/', 'Tìm kiếm xuyên suốt toàn sách'],
    ['A', 'Mở / đóng Trợ lý AI & Dịch sách'],
    ['B', 'Đánh dấu vị trí hiện tại (CFI)'],
    ['T', 'Bật / tắt Đọc to (TTS)'],
    ['Z', 'Chế độ đọc tối giản'],
    ['F', 'Toàn màn hình'],
    ['Esc', 'Đóng bảng điều khiển / hiện thanh công cụ'],
  ],
  comic: [
    ['← / →  hoặc  A / D', 'Chuyển trang (tự đảo theo Manga RTL / Comic LTR)'],
    ['1 / 2 / 3 / 4', 'Đổi chế độ: Đơn / Đôi / Webtoon / Lưới'],
    ['Shift + D', 'Đổi chiều đọc Manga (RTL) ↔ Comic (LTR)'],
    ['O', 'Tách riêng trang bìa khi xem 2 trang'],
    ['+ / - / 0', 'Phóng to / Thu nhỏ / Đặt lại 100%'],
    ['B', 'Đánh dấu trang truyện'],
    ['Z', 'Chế độ đọc tối giản toàn màn hình'],
    ['F', 'Toàn màn hình'],
  ],
}

export function ReaderShortcutsModal({ open, mode, onClose }: ReaderShortcutsModalProps) {
  const rows = SHORTCUT_LISTS[mode]
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Phím tắt trình đọc"
      description="Thao tác nhanh bằng bàn phím khi đọc trên máy tính."
      size="sm"
      footer={
        <Button size="sm" onClick={onClose}>
          Đóng
        </Button>
      }
    >
      <div className="divide-y divide-line/60">
        {rows.map(([keys, desc]) => (
          <div key={keys} className="flex items-center justify-between gap-3 py-2 text-[12px]">
            <span className="text-ink-soft">{desc}</span>
            <kbd className="shrink-0 rounded-lg border border-line bg-surface-2 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink">
              {keys}
            </kbd>
          </div>
        ))}
      </div>
    </Modal>
  )
}

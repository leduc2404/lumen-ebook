import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  BookOpen,
  Check,
  Focus,
  Keyboard,
  LayoutGrid,
  List,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  RotateCw,
  Sun,
  Type,
  Volume2,
} from 'lucide-react'
import { Button, IconButton } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import {
  READER_THEMES,
  READER_VIEWS,
  type FitMode,
  type ReaderTheme,
  type ReadingFont,
  type ViewMode,
} from '@/lib/preferencesContext'
import { cn } from '@/lib/utils'

export type SettingsTab = 'layout' | 'light' | 'voice'

const VIEW_ICONS: Record<ViewMode, typeof List> = {
  scroll: List,
  single: BookOpen,
  spread: LayoutGrid,
  reflow: Type,
}

interface ReaderSettingsProps {
  open: boolean
  initialTab: SettingsTab
  onClose: () => void
  theme: ReaderTheme
  onTheme: (theme: ReaderTheme) => void
  viewMode: ViewMode
  onViewMode: (mode: ViewMode) => void
  fitMode: FitMode
  onFitMode: (mode: FitMode) => void
  zoom: number
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomReset: () => void
  rotation: number
  onRotate: () => void
  onRotateReset: () => void
  brightness: number
  onBrightness: (value: number) => void
  warmth: number
  onWarmth: (value: number) => void
  autoWarm: boolean
  onAutoWarm: (value: boolean) => void
  trimMargins: boolean
  onTrimMargins: (value: boolean) => void
  hasTrim: boolean
  focusMode: boolean
  onFocusMode: () => void
  reflowSize: number
  onReflowSize: (value: number) => void
  reflowLeading: number
  onReflowLeading: (value: number) => void
  reflowWidth: number
  onReflowWidth: (value: number) => void
  reflowFont: ReadingFont
  onReflowFont: (value: ReadingFont) => void
  autoTurn: boolean
  onAutoTurn: (value: boolean) => void
  rate: number
  onRate: (value: number) => void
  onShowShortcuts: () => void
}

const TABS: { id: SettingsTab; label: string; icon: typeof List }[] = [
  { id: 'layout', label: 'Bố cục', icon: Type },
  { id: 'light', label: 'Ánh sáng', icon: Sun },
  { id: 'voice', label: 'Đọc to', icon: Volume2 },
]

export function ReaderSettingsDialog(props: ReaderSettingsProps) {
  const { open, initialTab, onClose } = props
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tuỳ chỉnh trình đọc"
      description="Áp dụng ngay cho cuốn sách đang mở."
      size="lg"
      footer={
        <Button size="sm" onClick={onClose}>
          Xong
        </Button>
      }
    >
      <ReaderSettingsBody key={`${open ? 'open' : 'closed'}-${initialTab}`} {...props} />
    </Modal>
  )
}

function ReaderSettingsBody(props: ReaderSettingsProps) {
  const [tab, setTab] = useState<SettingsTab>(props.initialTab)
  return (
    <>
      <div className="mb-5 flex items-center gap-1 rounded-full border border-line bg-surface-2/70 p-1">
        {TABS.map((item) => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-pressed={active}
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[11.5px] font-medium transition-all',
                active ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink-soft',
              )}
            >
              <Icon size={13} />
              {item.label}
            </button>
          )
        })}
      </div>

      {tab === 'layout' && <LayoutTab {...props} />}
      {tab === 'light' && <LightTab {...props} />}
      {tab === 'voice' && <VoiceTab {...props} />}
    </>
  )
}

function LayoutTab({
  viewMode,
  onViewMode,
  fitMode,
  onFitMode,
  zoom,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  rotation,
  onRotate,
  onRotateReset,
  trimMargins,
  onTrimMargins,
  hasTrim,
  focusMode,
  onFocusMode,
  reflowSize,
  onReflowSize,
  reflowLeading,
  onReflowLeading,
  reflowWidth,
  onReflowWidth,
  reflowFont,
  onReflowFont,
}: ReaderSettingsProps) {
  const reflow = viewMode === 'reflow'
  return (
    <div className="space-y-5">
      <Section label="Cách hiển thị" hint="Chọn theo thiết bị và loại tài liệu.">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {READER_VIEWS.map((option) => {
            const Icon = VIEW_ICONS[option.id]
            const active = viewMode === option.id
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onViewMode(option.id)}
                aria-pressed={active}
                className={cn(
                  'flex flex-col items-start gap-1.5 rounded-2xl border p-3 text-left transition-all',
                  active
                    ? 'border-accent/45 bg-accent-soft shadow-[0_10px_26px_-18px_var(--accent)]'
                    : 'border-line hover:border-ink/20 hover:bg-surface-2/60',
                )}
              >
                <span
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-lg',
                    active ? 'bg-accent text-white' : 'bg-surface-2 text-muted',
                  )}
                >
                  <Icon size={14} />
                </span>
                <span className="text-[11.5px] font-semibold text-ink">{option.label}</span>
                <span className="text-[9px] leading-snug text-muted">{option.hint}</span>
              </button>
            )
          })}
        </div>
      </Section>

      {!reflow && (
        <>
          <Divider />
          <Section label="Khớp khung" hint="Trang vừa chiều rộng, hoặc vừa trọn một trang.">
            <Segmented
              value={fitMode}
              options={[
                { id: 'width' as FitMode, label: 'Vừa chiều rộng' },
                { id: 'page' as FitMode, label: 'Vừa một trang' },
              ]}
              onChange={onFitMode}
            />
          </Section>

          <Divider />
          <Row
            title="Cỡ trang"
            hint="Phóng to để đọc chữ nhỏ (hỗ trợ Ctrl + cuộn hoặc chụm 2 ngón)."
            control={
              <div className="flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface-2 p-0.5">
                <IconButton label="Thu nhỏ" size="sm" onClick={onZoomOut} disabled={zoom <= 0.7}>
                  <Minus size={13} />
                </IconButton>
                <button
                  type="button"
                  onClick={onZoomReset}
                  title="Về cỡ vừa khít"
                  className="min-w-[46px] px-1 text-center text-[10px] font-semibold tabular-nums text-ink"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <IconButton label="Phóng to" size="sm" onClick={onZoomIn} disabled={zoom >= 2.5}>
                  <Plus size={13} />
                </IconButton>
              </div>
            }
          />
          {zoom !== 1 && (
            <button
              type="button"
              onClick={onZoomReset}
              className="-mt-2 inline-flex items-center gap-1.5 text-[9.5px] font-medium text-accent-text"
            >
              <RotateCcw size={10} /> Về cỡ vừa khít
            </button>
          )}

          <Divider />
          <Row
            title="Xoay trang"
            hint="Hữu ích với bảng biểu ngang hoặc bản quét bị ngược chiều."
            control={
              <div className="flex shrink-0 items-center gap-1.5">
                {rotation !== 0 && (
                  <button
                    type="button"
                    onClick={onRotateReset}
                    className="rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[10px] font-medium text-muted hover:text-ink"
                  >
                    {rotation}° · Đặt lại
                  </button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RotateCw size={13} />}
                  onClick={onRotate}
                  className="h-8 px-3 text-[11px]"
                >
                  Xoay 90°
                </Button>
              </div>
            }
          />

          <Divider />
          <Row
            title="Tự cắt lề"
            hint={
              hasTrim
                ? 'Bỏ khoảng trắng thừa quanh trang để chữ và hình hiển thị lớn hơn.'
                : 'Chưa tìm thấy lề thừa đáng kể trong tài liệu này.'
            }
            control={
              <Switch
                checked={trimMargins}
                onChange={onTrimMargins}
                disabled={!hasTrim}
                label="Tự cắt lề"
              />
            }
          />
        </>
      )}

      {reflow && (
        <>
          <Divider />
          <Section label="Kiểu chữ" hint="Áp dụng cho chế độ văn bản.">
            <Segmented
              value={reflowFont}
              options={[
                { id: 'serif' as ReadingFont, label: 'Kinh điển' },
                { id: 'sans' as ReadingFont, label: 'Hiện đại' },
              ]}
              onChange={onReflowFont}
            />
          </Section>

          <Slider
            label="Cỡ chữ"
            value={reflowSize}
            min={15}
            max={28}
            step={1}
            display={`${reflowSize}px`}
            onChange={onReflowSize}
          />
          <Slider
            label="Giãn dòng"
            value={reflowLeading}
            min={1.35}
            max={2.2}
            step={0.05}
            display={reflowLeading.toFixed(2)}
            onChange={onReflowLeading}
          />
          <Slider
            label="Độ rộng cột chữ"
            value={reflowWidth}
            min={480}
            max={900}
            step={20}
            display={`${reflowWidth}px`}
            onChange={onReflowWidth}
          />
        </>
      )}

      <Divider />
      <Row
        title="Chế độ đọc tối giản"
        hint="Ẩn thanh công cụ, chỉ còn trang sách và tiến độ."
        control={
          <Switch checked={focusMode} onChange={onFocusMode} label="Chế độ đọc tối giản" />
        }
      />
      <div className="flex items-center gap-2 rounded-2xl border border-line/80 bg-surface-2/50 p-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
          <Focus size={15} />
        </span>
        <p className="text-[10px] leading-relaxed text-muted">
          Nhấn <Kbd>Z</Kbd> để bật/tắt nhanh, <Kbd>V</Kbd> đổi chế độ xem, <Kbd>R</Kbd> xoay trang,{' '}
          <Kbd>Esc</Kbd> hiện lại thanh công cụ.
        </p>
      </div>
    </div>
  )
}

function LightTab({
  theme,
  onTheme,
  brightness,
  onBrightness,
  warmth,
  onWarmth,
  autoWarm,
  onAutoWarm,
}: ReaderSettingsProps) {
  return (
    <div className="space-y-5">
      <Section label="Nền trang" hint="Chọn tông dịu nhất với mắt bạn.">
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {READER_THEMES.map((option) => {
            const active = theme === option.id
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => onTheme(option.id)}
                aria-pressed={active}
                title={option.hint}
                className={cn(
                  'group relative overflow-hidden rounded-xl border p-1 text-left transition-all',
                  active
                    ? 'border-accent/50 shadow-[0_8px_20px_-14px_var(--accent)]'
                    : 'border-line hover:border-ink/20',
                )}
              >
                <span
                  className="flex aspect-[4/5] flex-col justify-between rounded-lg p-2"
                  style={{ background: option.page }}
                >
                  <span className="space-y-1">
                    <span
                      className="block h-[3px] w-3/4 rounded-full opacity-50"
                      style={{ background: option.ink }}
                    />
                    <span
                      className="block h-[3px] w-full rounded-full opacity-25"
                      style={{ background: option.ink }}
                    />
                    <span
                      className="block h-[3px] w-2/3 rounded-full opacity-25"
                      style={{ background: option.ink }}
                    />
                  </span>
                  <span
                    className="text-[7px] font-semibold uppercase tracking-[0.12em] opacity-60"
                    style={{ color: option.ink }}
                  >
                    Aa
                  </span>
                </span>
                <span className="mt-1 block px-0.5 pb-0.5 text-center text-[9px] font-medium text-ink-soft">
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
      </Section>

      <Divider />
      <Slider
        label="Độ sáng trang"
        value={brightness}
        min={0.45}
        max={1}
        step={0.01}
        display={`${Math.round(brightness * 100)}%`}
        icon={<Sun size={13} />}
        onChange={onBrightness}
      />
      <Slider
        label="Ánh sáng ấm"
        value={warmth}
        min={0}
        max={1}
        step={0.02}
        display={warmth === 0 ? 'Tắt' : `${Math.round(warmth * 100)}%`}
        icon={<Moon size={13} />}
        onChange={onWarmth}
      />
      <Row
        title="Tự làm ấm sau hoàng hôn"
        hint="Giảm ánh sáng xanh vào buổi tối để dễ ngủ hơn."
        control={
          <Switch checked={autoWarm} onChange={onAutoWarm} label="Tự làm ấm sau hoàng hôn" />
        }
      />
    </div>
  )
}

function VoiceTab({ autoTurn, onAutoTurn, rate, onRate, onShowShortcuts }: ReaderSettingsProps) {
  return (
    <div className="space-y-5">
      <Row
        title="Tự chuyển trang"
        hint="Đọc liền mạch sang trang kế tiếp."
        control={<Switch checked={autoTurn} onChange={onAutoTurn} label="Tự chuyển trang" />}
      />
      <Divider />
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
          <Volume2 size={13} className="text-accent-text" />
          Tốc độ đọc to
        </p>
        <span className="rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[10px] font-semibold tabular-nums text-accent-text">
          {rate.toFixed(1)}×
        </span>
      </div>
      <input
        type="range"
        min={0.5}
        max={2}
        step={0.1}
        value={rate}
        onChange={(event) => onRate(Number(event.target.value))}
        className="range"
        style={{ '--range-progress': `${((rate - 0.5) / 1.5) * 100}%` } as CSSProperties}
        aria-label="Tốc độ đọc to"
      />
      <p className="text-[10px] leading-relaxed text-muted">
        Giọng đọc lấy từ hệ điều hành. Trên iOS và Android, hãy cài thêm giọng tiếng Việt trong phần
        cài đặt hệ thống để có chất lượng tốt nhất.
      </p>

      <Divider />
      <button
        type="button"
        onClick={onShowShortcuts}
        className="flex w-full items-center gap-2.5 rounded-2xl border border-line/80 bg-surface-2/50 p-3 text-left transition-colors hover:bg-surface-2"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
          <Keyboard size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[11.5px] font-semibold text-ink">Phím tắt trình đọc</span>
          <span className="mt-0.5 block text-[9.5px] text-muted">
            Chuyển trang, xoay trang, đổi chế độ xem, tìm kiếm và hơn thế nữa
          </span>
        </span>
        <span className="text-[10px] text-muted">Xem</span>
      </button>
    </div>
  )
}

function Section({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{label}</p>
      {hint && <p className="mt-1 text-[10px] leading-relaxed text-muted/80">{hint}</p>}
      <div className="mt-2.5">{children}</div>
    </div>
  )
}

function Row({
  title,
  hint,
  control,
}: {
  title: string
  hint: string
  control: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[12px] font-semibold text-ink">{title}</p>
        <p className="mt-0.5 text-[10px] leading-relaxed text-muted">{hint}</p>
      </div>
      {control}
    </div>
  )
}

function Divider() {
  return <div className="h-px bg-line/70" />
}

function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40',
        checked ? 'bg-accent' : 'bg-ink/15',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200',
          checked ? 'translate-x-[22px]' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { id: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="flex w-full items-center gap-1 rounded-full border border-line bg-surface-2 p-1">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => onChange(option.id)}
          aria-pressed={value === option.id}
          className={cn(
            'flex-1 rounded-full px-3 py-1.5 text-[11px] font-medium transition-all',
            value === option.id ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink-soft',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  icon,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  icon?: ReactNode
  onChange: (value: number) => void
}) {
  const progress = ((value - min) / Math.max(0.0001, max - min)) * 100
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
          {icon && <span className="text-accent-text">{icon}</span>}
          {label}
        </p>
        <span className="rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[10px] font-semibold tabular-nums text-accent-text">
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="range mt-1.5"
        style={{ '--range-progress': `${progress}%` } as CSSProperties}
        aria-label={label}
      />
    </div>
  )
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="mx-0.5 inline-flex min-w-[20px] items-center justify-center rounded-md border border-line bg-surface px-1 py-0.5 font-sans text-[9px] font-medium text-ink-soft">
      {children}
    </kbd>
  )
}

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['←', '→'], label: 'Trang trước / trang sau' },
  { keys: ['Space'], label: 'Trang tiếp theo' },
  { keys: ['Shift', 'Space'], label: 'Trang trước' },
  { keys: ['Alt', '←'], label: 'Quay lại vị trí trước' },
  { keys: ['V'], label: 'Đổi chế độ xem' },
  { keys: ['R'], label: 'Xoay trang 90°' },
  { keys: ['Z'], label: 'Bật / tắt đọc tối giản' },
  { keys: ['Home'], label: 'Về trang đầu' },
  { keys: ['End'], label: 'Đến trang cuối' },
  { keys: ['F'], label: 'Bật / tắt toàn màn hình' },
  { keys: ['B'], label: 'Thêm / bỏ dấu trang' },
  { keys: ['T'], label: 'Bắt đầu / dừng đọc to' },
  { keys: ['A'], label: 'Mở / đóng Trợ lý AI' },
  { keys: ['/'], label: 'Tìm kiếm trong sách' },
  { keys: ['+', '−'], label: 'Phóng to / thu nhỏ' },
  { keys: ['0'], label: 'Về cỡ vừa khít' },
  { keys: ['Esc'], label: 'Đóng bảng điều hướng' },
]

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Phím tắt"
      description="Dùng bàn phím để đọc nhanh hơn — hoạt động cả trên tablet có bàn phím."
      size="md"
      footer={
        <Button size="sm" onClick={onClose}>
          Đã hiểu
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.label} className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] text-ink-soft">{shortcut.label}</span>
            <span className="flex shrink-0 items-center gap-1">
              {shortcut.keys.map((key) => (
                <kbd
                  key={key}
                  className="min-w-[24px] rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-ink-soft"
                >
                  {key}
                </kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  )
}

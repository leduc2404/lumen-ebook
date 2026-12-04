import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Info,
  Loader2,
  X,
} from 'lucide-react'
import { IconButton } from '@/components/ui/Button'
import { useImporter } from '@/lib/importerContext'
import { cn, formatNumber } from '@/lib/utils'

const statusLabel = {
  queued: 'Đang chờ',
  processing: 'Đang xử lý',
  done: 'Đã thêm',
  duplicate: 'Đã có sẵn',
  error: 'Lỗi',
} as const

export function UploadTray() {
  const { items, busy, dismiss } = useImporter()
  if (items.length === 0) return null

  const total = items.length
  const processed = items.filter((item) => !['queued', 'processing'].includes(item.status)).length
  const added = items.filter((item) => item.status === 'done').length
  const errors = items.filter((item) => item.status === 'error').length
  const progress = total === 0 ? 0 : (processed / total) * 100

  return (
    <div className="upload-tray animate-pop" aria-live="polite">
      <div className="glass-strong overflow-hidden rounded-[22px] shadow-[0_26px_70px_-24px_rgba(0,0,0,0.55)]">
        <div className="flex items-start gap-3 px-4 pb-2.5 pt-3.5">
          <div
            className={cn(
              'mt-0.5 flex h-8 w-8 items-center justify-center rounded-full',
              busy ? 'bg-accent-soft text-accent-text' : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
            )}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={16} />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-ink">
              {busy
                ? `Đang thêm ${formatNumber(processed + 1)}/${formatNumber(total)} tệp`
                : errors > 0
                  ? 'Hoàn tất với lỗi'
                  : added > 0
                    ? `Đã thêm ${formatNumber(added)} sách`
                    : 'Hoàn tất'}
            </p>
            <p className="mt-0.5 text-[11px] text-muted">
              {busy ? 'Lumen đang đọc bìa và thông tin tài liệu' : 'Thư viện của bạn đã được cập nhật'}
            </p>
          </div>
          <IconButton label="Thu gọn" size="sm" onClick={dismiss} className="-mr-1 -mt-1">
            <X size={14} />
          </IconButton>
        </div>

        <div className="mx-4 h-1 overflow-hidden rounded-full bg-ink/[0.08]">
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-500 ease-out"
            style={{ width: `${progress}%` }}
          />
        </div>

        <div className="mt-2 max-h-40 overflow-y-auto px-2.5 pb-2.5">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {item.status === 'queued' && <Clock3 size={13} className="text-muted" />}
                {item.status === 'processing' && <Loader2 size={13} className="animate-spin text-accent-text" />}
                {item.status === 'done' && <CheckCircle2 size={13} className="text-emerald-500" />}
                {item.status === 'duplicate' && <Info size={13} className="text-amber-500" />}
                {item.status === 'error' && <AlertCircle size={13} className="text-red-500" />}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-soft" title={item.title ?? item.name}>
                {item.title ?? item.name}
              </span>
              <span
                className={cn(
                  'shrink-0 text-[9.5px] font-medium uppercase tracking-wider',
                  item.status === 'error'
                    ? 'text-red-500'
                    : item.status === 'done'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-muted',
                )}
              >
                {statusLabel[item.status]}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

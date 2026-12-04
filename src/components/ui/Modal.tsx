import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button, IconButton } from '@/components/ui/Button'
import { cn } from '@/lib/utils'

interface ModalProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  className?: string
  hideClose?: boolean
}

const sizes = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-2xl',
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  className,
  hideClose = false,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  const titleId = useId()

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    document.addEventListener('keydown', handleKey)
    const frame = window.requestAnimationFrame(() => {
      const panel = panelRef.current
      if (panel && !panel.contains(document.activeElement)) {
        panel.focus()
      }
    })
    return () => {
      document.removeEventListener('keydown', handleKey)
      window.cancelAnimationFrame(frame)
      previous?.focus?.()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 p-0 backdrop-blur-[8px] animate-fade sm:items-center sm:p-6"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      role="presentation"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        className={cn(
          'flex max-h-[92dvh] w-full flex-col overflow-hidden border border-line bg-elevated shadow-[0_1px_0_rgba(255,255,255,0.6)_inset,0_32px_90px_-24px_rgba(12,14,24,0.45)] outline-none animate-sheet sm:animate-pop sm:rounded-[26px] dark:shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_40px_110px_-24px_rgba(0,0,0,0.85)]',
          'rounded-t-[26px] sm:rounded-b-[26px]',
          sizes[size],
          className,
        )}
      >
        {(title || !hideClose) && (
          <div className="flex items-start justify-between gap-4 border-b border-line/80 px-5 py-4 sm:px-6 sm:py-5">
            <div className="min-w-0 pt-0.5">
              {title && (
                <h2
                  id={titleId}
                  className="font-display text-[19px] font-semibold tracking-[-0.02em] text-ink"
                >
                  {title}
                </h2>
              )}
              {description && <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{description}</p>}
            </div>
            {!hideClose && (
              <IconButton label="Đóng" size="sm" onClick={onClose} className="-mr-1 -mt-0.5">
                <X size={17} />
              </IconButton>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
        {footer && (
          <div className="safe-bottom flex flex-wrap items-center justify-end gap-2 border-t border-line/80 bg-surface-2/45 px-5 py-3.5 sm:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

interface ConfirmDialogProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void | Promise<void>
  title: string
  description?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  loading?: boolean
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Huỷ',
  danger = false,
  loading = false,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'primary' : 'primary'}
            size="sm"
            loading={loading}
            onClick={() => void onConfirm()}
            className={danger ? 'bg-red-600 shadow-[0_14px_34px_-16px_rgba(220,38,38,0.6)] hover:bg-red-700' : undefined}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description && <div className="text-sm leading-relaxed text-ink-soft">{description}</div>}
    </Modal>
  )
}

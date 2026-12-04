import { useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useClickOutside } from '@/lib/hooks'
import { cn } from '@/lib/utils'

export interface DropdownOption {
  label: string
  icon?: ReactNode
  onSelect?: () => void
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
  hint?: string
}

interface DropdownProps {
  trigger?: ReactNode
  options: DropdownOption[]
  label: string
  align?: 'start' | 'end'
  side?: 'bottom' | 'top'
  className?: string
  menuClassName?: string
  showChevron?: boolean
  triggerClassName?: string
}

export function Dropdown({
  trigger,
  options,
  label,
  align = 'end',
  side = 'bottom',
  className,
  menuClassName,
  showChevron = false,
  triggerClassName,
}: DropdownProps) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  useClickOutside(containerRef, () => setOpen(false), open)

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'inline-flex items-center gap-2 text-sm text-ink-soft transition-colors hover:text-ink',
          triggerClassName,
        )}
      >
        {trigger}
        {showChevron && (
          <ChevronDown
            size={14}
            className={cn('text-muted transition-transform duration-200', open && 'rotate-180')}
          />
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label={label}
          className={cn(
            'absolute z-[80] max-h-[min(70dvh,30rem)] min-w-[200px] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-elevated p-1.5 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.45)] animate-pop',
            side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2',
            align === 'end' ? 'right-0' : 'left-0',
            menuClassName,
          )}
        >
          {options.map((option, index) => (
            <div key={`${option.label}-${index}`}>
              {option.separatorBefore && <div className="my-1.5 h-px bg-line" />}
              <button
                type="button"
                role="menuitem"
                disabled={option.disabled}
                onClick={() => {
                  option.onSelect?.()
                  setOpen(false)
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors disabled:opacity-40',
                  option.danger
                    ? 'text-red-600 hover:bg-red-500/10 dark:text-red-400'
                    : 'text-ink-soft hover:bg-ink/[0.05] hover:text-ink',
                )}
              >
                {option.icon && (
                  <span className="flex h-4 w-4 items-center justify-center text-muted">{option.icon}</span>
                )}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.hint && <span className="text-[11px] text-muted">{option.hint}</span>}
                {option.checked && <Check size={14} className="text-accent-text" />}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

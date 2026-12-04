import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'soft' | 'outline' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg'

const variants: Record<ButtonVariant, string> = {
  primary:
    'accent-gradient text-white shadow-[0_1px_0_rgba(255,255,255,0.2)_inset,0_12px_28px_-12px_var(--accent)] hover:brightness-[1.06] hover:shadow-[0_1px_0_rgba(255,255,255,0.22)_inset,0_16px_34px_-12px_var(--accent)] active:scale-[0.98]',
  secondary:
    'border border-line bg-surface text-ink shadow-[0_1px_2px_rgba(18,19,24,0.04)] hover:bg-surface-2 hover:border-ink/15 active:scale-[0.985]',
  ghost: 'text-ink-soft hover:bg-ink/[0.055] hover:text-ink',
  soft: 'bg-accent-soft text-accent-text hover:bg-accent/15',
  outline: 'border border-line bg-transparent text-ink hover:bg-ink/[0.04]',
  danger: 'bg-red-500/10 text-red-600 hover:bg-red-500/15 dark:text-red-400',
}

const sizes: Record<ButtonSize, string> = {
  sm: 'h-9 gap-1.5 px-3.5 text-[13px]',
  md: 'h-11 gap-2 px-5 text-sm',
  lg: 'h-12 gap-2 px-6 text-[15px]',
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
  loading?: boolean
}

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  className,
  children,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-medium transition-all duration-200',
        variants[variant],
        sizes[size],
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <Loader2 className="animate-spin" size={16} /> : icon}
      {children}
    </button>
  )
}

type IconButtonVariant = 'ghost' | 'soft' | 'solid' | 'glass' | 'outline'
type IconButtonSize = 'sm' | 'md' | 'lg'

const iconVariants: Record<IconButtonVariant, string> = {
  ghost: 'text-ink-soft hover:bg-ink/[0.06] hover:text-ink',
  soft: 'bg-accent-soft text-accent-text hover:bg-accent/15',
  solid: 'bg-accent text-white shadow-[0_10px_26px_-14px_var(--accent)] hover:bg-accent-hover',
  glass: 'glass text-ink hover:bg-elevated/90',
  outline: 'border border-line bg-surface/70 text-ink-soft hover:bg-surface-2 hover:text-ink',
}

const iconSizes: Record<IconButtonSize, string> = {
  sm: 'h-8 w-8',
  md: 'h-10 w-10',
  lg: 'h-12 w-12',
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  variant?: IconButtonVariant
  size?: IconButtonSize
  active?: boolean
}

export function IconButton({
  label,
  variant = 'ghost',
  size = 'md',
  active = false,
  className,
  children,
  ...props
}: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full transition-all duration-200 active:scale-95 disabled:pointer-events-none disabled:opacity-40',
        iconVariants[variant],
        iconSizes[size],
        active && 'bg-accent-soft text-accent-text',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('animate-spin text-accent', className)} />
}

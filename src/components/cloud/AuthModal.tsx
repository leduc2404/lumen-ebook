import { useState } from 'react'
import {
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  User as UserIcon,
  UserCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useAuth } from '@/lib/authContext'
import { firebaseErrorMessage } from '@/lib/firebase'
import { cn } from '@/lib/utils'

type AuthMode = 'signin' | 'signup' | 'reset'

export function AuthModal() {
  const { authOpen, closeAuth } = useAuth()
  return (
    <Modal
      open={authOpen}
      onClose={closeAuth}
      title="Tài khoản & Đồng bộ đám mây"
      description="Lưu thư viện PDF theo từng tài khoản, đồng bộ tiến độ giữa các thiết bị và chia sẻ link rút gọn."
      size="sm"
    >
      <AuthModalBody key={authOpen ? 'open' : 'closed'} />
    </Modal>
  )
}

function AuthModalBody() {
  const {
    configured,
    closeAuth,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    signInWithGoogle,
    signInWithGithub,
    signInAsCloudGuest,
  } = useAuth()

  const [mode, setMode] = useState<AuthMode>('signin')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  if (!configured) {
    return (
      <div className="space-y-4 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
          <Cloud size={22} />
        </span>
        <div>
          <h3 className="font-display text-[17px] font-semibold text-ink">
            Đồng bộ đám mây đang chờ cấu hình
          </h3>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
            Hệ thống Firebase sẽ được cấu hình trực tiếp qua biến môi trường{' '}
            <code className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px]">VITE_FIREBASE_*</code>{' '}
            của dự án. Hiện tại bạn vẫn có thể đọc, ghi chú và dùng Trợ lý AI hoàn toàn bình thường.
          </p>
        </div>
        <div className="flex items-center justify-center pt-1">
          <Button variant="secondary" size="sm" onClick={closeAuth}>
            Đã hiểu
          </Button>
        </div>
      </div>
    )
  }

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setError('')
    setBusy(key)
    try {
      await fn()
    } catch (err) {
      setError(firebaseErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!email.trim()) {
      setError('Vui lòng nhập email.')
      return
    }
    if (mode === 'reset') {
      void runAction('email', async () => {
        await sendPasswordReset(email)
        setMode('signin')
      })
      return
    }
    if (password.length < 6) {
      setError('Mật khẩu cần tối thiểu 6 ký tự.')
      return
    }
    if (mode === 'signup') {
      void runAction('email', () => signUpWithEmail(email, password, displayName))
    } else {
      void runAction('email', () => signInWithEmail(email, password))
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1 rounded-full border border-line bg-surface-2/80 p-1">
        {(
          [
            { id: 'signin', label: 'Đăng nhập' },
            { id: 'signup', label: 'Đăng ký' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setMode(tab.id)
              setError('')
            }}
            className={cn(
              'flex-1 rounded-full py-1.5 text-[11.5px] font-medium transition-all',
              mode === tab.id ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {mode !== 'reset' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={busy === 'google'}
              disabled={busy !== null}
              onClick={() => void runAction('google', signInWithGoogle)}
              className="h-10 justify-center text-[11.5px]"
            >
              <GoogleGlyph />
              Google
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={busy === 'github'}
              disabled={busy !== null}
              onClick={() => void runAction('github', signInWithGithub)}
              className="h-10 justify-center text-[11.5px]"
            >
              <GitHubGlyph />
              GitHub
            </Button>
          </div>

          <div className="flex items-center gap-3 text-[10px] uppercase tracking-[0.14em] text-muted/70">
            <span className="h-px flex-1 bg-line" />
            hoặc email
            <span className="h-px flex-1 bg-line" />
          </div>
        </>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        {mode === 'signup' && (
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              Tên hiển thị
            </span>
            <div className="relative flex items-center">
              <UserIcon size={14} className="pointer-events-none absolute left-3 text-muted" />
              <input
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="VD: Minh Anh"
                className="h-10 w-full rounded-xl border border-line bg-surface-2 pl-9 pr-3 text-[12.5px] text-ink outline-none focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
              />
            </div>
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
            Email
          </span>
          <div className="relative flex items-center">
            <Mail size={14} className="pointer-events-none absolute left-3 text-muted" />
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              placeholder="ban@example.com"
              className="h-10 w-full rounded-xl border border-line bg-surface-2 pl-9 pr-3 text-[12.5px] text-ink outline-none focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
            />
          </div>
        </label>

        {mode !== 'reset' && (
          <label className="block">
            <span className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-muted">
              <span>Mật khẩu</span>
              {mode === 'signin' && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset')
                    setError('')
                  }}
                  className="font-medium normal-case tracking-normal text-accent-text hover:underline"
                >
                  Quên mật khẩu?
                </button>
              )}
            </span>
            <div className="relative flex items-center">
              <KeyRound size={14} className="pointer-events-none absolute left-3 text-muted" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                placeholder="Tối thiểu 6 ký tự"
                className="h-10 w-full rounded-xl border border-line bg-surface-2 pl-9 pr-9 text-[12.5px] text-ink outline-none focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-2 flex h-7 w-7 items-center justify-center rounded-full text-muted hover:text-ink"
              >
                {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>
        )}

        {error && (
          <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-[11px] font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        <Button
          type="submit"
          loading={busy === 'email'}
          disabled={busy !== null}
          className="h-10 w-full justify-center text-[12.5px]"
        >
          {mode === 'signin'
            ? 'Đăng nhập'
            : mode === 'signup'
              ? 'Tạo tài khoản'
              : 'Gửi liên kết đặt lại mật khẩu'}
        </Button>

        {mode === 'reset' && (
          <button
            type="button"
            onClick={() => {
              setMode('signin')
              setError('')
            }}
            className="w-full text-center text-[11px] font-medium text-muted hover:text-ink"
          >
            Quay lại đăng nhập
          </button>
        )}
      </form>

      {mode !== 'reset' && (
        <div className="border-t border-line/70 pt-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction('anon', signInAsCloudGuest)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-line py-2 text-[11px] font-medium text-muted transition-colors hover:border-ink/25 hover:text-ink disabled:opacity-50"
          >
            <UserCheck size={13} />
            {busy === 'anon' ? 'Đang khởi tạo…' : 'Đăng nhập nhanh (tài khoản khách đám mây)'}
          </button>
        </div>
      )}
    </div>
  )
}

function GoogleGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29A7.24 7.24 0 0 1 4.89 12c0-.79.14-1.56.38-2.29V6.62H1.29A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.98-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z"
      />
    </svg>
  )
}

function GitHubGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0 fill-current" aria-hidden="true">
      <path d="M12 .5A11.5 11.5 0 0 0 .5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.03 11.03 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.4-5.25 5.68.41.36.78 1.06.78 2.13 0 1.54-.01 2.78-.01 3.16 0 .31.21.68.8.56A11.5 11.5 0 0 0 23.5 12 11.5 11.5 0 0 0 12 .5z" />
    </svg>
  )
}

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Home, RefreshCw } from 'lucide-react'
import { LogoMark } from '@/components/ui/Logo'
import { Button } from '@/components/ui/Button'

interface ErrorBoundaryState {
  error: Error | null
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Lumen crashed:', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="relative flex min-h-dvh items-center justify-center bg-shell px-5 py-10">
          <div className="app-aurora" aria-hidden="true" />
          <div className="editorial-card w-full max-w-md rounded-[26px] p-7 text-center">
            <LogoMark className="mx-auto h-13 w-13" />
            <h1 className="mt-4 font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
              Đã xảy ra sự cố bất ngờ
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              Toàn bộ sách, tiến trình đọc và danh sách model AI của bạn vẫn được giữ an toàn.
            </p>
            {this.state.error.message && (
              <details className="mt-4 rounded-xl border border-line bg-surface-2/60 px-3 py-2 text-left text-[11px] text-muted">
                <summary className="cursor-pointer font-medium text-ink-soft">
                  Chi tiết kỹ thuật
                </summary>
                <p className="mt-1.5 break-words font-mono text-[10.5px]">
                  {this.state.error.message}
                </p>
              </details>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <Button
                size="sm"
                icon={<RefreshCw size={14} />}
                onClick={() => window.location.reload()}
              >
                Tải lại ứng dụng
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Home size={14} />}
                onClick={() => {
                  window.location.hash = '#/'
                  window.location.reload()
                }}
              >
                Về thư viện
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

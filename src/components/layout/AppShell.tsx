import type { ComponentType } from 'react'
import { Link, Outlet, useLocation, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cloud,
  CloudOff,
  Download,
  Heart,
  Library,
  LogIn,
  LogOut,
  Moon,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react'
import { UploadTray } from '@/components/layout/UploadTray'
import { Logo, LogoMark } from '@/components/ui/Logo'
import { useAuth } from '@/lib/authContext'
import { bookOwner, db } from '@/lib/db'
import { useOnlineStatus, useStorageEstimate } from '@/lib/hooks'
import { usePreferences } from '@/lib/preferencesContext'
import { cn, formatBytes, initials } from '@/lib/utils'

type IconType = ComponentType<{ size?: number | string; className?: string; strokeWidth?: number }>

interface NavItem {
  label: string
  to: string
  icon: IconType
  count?: number
  active: boolean
}

const EMPTY_COUNTS = { total: 0, reading: 0, favorite: 0, finished: 0 }

export function AppShell() {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { prefs, isDark, update, canInstall, installed, promptInstall } = usePreferences()
  const { user, ownerId, syncing, openAuth, signOutAccount, syncNow } = useAuth()
  const online = useOnlineStatus()
  const { estimate } = useStorageEstimate()

  const counts = useLiveQuery(async () => {
    const all = (await db.books.toArray()).filter((book) => bookOwner(book) === ownerId)
    return {
      total: all.length,
      reading: all.filter((book) => book.status === 'reading').length,
      favorite: all.filter((book) => book.favorite === 1).length,
      finished: all.filter((book) => book.status === 'finished').length,
    }
  }, [ownerId]) ?? EMPTY_COUNTS

  const accountLabel = user
    ? user.displayName || user.email || (user.isAnonymous ? 'Khách đám mây' : 'Tài khoản')
    : 'Chế độ cục bộ'

  const shelf = searchParams.get('shelf') ?? 'all'
  const isLibrary = location.pathname === '/'
  const isStats = location.pathname === '/stats'
  const isSettings = location.pathname === '/settings'

  const shelfItems: NavItem[] = [
    {
      label: 'Thư viện',
      to: '/',
      icon: Library,
      count: counts.total,
      active: isLibrary && (shelf === 'all' || !['reading', 'favorite', 'finished'].includes(shelf)),
    },
    {
      label: 'Đang đọc',
      to: '/?shelf=reading',
      icon: BookOpen,
      count: counts.reading,
      active: isLibrary && shelf === 'reading',
    },
    {
      label: 'Yêu thích',
      to: '/?shelf=favorite',
      icon: Heart,
      count: counts.favorite,
      active: isLibrary && shelf === 'favorite',
    },
    {
      label: 'Đã xong',
      to: '/?shelf=finished',
      icon: CheckCircle2,
      count: counts.finished,
      active: isLibrary && shelf === 'finished',
    },
  ]

  const utilityItems: NavItem[] = [
    { label: 'Thống kê', to: '/stats', icon: BarChart3, active: isStats },
    { label: 'Cài đặt', to: '/settings', icon: Settings, active: isSettings },
  ]

  const usagePercent =
    estimate && estimate.quota > 0
      ? Math.min(100, (estimate.usage / estimate.quota) * 100)
      : 0

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden md:flex-row">
      <div className="app-aurora" aria-hidden="true" />
      <div className="grain" aria-hidden="true" />

      <aside className="relative z-10 hidden shrink-0 flex-col border-r border-line bg-surface/85 backdrop-blur-2xl md:flex md:w-[82px] xl:w-[264px]">
        <div className="flex h-[78px] shrink-0 items-center justify-center border-b border-line/70 px-4 xl:justify-start xl:px-5">
          <Link to="/" aria-label="Về thư viện" className="flex items-center">
            <LogoMark className="h-9 w-9 xl:hidden" />
            <Logo className="hidden xl:flex" />
          </Link>
        </div>

        <nav className="no-scrollbar flex-1 overflow-y-auto px-2.5 py-4 xl:px-3.5">
          <p className="mb-2 hidden px-3 text-[10px] font-semibold uppercase tracking-[0.2em] text-muted xl:block">
            Giá sách
          </p>
          <div className="space-y-1">
            {shelfItems.map((item) => (
              <SidebarLink key={item.label} item={item} />
            ))}
          </div>

          <div className="mx-3 my-4 h-px bg-line" />

          <p className="mb-2 hidden px-3 text-[10px] font-semibold uppercase tracking-[0.2em] text-muted xl:block">
            Tiện ích
          </p>
          <div className="space-y-1">
            {utilityItems.map((item) => (
              <SidebarLink key={item.label} item={item} />
            ))}
          </div>
        </nav>

        <div className="space-y-2 px-2.5 pb-3 xl:px-3.5">
          {user ? (
            <div className="rounded-2xl border border-line bg-surface-2/65 p-2 shadow-[0_1px_2px_rgba(18,19,24,0.03)] xl:p-2.5">
              <div className="flex items-center justify-center gap-2.5 xl:justify-start">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={accountLabel}
                    className="h-8 w-8 shrink-0 rounded-full border border-line object-cover"
                  />
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full accent-gradient text-[11px] font-semibold text-white">
                    {initials(accountLabel)}
                  </span>
                )}
                <div className="hidden min-w-0 flex-1 xl:block">
                  <p className="truncate text-[11.5px] font-semibold text-ink">{accountLabel}</p>
                  <p className="flex items-center gap-1 truncate text-[9.5px] text-emerald-600 dark:text-emerald-400">
                    <Cloud size={10} />
                    {syncing ? 'Đang đồng bộ…' : 'Đã kết nối đám mây'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void syncNow()}
                  disabled={syncing}
                  title="Đồng bộ đám mây"
                  aria-label="Đồng bộ đám mây"
                  className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink xl:flex"
                >
                  <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => void signOutAccount()}
                title="Đăng xuất"
                className="mt-2 hidden w-full items-center justify-center gap-1.5 rounded-xl border border-line/80 py-1.5 text-[10px] font-medium text-muted transition-colors hover:bg-surface hover:text-ink xl:flex"
              >
                <LogOut size={11} /> Đăng xuất
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={openAuth}
              title="Đăng nhập & đồng bộ đám mây"
              className="group flex w-full items-center justify-center gap-2.5 rounded-2xl border border-line bg-surface p-2.5 text-left shadow-[0_1px_2px_rgba(18,19,24,0.03)] transition-all hover:border-accent/35 hover:bg-accent-soft/40 xl:justify-start"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                <LogIn size={15} />
              </span>
              <span className="hidden min-w-0 xl:block">
                <span className="block text-[11.5px] font-semibold text-ink">Đăng nhập</span>
                <span className="block text-[9.5px] text-muted">Lưu sách & chia sẻ link</span>
              </span>
            </button>
          )}

          {canInstall && !installed && (
            <button
              type="button"
              onClick={() => void promptInstall()}
              className="group hidden w-full items-center gap-3 rounded-2xl border border-line bg-surface-2/80 p-2.5 text-left transition-colors hover:border-accent/30 hover:bg-accent-soft/40 xl:flex"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl accent-gradient text-white shadow-[0_8px_20px_-8px_var(--accent)]">
                <Download size={16} />
              </span>
              <span className="min-w-0">
                <span className="block text-[12px] font-semibold text-ink">Cài Lumen</span>
                <span className="block text-[10px] text-muted">Dùng như ứng dụng</span>
              </span>
            </button>
          )}

          {!online && (
            <div
              className="flex items-center justify-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 py-2 text-[11px] font-medium text-amber-700 dark:text-amber-300 xl:justify-start xl:px-3"
              title="Ngoại tuyến — thư viện vẫn hoạt động"
            >
              <CloudOff size={14} className="shrink-0" />
              <span className="hidden xl:inline">Ngoại tuyến — vẫn đọc được</span>
            </div>
          )}

          <Link
            to="/settings"
            title="Bộ nhớ thiết bị"
            className="hidden rounded-2xl border border-line bg-surface-2/60 p-3 transition-colors hover:bg-surface-2 xl:block"
          >
            <div className="flex items-center justify-between text-[10px] text-muted">
              <span>Bộ nhớ thiết bị</span>
              <span className="font-medium text-ink-soft">
                {estimate ? formatBytes(estimate.usage) : '…'}
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/10">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-500"
                style={{ width: `${Math.max(3, usagePercent)}%` }}
              />
            </div>
            <p className="mt-1.5 text-[9.5px] leading-relaxed text-muted">
              {user ? 'Đồng bộ tài khoản & ngoại tuyến' : 'Lưu cục bộ trên thiết bị này'}
            </p>
          </Link>

          <div className="flex items-center justify-center gap-1 xl:justify-between xl:px-1">
            <button
              type="button"
              onClick={() => update({ theme: isDark ? 'light' : 'dark' })}
              title={isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              aria-label={isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink xl:h-9 xl:w-auto xl:gap-2 xl:px-3"
            >
              {isDark ? <Sun size={17} /> : <Moon size={17} />}
              <span className="hidden text-[11px] font-medium xl:inline">
                {isDark ? 'Giao diện sáng' : 'Giao diện tối'}
              </span>
            </button>

            {canInstall && !installed && (
              <button
                type="button"
                onClick={() => void promptInstall()}
                title="Cài ứng dụng"
                aria-label="Cài ứng dụng"
                className="flex h-10 w-10 items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink xl:hidden"
              >
                <Download size={17} />
              </button>
            )}

            <span className="hidden text-[9px] font-medium uppercase tracking-[0.14em] text-muted/70 xl:inline">
              {prefs.theme === 'system' ? 'Hệ thống' : prefs.theme === 'dark' ? 'Tối' : 'Sáng'}
            </span>
          </div>
        </div>
      </aside>

      <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="safe-top shrink-0 border-b border-line bg-surface/80 backdrop-blur-xl md:hidden">
          <div className="flex h-15 items-center justify-between gap-3 px-4">
            <Link to="/" aria-label="Về thư viện" className="flex items-center gap-2.5">
              <LogoMark className="h-8 w-8" />
              <span className="font-display text-[19px] font-semibold tracking-[-0.025em] text-ink">
                Lumen
              </span>
            </Link>
            <div className="flex items-center gap-0.5">
              {!online && (
                <span
                  className="flex h-9 w-9 items-center justify-center rounded-full text-amber-600 dark:text-amber-400"
                  title="Ngoại tuyến"
                >
                  <CloudOff size={17} />
                </span>
              )}
              {canInstall && !installed && (
                <button
                  type="button"
                  onClick={() => void promptInstall()}
                  aria-label="Cài ứng dụng"
                  className="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/[0.06]"
                >
                  <Download size={17} />
                </button>
              )}
              {user ? (
                <button
                  type="button"
                  onClick={() => void syncNow()}
                  aria-label="Đồng bộ đám mây"
                  title={accountLabel}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-emerald-600 transition-colors hover:bg-ink/[0.06] dark:text-emerald-400"
                >
                  <Cloud size={17} className={syncing ? 'animate-pulse' : ''} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openAuth}
                  aria-label="Đăng nhập"
                  title="Đăng nhập"
                  className="flex h-9 w-9 items-center justify-center rounded-full text-accent-text transition-colors hover:bg-ink/[0.06]"
                >
                  <LogIn size={17} />
                </button>
              )}
              <button
                type="button"
                onClick={() => update({ theme: isDark ? 'light' : 'dark' })}
                aria-label={isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
                className="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/[0.06]"
              >
                {isDark ? <Sun size={17} /> : <Moon size={17} />}
              </button>
              <Link
                to="/settings"
                aria-label="Cài đặt"
                className="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/[0.06]"
              >
                <Settings size={17} />
              </Link>
            </div>
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <Outlet />
        </main>

        <nav className="safe-bottom shrink-0 border-t border-line/60 bg-glass-strong backdrop-blur-2xl md:hidden">
          <div className="grid h-[62px] grid-cols-4">
            <MobileNavLink
              to="/"
              label="Thư viện"
              icon={Library}
              active={isLibrary && (shelf === 'all' || !['reading', 'favorite', 'finished'].includes(shelf))}
            />
            <MobileNavLink to="/?shelf=reading" label="Đang đọc" icon={BookOpen} active={isLibrary && shelf === 'reading'} />
            <MobileNavLink to="/stats" label="Thống kê" icon={BarChart3} active={isStats} />
            <MobileNavLink to="/settings" label="Cài đặt" icon={Settings} active={isSettings} />
          </div>
        </nav>
      </div>

      <UploadTray />
    </div>
  )
}

function SidebarLink({ item }: { item: NavItem }) {
  const Icon = item.icon
  return (
    <Link
      to={item.to}
      title={item.label}
      aria-current={item.active ? 'page' : undefined}
      className={cn(
        'group relative flex items-center justify-center gap-3 rounded-xl px-3 py-2.5 transition-all duration-200 xl:justify-start',
        item.active
          ? 'bg-accent-soft font-semibold text-accent-text shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_16%,transparent)]'
          : 'text-ink-soft hover:bg-ink/[0.045] hover:text-ink',
      )}
    >
      <Icon size={17} strokeWidth={item.active ? 2.15 : 1.75} className="shrink-0" />
      <span className="hidden min-w-0 flex-1 truncate text-[13px] xl:block">{item.label}</span>
      {item.count !== undefined && item.count > 0 && (
        <span
          className={cn(
            'hidden rounded-full px-2 py-0.5 text-[10.5px] font-semibold tabular-nums xl:inline',
            item.active ? 'bg-accent/15 text-accent-text' : 'bg-ink/[0.05] text-muted',
          )}
        >
          {item.count}
        </span>
      )}
      {item.active && (
        <span className="absolute -left-2.5 top-1/2 hidden h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-accent xl:block" />
      )}
    </Link>
  )
}

function MobileNavLink({
  to,
  label,
  icon: Icon,
  active,
}: {
  to: string
  label: string
  icon: IconType
  active: boolean
}) {
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex flex-col items-center justify-center gap-1 transition-colors',
        active ? 'text-accent-text' : 'text-muted',
      )}
    >
      {active && <span className="absolute top-0 h-0.5 w-9 rounded-full bg-accent" />}
      <Icon size={20} strokeWidth={active ? 2.3 : 1.8} />
      <span className="text-[9.5px] font-medium tracking-[-0.01em]">{label}</span>
    </Link>
  )
}

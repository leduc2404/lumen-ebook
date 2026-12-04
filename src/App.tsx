import { lazy, Suspense } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Toaster } from 'sonner'
import { AuthModal } from '@/components/cloud/AuthModal'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { AppShell } from '@/components/layout/AppShell'
import { Spinner } from '@/components/ui/Button'
import { AuthProvider } from '@/lib/auth'
import { ImportProvider } from '@/lib/importer'
import { PreferencesProvider } from '@/lib/preferences'
import { usePreferences } from '@/lib/preferencesContext'
import { LibraryPage } from '@/pages/LibraryPage'

const ReaderPage = lazy(() =>
  import('@/pages/ReaderPage').then((m) => ({ default: m.ReaderPage })),
)
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
)
const SharedBookPage = lazy(() =>
  import('@/pages/SharedBookPage').then((m) => ({ default: m.SharedBookPage })),
)
const StatsPage = lazy(() =>
  import('@/pages/StatsPage').then((m) => ({ default: m.StatsPage })),
)

function RouteFallback() {
  return (
    <div className="flex h-dvh items-center justify-center bg-shell">
      <Spinner className="h-6 w-6" />
    </div>
  )
}

function AppToaster() {
  const { isDark } = usePreferences()
  return (
    <Toaster
      theme={isDark ? 'dark' : 'light'}
      position="top-center"
      duration={3600}
      closeButton
      offset={18}
      toastOptions={{
        className: 'toast',
        style: {
          background: 'var(--elevated)',
          color: 'var(--ink)',
          border: '1px solid var(--line)',
          borderRadius: '16px',
          boxShadow: 'var(--shadow-card)',
          fontSize: '13px',
        },
      }}
    />
  )
}

export default function App() {
  return (
    <ErrorBoundary>
      <PreferencesProvider>
        <AuthProvider>
          <ImportProvider>
            <HashRouter>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route element={<AppShell />}>
                    <Route index element={<LibraryPage />} />
                    <Route path="stats" element={<StatsPage />} />
                    <Route path="settings" element={<SettingsPage />} />
                  </Route>
                  <Route path="/read/:bookId" element={<ReaderPage />} />
                  <Route path="/s/:code" element={<SharedBookPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
              <AuthModal />
            </HashRouter>
            <AppToaster />
          </ImportProvider>
        </AuthProvider>
      </PreferencesProvider>
    </ErrorBoundary>
  )
}

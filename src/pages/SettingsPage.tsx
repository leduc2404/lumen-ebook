import { useEffect, useMemo, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import {
  Bookmark,
  BookOpen,
  Check,
  Cloud,
  Download,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Highlighter,
  Info,
  Keyboard,
  Monitor,
  Moon,
  MoreVertical,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Share,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Upload,
  Volume2,
  WifiOff,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/Modal'
import { LogoMark } from '@/components/ui/Logo'
import {
  AI_LANGUAGES,
  AI_PRESETS,
  DEFAULT_AI_CONFIG,
  isAiConfigured,
  normalizeEndpoint,
} from '@/lib/aiConfig'
import { fetchAvailableModels, testAiConnection } from '@/lib/aiClient'
import { useAuth } from '@/lib/authContext'
import {
  clearLibrary,
  db,
  exportLocalLibraryBackup,
  getBooksForOwner,
  getLocalPersistenceStatus,
  importLocalLibraryBackup,
  reconcileLocalLibrary,
  type LocalLibraryBackupPayload,
} from '@/lib/db'
import { useOnlineStatus, useStorageEstimate } from '@/lib/hooks'
import { pdfjsVersion } from '@/lib/pdf'
import {
  ACCENTS,
  READER_THEMES,
  READER_VIEWS,
  usePreferences,
  type ThemeMode,
} from '@/lib/preferencesContext'
import type { AiModelProfile, LocalAuditReport } from '@/lib/types'
import { deriveProfileName, profileToConfig, useAiProfiles } from '@/lib/useAiProfiles'
import {
  cn,
  formatBytes,
  formatNumber,
  isStandalone,
} from '@/lib/utils'

type IconType = ComponentType<{ size?: number | string; className?: string; strokeWidth?: number }>

const THEME_OPTIONS: { id: ThemeMode; label: string; hint: string; icon: IconType }[] = [
  { id: 'system', label: 'Hệ thống', hint: 'Theo thiết bị', icon: Monitor },
  { id: 'light', label: 'Sáng', hint: 'Rõ nét ban ngày', icon: Sun },
  { id: 'dark', label: 'Tối', hint: 'Dịu mắt ban đêm', icon: Moon },
]

const SHORTCUTS = [
  { keys: ['←', '→'], label: 'Trang trước / sau' },
  { keys: ['Space'], label: 'Trang tiếp theo' },
  { keys: ['V'], label: 'Đổi chế độ xem' },
  { keys: ['Z'], label: 'Đọc tối giản' },
  { keys: ['F'], label: 'Toàn màn hình' },
  { keys: ['B'], label: 'Thêm dấu trang' },
  { keys: ['A'], label: 'Mở Trợ lý AI' },
  { keys: ['/'], label: 'Tìm trong sách' },
  { keys: ['T'], label: 'Đọc to' },
  { keys: ['Esc'], label: 'Đóng bảng / thoát' },
]

export function SettingsPage() {
  const { prefs, update, canInstall, installed, promptInstall } = usePreferences()
  const { ownerId } = useAuth()
  const online = useOnlineStatus()
  const { estimate, refresh } = useStorageEstimate()
  const [clearOpen, setClearOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [auditing, setAuditing] = useState(false)
  const [auditReport, setAuditReport] = useState<LocalAuditReport | null>(null)
  const [persistedStorage, setPersistedStorage] = useState<boolean | null>(null)
  const [offlineReady, setOfflineReady] = useState(false)
  const [testing, setTesting] = useState(false)
  const voices = useVoices()

  const library = useLiveQuery(async () => {
    const books = await getBooksForOwner(ownerId)
    const ownedIds = new Set(books.map((book) => book.id))
    const [allBookmarks, allHighlights] = await Promise.all([
      db.bookmarks.toArray(),
      db.highlights.toArray(),
    ])
    return {
      bookCount: books.length,
      totalSize: books.reduce((total, book) => total + book.size, 0),
      bookmarkCount: allBookmarks.filter((b) => ownedIds.has(b.bookId)).length,
      highlightCount: allHighlights.filter((h) => ownedIds.has(h.bookId)).length,
    }
  }, [ownerId])

  useEffect(() => {
    document.title = 'Cài đặt — Lumen'
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then((registration) => {
        setOfflineReady(Boolean(registration?.active))
      })
    }
    void getLocalPersistenceStatus().then((status) => {
      if (status.supported) setPersistedStorage(status.persisted)
    })
  }, [])

  const sortedVoices = useMemo(() => {
    const list = [...voices]
    list.sort((a, b) => {
      const aVi = a.lang.toLowerCase().startsWith('vi') ? 0 : 1
      const bVi = b.lang.toLowerCase().startsWith('vi') ? 0 : 1
      return aVi - bVi || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)
    })
    return list
  }, [voices])

  const activeVoice = sortedVoices.find((voice) => voice.voiceURI === prefs.ttsVoice)

  const testVoice = () => {
    if (!('speechSynthesis' in window)) {
      toast.error('Thiết bị hoặc trình duyệt này chưa hỗ trợ đọc to.')
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(
      'Xin chào, đây là giọng đọc của Lumen. Chúc bạn có một buổi đọc thật tập trung.',
    )
    utterance.rate = prefs.ttsRate
    utterance.lang = activeVoice?.lang ?? 'vi-VN'
    if (activeVoice) utterance.voice = activeVoice
    utterance.onstart = () => setTesting(true)
    utterance.onend = () => setTesting(false)
    utterance.onerror = () => setTesting(false)
    window.speechSynthesis.speak(utterance)
  }

  const handleClear = async () => {
    setClearing(true)
    try {
      await clearLibrary(ownerId)
      window.dispatchEvent(new Event('lumen:library-changed'))
      window.setTimeout(() => void refresh(), 300)
      setClearOpen(false)
      toast.success('Đã xoá toàn bộ thư viện trên thiết bị này')
    } catch {
      toast.error('Không thể xoá dữ liệu. Vui lòng thử lại.')
    } finally {
      setClearing(false)
    }
  }

  const handleAuditLocal = async () => {
    setAuditing(true)
    try {
      const report = await reconcileLocalLibrary(ownerId, { cleanOrphans: true })
      setAuditReport(report)
      setPersistedStorage(report.persisted)
      window.dispatchEvent(new Event('lumen:library-changed'))
      window.setTimeout(() => void refresh(), 200)
      toast.success(`Đã kiểm tra chéo ${report.checkedBooks} cuốn sách cục bộ`, {
        description: `${report.intactLocalFiles} tệp nguyên vẹn · Khôi phục ${report.restoredFromLocal} bản local · Dọn ${report.orphanBlobsCleaned} tệp thừa.`,
      })
    } catch {
      toast.error('Không thể kiểm tra chéo dữ liệu cục bộ.')
    } finally {
      setAuditing(false)
    }
  }

  const handleExportBackup = async () => {
    try {
      const payload = await exportLocalLibraryBackup(ownerId)
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `lumen-backup-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      toast.success(`Đã xuất sao lưu ${payload.books.length} sách & ${payload.aiProfiles.length} model AI`)
    } catch {
      toast.error('Không thể xuất bản sao lưu cục bộ.')
    }
  }

  const handleImportBackup = async (file: File | undefined) => {
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text) as LocalLibraryBackupPayload
      const res = await importLocalLibraryBackup(parsed, ownerId)
      await reconcileLocalLibrary(ownerId)
      window.dispatchEvent(new Event('lumen:library-changed'))
      toast.success(`Đã khôi phục ${res.booksRestored} sách & ${res.profilesRestored} model AI`)
    } catch (error) {
      toast.error('Không thể khôi phục từ tệp sao lưu', {
        description: error instanceof Error ? error.message : 'Tệp JSON không hợp lệ.',
      })
    }
  }

  const usagePercent =
    estimate && estimate.quota > 0 ? Math.min(100, (estimate.usage / estimate.quota) * 100) : 0
  const rateProgress = ((prefs.ttsRate - 0.5) / 1.5) * 100

  return (
    <div className="relative mx-auto w-full max-w-[1200px] px-4 pb-16 pt-5 sm:px-6 sm:pt-7 lg:px-8 lg:pb-10 xl:px-10">
      <header className="animate-rise border-b border-line pb-5">
        <p className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.18em] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_0_3px_var(--accent-soft)]" />
          Không gian của bạn
        </p>
        <h1 className="mt-2.5 font-display text-[30px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[38px]">
          Cài đặt
        </h1>
        <p className="mt-2 text-[13px] text-muted">
          Tinh chỉnh Trợ lý AI, giao diện, trình đọc và cách Lumen lưu dữ liệu trên thiết bị.
        </p>
      </header>

      <div className="mt-6 grid gap-4 lg:mt-8 xl:grid-cols-[1.12fr_0.88fr]">
        <div className="space-y-4">
          <AiSettingsCard />

          <SectionCard
            icon={Palette}
            title="Giao diện"
            description="Chọn tông màu và cách hiển thị thư viện."
            delay={0}
          >
            <div className="grid grid-cols-3 gap-2.5">
              {THEME_OPTIONS.map((option) => {
                const active = prefs.theme === option.id
                const Icon = option.icon
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => update({ theme: option.id })}
                    aria-pressed={active}
                    className={cn(
                      'group relative flex flex-col items-start gap-2 rounded-2xl border p-3 text-left transition-all',
                      active
                        ? 'border-accent/40 bg-accent-soft/60 shadow-[0_10px_26px_-18px_var(--accent)]'
                        : 'border-line bg-surface/50 hover:border-ink/15 hover:bg-surface',
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-8 w-8 items-center justify-center rounded-xl',
                        active ? 'bg-accent text-white' : 'bg-ink/[0.05] text-muted',
                      )}
                    >
                      <Icon size={15} />
                    </span>
                    <span>
                      <span className="block text-[11.5px] font-semibold text-ink">{option.label}</span>
                      <span className="mt-0.5 block text-[9px] text-muted">{option.hint}</span>
                    </span>
                    {active && (
                      <Check size={13} className="absolute right-2.5 top-2.5 text-accent-text" />
                    )}
                  </button>
                )
              })}
            </div>

            <div className="mt-4">
              <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted">
                Màu nhấn
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {ACCENTS.map((accent) => {
                  const active = prefs.accent === accent.id
                  return (
                    <button
                      key={accent.id}
                      type="button"
                      onClick={() => update({ accent: accent.id })}
                      aria-label={`Màu nhấn ${accent.label}`}
                      aria-pressed={active}
                      className={cn(
                        'flex h-9 items-center gap-2 rounded-full border pl-1.5 pr-3 text-[10.5px] font-medium transition-all',
                        active
                          ? 'border-ink/20 bg-ink text-shell'
                          : 'border-line bg-surface/60 text-ink-soft hover:bg-surface',
                      )}
                    >
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-full"
                        style={{ background: accent.swatch }}
                      >
                        {active && <Check size={11} className="text-white" />}
                      </span>
                      {accent.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <SettingRow
              title="Kiểu xem thư viện"
              description="Áp dụng cho lần mở tiếp theo."
              className="mt-4 border-t border-line/70 pt-4"
            >
              <div className="flex rounded-full border border-line bg-surface/60 p-0.5">
                {(['grid', 'list'] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    onClick={() => update({ view })}
                    aria-pressed={prefs.view === view}
                    className={cn(
                      'h-8 rounded-full px-3 text-[10.5px] font-medium transition-all',
                      prefs.view === view
                        ? 'bg-ink text-shell shadow-sm'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    {view === 'grid' ? 'Lưới' : 'Danh sách'}
                  </button>
                ))}
              </div>
            </SettingRow>
          </SectionCard>

          <SectionCard
            icon={Type}
            title="Trình đọc"
            description="Những lựa chọn được ghi nhớ cho mọi cuốn sách."
            delay={70}
          >
            <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted">
              Nền trang mặc định
            </p>
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {READER_THEMES.map((theme) => (
                <ReaderThemeCard
                  key={theme.id}
                  theme={theme}
                  active={prefs.readerTheme === theme.id}
                  onSelect={() => update({ readerTheme: theme.id })}
                />
              ))}
            </div>

            <SettingRow
              title="Chế độ xem mặc định"
              description="Cách mở trang khi bắt đầu đọc."
              className="mt-4 border-t border-line/70 pt-4"
            >
              <div className="flex flex-wrap justify-end gap-0.5 rounded-full border border-line bg-surface/60 p-0.5">
                {READER_VIEWS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => update({ viewMode: item.id })}
                    aria-pressed={prefs.viewMode === item.id}
                    className={cn(
                      'h-8 rounded-full px-2.5 text-[10.5px] font-medium transition-all',
                      prefs.viewMode === item.id
                        ? 'bg-ink text-shell shadow-sm'
                        : 'text-muted hover:text-ink',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </SettingRow>

            <SettingRow
              title="Tự chuyển trang khi đọc to"
              description="Tiếp tục sang trang kế tiếp khi hết nội dung."
              className="mt-4 border-t border-line/70 pt-4"
            >
              <Switch
                checked={prefs.autoTurn}
                onChange={(value) => update({ autoTurn: value })}
                label="Tự chuyển trang khi đọc to"
              />
            </SettingRow>

            <div className="mt-4 border-t border-line/70 pt-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[12px] font-semibold text-ink">Tốc độ đọc to</p>
                  <p className="mt-0.5 text-[10px] text-muted">Dùng cho Web Speech trên thiết bị.</p>
                </div>
                <span className="rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[10.5px] font-semibold tabular-nums text-accent-text">
                  {prefs.ttsRate.toFixed(1)}×
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.1}
                value={prefs.ttsRate}
                onChange={(event) => update({ ttsRate: Number(event.target.value) })}
                className="range mt-3"
                style={{ '--range-progress': `${rateProgress}%` } as CSSProperties}
                aria-label="Tốc độ đọc to"
              />
              <div className="mt-1 flex justify-between text-[8.5px] uppercase tracking-wider text-muted/70">
                <span>Chậm</span>
                <span>Bình thường</span>
                <span>Nhanh</span>
              </div>
            </div>
          </SectionCard>

          <SectionCard
            icon={Volume2}
            title="Giọng đọc"
            description="Giọng đọc có sẵn trên trình duyệt và hệ điều hành của bạn."
            delay={140}
            action={
              <Button
                variant="secondary"
                size="sm"
                icon={<Play size={12} className="fill-current" />}
                onClick={testVoice}
                disabled={testing}
                className="h-8 px-3 text-[10.5px]"
              >
                {testing ? 'Đang đọc…' : 'Nghe thử'}
              </Button>
            }
          >
            <label className="block">
              <span className="mb-1.5 block text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted">
                Giọng ưu tiên
              </span>
              <div className="relative">
                <select
                  value={prefs.ttsVoice}
                  onChange={(event) => update({ ttsVoice: event.target.value })}
                  className="h-11 w-full appearance-none rounded-xl border border-line bg-surface-2 px-3.5 pr-10 text-[12px] font-medium text-ink outline-none transition focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
                >
                  <option value="">Giọng mặc định của thiết bị</option>
                  {sortedVoices.map((voice) => (
                    <option key={voice.voiceURI} value={voice.voiceURI}>
                      {voice.name} — {voice.lang}
                      {voice.default ? ' (mặc định)' : ''}
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-muted">
                  ▾
                </span>
              </div>
            </label>
            <p className="mt-3 flex items-start gap-2 rounded-xl border border-line/70 bg-surface-2/50 p-3 text-[10px] leading-relaxed text-muted">
              <Info size={13} className="mt-0.5 shrink-0" />
              {sortedVoices.some((voice) => voice.lang.toLowerCase().startsWith('vi'))
                ? 'Thiết bị đã có giọng tiếng Việt. Chất lượng giọng đọc phụ thuộc vào hệ điều hành và trình duyệt.'
                : 'Chưa tìm thấy giọng tiếng Việt. Bạn có thể thêm giọng đọc trong phần cài đặt hệ thống, hoặc chọn giọng mặc định.'}
            </p>
          </SectionCard>
        </div>

        <div className="space-y-4">
          <SectionCard
            icon={HardDrive}
            title="Bộ nhớ & dữ liệu"
            description="Lưu trữ ngoại tuyến siêu tốc trên thiết bị và đồng bộ đám mây khi đăng nhập."
            delay={40}
          >
            <div className="rounded-2xl border border-line/80 bg-surface-2/60 p-4">
              <div className="flex items-end justify-between gap-3">
                <div>
                  <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Đã dùng
                  </p>
                  <p className="mt-1.5 text-[22px] font-semibold leading-none tracking-[-0.03em] text-ink">
                    {estimate ? formatBytes(estimate.usage) : '…'}
                  </p>
                </div>
                <span className="text-[10px] tabular-nums text-muted">
                  {estimate ? `còn ${formatBytes(Math.max(0, estimate.quota - estimate.usage))}` : ''}
                </span>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-ink/[0.08]">
                <div
                  className="h-full rounded-full accent-gradient transition-[width] duration-500"
                  style={{ width: `${Math.max(2, usagePercent)}%` }}
                />
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line/60 pt-3">
                <StorageStat icon={BookOpen} value={formatNumber(library?.bookCount ?? 0)} label="Sách" />
                <StorageStat
                  icon={Bookmark}
                  value={formatNumber((library?.bookmarkCount ?? 0) + (library?.highlightCount ?? 0))}
                  label="Ghi chú"
                />
                <StorageStat
                  icon={HardDrive}
                  value={formatBytes(library?.totalSize ?? 0)}
                  label="PDF gốc"
                />
              </div>
            </div>

            <p className="mt-3 flex items-start gap-2 text-[10px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-0.5 shrink-0 text-emerald-500" />
              <span>
                Lumen luôn ưu tiên kiểm tra bộ nhớ cục bộ (`IndexedDB`) qua mã SHA-256 trước khi gọi
                đám mây để không tốn lượt đọc/tải lại không cần thiết.
                {persistedStorage !== null && (
                  <strong className="ml-1 font-medium text-ink-soft">
                    Trạng thái lưu trữ lâu dài:{' '}
                    {persistedStorage ? 'Đã bật (Persistent)' : 'Chuẩn trình duyệt'}.
                  </strong>
                )}
              </span>
            </p>

            {auditReport && (
              <div className="mt-3 rounded-xl border border-line/80 bg-surface-2/60 p-3 text-[10.5px] leading-relaxed text-muted">
                <p className="font-semibold text-ink">
                  Kết quả kiểm tra chéo ({auditReport.checkedBooks} sách)
                </p>
                <p className="mt-1">
                  Tệp PDF nguyên vẹn trên máy: <strong className="text-ink">{auditReport.intactLocalFiles}</strong> ·
                  Khôi phục từ bản local: <strong className="text-ink">{auditReport.restoredFromLocal}</strong> ·
                  Cập nhật SHA-256: <strong className="text-ink">{auditReport.hashesComputed}</strong> ·
                  Chữa trạng thái: <strong className="text-ink">{auditReport.statusesHealed}</strong> ·
                  Dọn rác: <strong className="text-ink">{auditReport.orphanBlobsCleaned}</strong>
                </p>
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line/70 pt-4">
              <Button
                variant="secondary"
                size="sm"
                loading={auditing}
                icon={<RefreshCw size={13} />}
                onClick={() => void handleAuditLocal()}
              >
                Kiểm tra chéo & tối ưu
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Download size={13} />}
                onClick={() => void handleExportBackup()}
              >
                Sao lưu JSON
              </Button>
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface-2 px-3 text-[11px] font-medium text-ink-soft transition hover:bg-surface hover:text-ink">
                <Upload size={13} />
                Khôi phục JSON
                <input
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(event) => {
                    const f = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    void handleImportBackup(f)
                  }}
                />
              </label>
              <Button
                variant="secondary"
                size="sm"
                icon={<Trash2 size={13} />}
                onClick={() => setClearOpen(true)}
                disabled={!library || library.bookCount === 0}
                className="text-red-600 hover:border-red-500/30 hover:bg-red-500/10 dark:text-red-400"
              >
                Xoá toàn bộ thư viện
              </Button>
            </div>
          </SectionCard>

          <SectionCard
            icon={Download}
            title="Cài đặt ứng dụng"
            description="Dùng Lumen toàn màn hình và mở nhanh như một ứng dụng."
            delay={100}
          >
            <div className="flex flex-wrap items-center gap-2.5">
              {installed ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <Check size={12} /> Đã cài đặt
                </span>
              ) : canInstall ? (
                <Button
                  size="sm"
                  icon={<Download size={14} />}
                  onClick={() => void promptInstall()}
                  className="h-9 px-4 text-[11.5px]"
                >
                  Cài Lumen
                </Button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2 px-3 py-1.5 text-[10.5px] font-medium text-muted">
                  <Smartphone size={12} /> Cài từ trình duyệt
                </span>
              )}
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10.5px] font-medium',
                  offlineReady || installed
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-line bg-surface-2 text-muted',
                )}
              >
                <WifiOff size={12} />
                {offlineReady || installed ? 'Sẵn sàng ngoại tuyến' : 'Đang chuẩn bị offline'}
              </span>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10.5px] font-medium',
                  online
                    ? 'border-line bg-surface-2 text-muted'
                    : 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                )}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    online ? 'bg-emerald-500' : 'bg-amber-500',
                  )}
                />
                {online ? 'Đang trực tuyến' : 'Ngoại tuyến — vẫn đọc được'}
              </span>
            </div>

            {!installed && (
              <div className="mt-4 space-y-2.5">
                <InstallTip
                  icon={Share}
                  title="iPhone / iPad — Safari"
                  text="Nhấn nút Chia sẻ, sau đó chọn “Thêm vào Màn hình chính”."
                />
                <InstallTip
                  icon={MoreVertical}
                  title="Chrome / Edge trên máy tính & Android"
                  text="Mở menu trình duyệt và chọn “Cài đặt ứng dụng” hoặc “Thêm vào màn hình chính”."
                />
              </div>
            )}

            <p className="mt-3 flex items-start gap-2 text-[10px] leading-relaxed text-muted">
              <ShieldCheck size={13} className="mt-0.5 shrink-0 text-emerald-500" />
              PWA cần HTTPS hoặc localhost. Sau lần mở đầu tiên, giao diện và PDF đã thêm vẫn đọc
              được khi không có mạng.
            </p>
          </SectionCard>

          <SectionCard
            icon={Keyboard}
            title="Phím tắt trình đọc"
            description="Đọc nhanh hơn trên máy tính và tablet có bàn phím."
            delay={160}
          >
            <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              {SHORTCUTS.map((shortcut) => (
                <div key={shortcut.label} className="flex items-center justify-between gap-3">
                  <span className="text-[10.5px] text-muted">{shortcut.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {shortcut.keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[9px] font-medium text-ink-soft"
                      >
                        {key}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard
            icon={Info}
            title="Về Lumen"
            description="Phòng đọc PDF tinh gọn, đồng bộ cá nhân và tích hợp Trợ lý AI."
            delay={220}
          >
            <div className="flex items-center gap-3">
              <LogoMark className="h-11 w-11" />
              <div className="min-w-0">
                <p className="text-[14px] font-semibold tracking-[-0.02em] text-ink">Lumen</p>
                <p className="text-[10.5px] text-muted">Trình đọc PDF thông minh · v2.0</p>
              </div>
              <span className="ml-auto rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[9.5px] font-medium text-muted">
                PDF.js {pdfjsVersion()}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2">
              {[
                { icon: ShieldCheck, title: 'Riêng tư', text: 'Lưu cục bộ hoặc tài khoản riêng' },
                { icon: WifiOff, title: 'Ngoại tuyến', text: 'Đọc mượt cả khi không có mạng' },
                { icon: Highlighter, title: 'Ghi chú', text: 'Highlight, bookmark & AI' },
                { icon: Gauge, title: 'Nhanh', text: 'Dàn chữ & kết xuất ưu tiên' },
              ].map((item) => (
                <div key={item.title} className="rounded-2xl border border-line/70 bg-surface-2/55 p-3">
                  <item.icon size={14} className="text-accent-text" />
                  <p className="mt-2 text-[11px] font-semibold text-ink">{item.title}</p>
                  <p className="mt-0.5 text-[9.5px] text-muted">{item.text}</p>
                </div>
              ))}
            </div>

            <p className="mt-4 text-[10px] leading-relaxed text-muted/85">
              Ở chế độ cục bộ, toàn bộ PDF và danh sách model AI nằm gọn trong bộ nhớ trình duyệt.
              Khi đăng nhập, sách, tiến trình đọc và các model AI đã lưu sẽ tự động đồng bộ theo tài khoản.
            </p>

            {isStandalone() && (
              <p className="mt-3 flex items-center gap-1.5 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                <Check size={12} /> Đang chạy ở chế độ ứng dụng đã cài đặt
              </p>
            )}
          </SectionCard>
        </div>
      </div>

      <ConfirmDialog
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        onConfirm={handleClear}
        title="Xoá toàn bộ thư viện?"
        description={
          <>
            Mọi sách, tệp PDF, tiến độ đọc, dấu trang, highlight và thống kê trên{' '}
            <span className="font-medium text-ink">thiết bị này</span> sẽ bị xoá vĩnh viễn. Hành
            động này không thể hoàn tác.
          </>
        }
        confirmLabel="Xoá tất cả"
        danger
        loading={clearing}
      />
    </div>
  )
}

function useVoices() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  useEffect(() => {
    if (!('speechSynthesis' in window)) return
    const load = () => setVoices(window.speechSynthesis.getVoices())
    load()
    window.speechSynthesis.addEventListener('voiceschanged', load)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load)
  }, [])
  return voices
}

function endpointHost(url: string) {
  try {
    return new URL(normalizeEndpoint(url)).host
  } catch {
    return url
  }
}

function AiSettingsCard() {
  const { user } = useAuth()
  const {
    profiles,
    activeProfile,
    configured,
    upsertProfile,
    selectProfile,
    removeProfile,
  } = useAiProfiles()
  const [creatingNew, setCreatingNew] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)

  const editingProfile = creatingNew
    ? null
    : profiles.find((p) => p.id === editingId) ?? activeProfile ?? null

  const isNewMode = creatingNew || !editingProfile
  const editorKey = isNewMode ? `new-${profiles.length}` : `${editingProfile.id}-${editingProfile.updatedAt}`

  const handleSelectProfile = async (profile: AiModelProfile) => {
    setCreatingNew(false)
    setEditingId(profile.id)
    await selectProfile(profile.id)
    toast.success(`Đang dùng model: ${profile.name}`)
  }

  const handleDeleteProfile = async (profile: AiModelProfile) => {
    await removeProfile(profile.id)
    if (editingId === profile.id) setEditingId(null)
    toast.info(`Đã xoá model “${profile.name}”`)
  }

  return (
    <SectionCard
      icon={Sparkles}
      title="Trợ lý AI & Danh sách Model"
      description="Lưu nhiều model khác nhau để chuyển nhanh khi đọc, tóm tắt toàn bộ sách hoặc dịch trực tiếp."
      delay={0}
      action={
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold',
            configured
              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-line bg-surface-2 text-muted',
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              configured ? 'bg-emerald-500' : 'bg-muted/60',
            )}
          />
          {profiles.length > 0 ? `${profiles.length} model đã lưu` : 'Chưa cấu hình'}
        </span>
      }
    >
      <div className="space-y-4">
        {/* Saved models roster */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Model đã lưu ({profiles.length})
            </p>
            <button
              type="button"
              onClick={() => {
                setCreatingNew(true)
                setEditingId(null)
              }}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold transition-all',
                creatingNew
                  ? 'border-accent bg-accent text-white shadow-sm'
                  : 'border-accent/30 bg-accent-soft text-accent-text hover:bg-accent hover:text-white',
              )}
            >
              <Plus size={12} />
              Thêm model mới
            </button>
          </div>

          {profiles.length > 0 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {profiles.map((profile) => {
                const isActive = activeProfile?.id === profile.id
                const isEditing = !isNewMode && editingProfile?.id === profile.id
                return (
                  <div
                    key={profile.id}
                    className={cn(
                      'group relative flex items-start gap-2.5 rounded-2xl border p-3 transition-all',
                      isActive
                        ? 'border-accent/45 bg-accent-soft/55 shadow-[0_8px_22px_-16px_var(--accent)]'
                        : 'border-line bg-surface-2/50 hover:border-ink/15 hover:bg-surface',
                      isEditing && !isActive && 'ring-1 ring-accent/35',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => void handleSelectProfile(profile)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                            isActive
                              ? 'border-accent bg-accent text-white'
                              : 'border-line bg-surface text-transparent',
                          )}
                        >
                          <Check size={10} strokeWidth={3} />
                        </span>
                        <span className="truncate text-[12px] font-semibold text-ink">
                          {profile.name}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[10px] text-muted">
                        {profile.model}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[9.5px] text-muted/85">
                        <span className="truncate max-w-[135px]">{endpointHost(profile.endpoint)}</span>
                        <span>·</span>
                        <span className="tabular-nums">T {profile.temperature.toFixed(2)}</span>
                        <span>·</span>
                        <span className="tabular-nums">{formatNumber(profile.maxTokens)} tok</span>
                      </p>
                    </button>
                    <div className="flex shrink-0 flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingNew(false)
                          setEditingId(profile.id)
                        }}
                        title="Chỉnh sửa model"
                        aria-label={`Chỉnh sửa ${profile.name}`}
                        className="flex h-6 w-6 items-center justify-center rounded-lg text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
                      >
                        <Pencil size={11.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProfile(profile)}
                        title="Xoá model"
                        aria-label={`Xoá ${profile.name}`}
                        className="flex h-6 w-6 items-center justify-center rounded-lg text-muted transition-colors hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                      >
                        <Trash2 size={11.5} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-line bg-surface-2/40 px-4 py-3 text-[11.5px] text-muted">
              Chưa có model nào được lưu. Thêm model đầu tiên bên dưới để kích hoạt Trợ lý AI.
            </div>
          )}
        </div>

        <AiProfileEditor
          key={editorKey}
          initial={editingProfile}
          isNew={isNewMode}
          canCancelNew={creatingNew && profiles.length > 0}
          onCancelNew={() => setCreatingNew(false)}
          onSaved={(saved) => {
            setCreatingNew(false)
            setEditingId(saved.id)
          }}
          upsertProfile={upsertProfile}
        />

        <p className="flex items-start gap-2 rounded-xl border border-line/70 bg-surface-2/45 px-3 py-2.5 text-[11px] leading-relaxed text-muted">
          {user ? (
            <Cloud size={14} className="mt-0.5 shrink-0 text-accent-text" />
          ) : (
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-emerald-500" />
          )}
          {user
            ? 'Danh sách model AI được lưu vào dữ liệu cá nhân của tài khoản này và tự động đồng bộ đám mây cùng sách & tiến trình đọc.'
            : 'Danh sách model AI được lưu trong dữ liệu cá nhân trên thiết bị này (và tự đồng bộ lên tài khoản khi bạn đăng nhập).'}
        </p>
      </div>
    </SectionCard>
  )
}

function AiProfileEditor({
  initial,
  isNew,
  canCancelNew,
  onCancelNew,
  onSaved,
  upsertProfile,
}: {
  initial: AiModelProfile | null
  isNew: boolean
  canCancelNew: boolean
  onCancelNew: () => void
  onSaved: (profile: AiModelProfile) => void
  upsertProfile: ReturnType<typeof useAiProfiles>['upsertProfile']
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [endpoint, setEndpoint] = useState(initial?.endpoint ?? DEFAULT_AI_CONFIG.endpoint)
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '')
  const [model, setModel] = useState(initial?.model ?? DEFAULT_AI_CONFIG.model)
  const [targetLang, setTargetLang] = useState(initial?.targetLang ?? DEFAULT_AI_CONFIG.targetLang)
  const [maxTokens, setMaxTokens] = useState(initial?.maxTokens ?? DEFAULT_AI_CONFIG.maxTokens)
  const [temperature, setTemperature] = useState(
    initial?.temperature ?? DEFAULT_AI_CONFIG.temperature,
  )
  const [topP, setTopP] = useState(initial?.topP ?? DEFAULT_AI_CONFIG.topP)
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  const draftConfig = {
    endpoint,
    apiKey,
    model,
    targetLang,
    maxTokens,
    temperature,
    topP,
  }
  const canSubmit = isAiConfigured(draftConfig)

  const handleLoadModels = async () => {
    setLoadingModels(true)
    try {
      const list = await fetchAvailableModels({ endpoint, apiKey })
      setModels(list)
      if (list.length > 0 && !model.trim()) setModel(list[0])
      toast.success(`Đã tải ${list.length} model từ endpoint`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tải được danh sách model.')
    } finally {
      setLoadingModels(false)
    }
  }

  const handleSave = async () => {
    if (!canSubmit) {
      toast.error('Hãy nhập đủ Endpoint, Model và API key (nếu không chạy local).')
      return
    }
    const saved = await upsertProfile(
      {
        id: isNew ? undefined : initial?.id,
        name: name.trim() || deriveProfileName(model, endpoint),
        endpoint,
        apiKey,
        model,
        targetLang,
        temperature,
        topP,
        maxTokens,
      },
      true,
    )
    setName(saved.name)
    setEndpoint(saved.endpoint)
    setModel(saved.model)
    setTestResult(null)
    onSaved(saved)
    toast.success(isNew ? `Đã thêm & kích hoạt “${saved.name}”` : `Đã cập nhật “${saved.name}”`)
  }

  const handleTest = async () => {
    if (!canSubmit) return
    const saved = await upsertProfile(
      {
        id: isNew ? undefined : initial?.id,
        name: name.trim() || deriveProfileName(model, endpoint),
        endpoint,
        apiKey,
        model,
        targetLang,
        temperature,
        topP,
        maxTokens,
      },
      true,
    )
    onSaved(saved)
    setTesting(true)
    setTestResult(null)
    const result = await testAiConnection(profileToConfig(saved))
    setTesting(false)
    if (result.ok) {
      const text = `Kết nối thành công tới ${saved.model} (${result.latencyMs}ms)`
      setTestResult({ ok: true, text })
      toast.success(text)
    } else {
      const text = result.error || 'Không thể kết nối AI.'
      setTestResult({ ok: false, text })
      toast.error(text)
    }
  }

  return (
    <div className="space-y-3.5 rounded-2xl border border-line/85 bg-surface-2/35 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11.5px] font-semibold text-ink">
          {isNew ? 'Thêm model mới' : `Chỉnh sửa: ${initial?.name}`}
        </p>
        {canCancelNew && (
          <button
            type="button"
            onClick={onCancelNew}
            className="text-[11px] font-medium text-muted hover:text-ink"
          >
            Huỷ thêm mới
          </button>
        )}
      </div>

      <div>
        <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted">
          Chọn nhanh nhà cung cấp (OpenAI-compatible)
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {AI_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={preset.hint}
              onClick={() => {
                setEndpoint(preset.endpoint)
                setModel(preset.defaultModel)
                if (!name.trim() || isNew) {
                  setName(deriveProfileName(preset.defaultModel, preset.endpoint))
                }
                setTestResult(null)
              }}
              className={cn(
                'rounded-full border px-3 py-1 text-[11px] font-medium transition-colors',
                endpoint.includes(preset.endpoint.replace(/^https?:\/\//, '').split('/')[0])
                  ? 'border-accent/45 bg-accent-soft text-accent-text'
                  : 'border-line bg-surface text-ink-soft hover:border-ink/20',
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            Tên gợi nhớ (tuỳ chọn)
          </span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={deriveProfileName(model, endpoint)}
            className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
          />
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            Endpoint URL
          </span>
          <input
            value={endpoint}
            onChange={(event) => setEndpoint(event.target.value)}
            placeholder="https://api.openai.com/v1 hoặc http://localhost:8045/v1"
            className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
          />
        </label>

        <label className="block sm:col-span-2">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            API Key
          </span>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="sk-… (để trống nếu dùng Ollama local)"
              className="h-10 w-full rounded-xl border border-line bg-surface pl-3 pr-10 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
            />
            <button
              type="button"
              onClick={() => setShowKey((prev) => !prev)}
              aria-label={showKey ? 'Ẩn API key' : 'Hiện API key'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        <div className="sm:col-span-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Model ID
            </span>
            <button
              type="button"
              disabled={loadingModels}
              onClick={() => void handleLoadModels()}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-text hover:underline disabled:opacity-50"
            >
              <RefreshCw size={11} className={loadingModels ? 'animate-spin' : ''} />
              Tải danh sách model
            </button>
          </div>
          <input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            list="lumen-settings-models"
            placeholder="gpt-4o-mini, gemini-4-hydrogen-sonar…"
            className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
          />
          {models.length > 0 && (
            <datalist id="lumen-settings-models">
              {models.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          )}
        </div>

        <label className="block">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            Ngôn ngữ dịch mặc định
          </span>
          <select
            value={targetLang}
            onChange={(event) => setTargetLang(event.target.value)}
            className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
          >
            {AI_LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            Giới hạn Max tokens
          </span>
          <select
            value={maxTokens}
            onChange={(event) => setMaxTokens(Number(event.target.value))}
            className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] text-ink outline-none transition focus:border-accent/50 focus:ring-3 focus:ring-accent/10"
          >
            <option value={4096}>4.096</option>
            <option value={8192}>8.192</option>
            <option value={16384}>16.384</option>
            <option value={32768}>32.768</option>
            <option value={65536}>65.536 (Tối đa)</option>
          </select>
        </label>

        <label className="block">
          <span className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            <span>Temperature</span>
            <span className="tabular-nums text-accent-text">{temperature.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0}
            max={1.2}
            step={0.05}
            value={temperature}
            onChange={(event) => setTemperature(Number(event.target.value))}
            className="range mt-1"
            style={{ '--range-progress': `${(temperature / 1.2) * 100}%` } as CSSProperties}
            aria-label="Temperature"
          />
        </label>

        <label className="block">
          <span className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
            <span>Top-P</span>
            <span className="tabular-nums text-accent-text">{topP.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.02}
            value={topP}
            onChange={(event) => setTopP(Number(event.target.value))}
            className="range mt-1"
            style={{ '--range-progress': `${((topP - 0.1) / 0.9) * 100}%` } as CSSProperties}
            aria-label="Top-P"
          />
        </label>
      </div>

      {testResult && (
        <p
          className={cn(
            'rounded-xl border px-3.5 py-2.5 text-[11.5px] font-medium leading-relaxed',
            testResult.ok
              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-red-500/25 bg-red-500/10 text-red-700 dark:text-red-300',
          )}
        >
          {testResult.text}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          size="sm"
          loading={testing}
          disabled={!canSubmit}
          onClick={() => void handleTest()}
        >
          {isNew ? 'Kiểm tra & Thêm model' : 'Kiểm tra & Lưu'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!canSubmit}
          onClick={() => void handleSave()}
        >
          {isNew ? 'Lưu model này' : 'Lưu thay đổi'}
        </Button>
      </div>
    </div>
  )
}

function SectionCard({
  icon: Icon,
  title,
  description,
  action,
  delay = 0,
  children,
}: {
  icon: IconType
  title: string
  description: string
  action?: ReactNode
  delay?: number
  children: ReactNode
}) {
  return (
    <section
      className="editorial-card animate-rise rounded-[22px] p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
            <Icon size={16} />
          </span>
          <div>
            <h2 className="font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">
              {title}
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{description}</p>
          </div>
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

function SettingRow({
  title,
  description,
  className,
  children,
}: {
  title: string
  description?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('flex items-center justify-between gap-4', className)}>
      <div className="min-w-0">
        <p className="text-[12px] font-semibold text-ink">{title}</p>
        {description && <p className="mt-0.5 text-[10px] leading-relaxed text-muted">{description}</p>}
      </div>
      {children}
    </div>
  )
}

function ReaderThemeCard({
  theme,
  active,
  onSelect,
}: {
  theme: (typeof READER_THEMES)[number]
  active: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cn(
        'group relative overflow-hidden rounded-xl border p-1 text-left transition-all',
        active
          ? 'border-accent/50 shadow-[0_8px_20px_-14px_var(--accent)]'
          : 'border-line hover:border-ink/20',
      )}
    >
      <span
        className="flex aspect-[4/5] flex-col justify-between rounded-lg p-2"
        style={{ background: theme.page }}
      >
        <span className="space-y-1">
          <span
            className="block h-[3px] w-3/4 rounded-full opacity-50"
            style={{ background: theme.ink }}
          />
          <span
            className="block h-[3px] w-full rounded-full opacity-25"
            style={{ background: theme.ink }}
          />
          <span
            className="block h-[3px] w-2/3 rounded-full opacity-25"
            style={{ background: theme.ink }}
          />
        </span>
        <span
          className="text-[7px] font-semibold uppercase tracking-[0.12em] opacity-60"
          style={{ color: theme.ink }}
        >
          Aa
        </span>
      </span>
      <span className="mt-1 block px-0.5 pb-0.5 text-center text-[9px] font-medium text-ink-soft">
        {theme.label}
      </span>
      {active && (
        <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-white">
          <Check size={9} />
        </span>
      )}
    </button>
  )
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200',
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

function StorageStat({
  icon: Icon,
  value,
  label,
}: {
  icon: IconType
  value: string
  label: string
}) {
  return (
    <div className="min-w-0">
      <Icon size={12} className="text-muted" />
      <p className="mt-1 truncate text-[11.5px] font-semibold text-ink">{value}</p>
      <p className="text-[8.5px] uppercase tracking-wider text-muted">{label}</p>
    </div>
  )
}

function InstallTip({
  icon: Icon,
  title,
  text,
}: {
  icon: IconType
  title: string
  text: string
}) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-line/70 bg-surface-2/40 p-3">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-ink/[0.05] text-muted">
        <Icon size={12} />
      </span>
      <div>
        <p className="text-[10.5px] font-semibold text-ink-soft">{title}</p>
        <p className="mt-0.5 text-[9.5px] leading-relaxed text-muted">{text}</p>
      </div>
    </div>
  )
}

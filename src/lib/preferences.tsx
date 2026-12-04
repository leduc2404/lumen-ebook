import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  PreferencesContext,
  type FitMode,
  type Preferences,
  type PreferencesContextValue,
  type ReaderTheme,
  type ReadingFont,
  type ViewMode,
} from '@/lib/preferencesContext'
import { clamp, isStandalone } from '@/lib/utils'

const STORAGE_KEYS = {
  theme: 'lumen.theme',
  accent: 'lumen.accent',
  view: 'lumen.view',
  sort: 'lumen.sort',
  readerTheme: 'lumen.readerTheme',
  viewMode: 'lumen.viewMode',
  fitMode: 'lumen.fitMode',
  zoom: 'lumen.zoom',
  focusMode: 'lumen.focusMode',
  trimMargins: 'lumen.trimMargins',
  brightness: 'lumen.brightness',
  warmth: 'lumen.warmth',
  autoWarm: 'lumen.autoWarm',
  reflowSize: 'lumen.reflowSize',
  reflowLeading: 'lumen.reflowLeading',
  reflowWidth: 'lumen.reflowWidth',
  reflowFont: 'lumen.reflowFont',
  ttsRate: 'lumen.ttsRate',
  ttsVoice: 'lumen.ttsVoice',
  autoTurn: 'lumen.autoTurn',
} as const

const DEFAULTS: Preferences = {
  theme: 'system',
  accent: 'indigo',
  view: 'grid',
  sort: 'recent',
  readerTheme: 'light',
  viewMode: 'scroll',
  fitMode: 'page',
  zoom: 1,
  focusMode: false,
  trimMargins: false,
  brightness: 1,
  warmth: 0,
  autoWarm: false,
  reflowSize: 19,
  reflowLeading: 1.72,
  reflowWidth: 680,
  reflowFont: 'serif',
  ttsRate: 1,
  ttsVoice: '',
  autoTurn: true,
}

const VIEW_MODES: ViewMode[] = ['scroll', 'single', 'spread', 'reflow']
const FIT_MODES: FitMode[] = ['width', 'page']
const READER_THEME_IDS: ReaderTheme[] = ['light', 'sepia', 'mint', 'dim', 'night', 'ink']
const FONTS: ReadingFont[] = ['sans', 'serif']

function safeGet(key: string) {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable in private browsing; preferences stay in memory.
  }
}

function readEnum<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const raw = safeGet(key)
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
}

function readNumber(key: string, fallback: number, min: number, max: number) {
  const raw = Number(safeGet(key))
  if (!Number.isFinite(raw) || raw < min || raw > max) return fallback
  return clamp(raw, min, max)
}

function readBoolean(key: string, fallback: boolean) {
  const raw = safeGet(key)
  if (raw === null) return fallback
  return raw === 'true'
}

function readPreferences(): Preferences {
  return {
    theme: readEnum(STORAGE_KEYS.theme, ['system', 'light', 'dark'] as const, DEFAULTS.theme),
    accent: readEnum(
      STORAGE_KEYS.accent,
      ['indigo', 'emerald', 'amber', 'rose'] as const,
      DEFAULTS.accent,
    ),
    view: readEnum(STORAGE_KEYS.view, ['grid', 'list'] as const, DEFAULTS.view),
    sort: readEnum(
      STORAGE_KEYS.sort,
      ['recent', 'added', 'title', 'author', 'progress'] as const,
      DEFAULTS.sort,
    ),
    readerTheme: readEnum(STORAGE_KEYS.readerTheme, READER_THEME_IDS, DEFAULTS.readerTheme),
    viewMode: readEnum(STORAGE_KEYS.viewMode, VIEW_MODES, DEFAULTS.viewMode),
    fitMode: readEnum(STORAGE_KEYS.fitMode, FIT_MODES, DEFAULTS.fitMode),
    zoom: readNumber(STORAGE_KEYS.zoom, DEFAULTS.zoom, 0.7, 2.5),
    focusMode: readBoolean(STORAGE_KEYS.focusMode, DEFAULTS.focusMode),
    trimMargins: readBoolean(STORAGE_KEYS.trimMargins, DEFAULTS.trimMargins),
    brightness: readNumber(STORAGE_KEYS.brightness, DEFAULTS.brightness, 0.45, 1),
    warmth: readNumber(STORAGE_KEYS.warmth, DEFAULTS.warmth, 0, 1),
    autoWarm: readBoolean(STORAGE_KEYS.autoWarm, DEFAULTS.autoWarm),
    reflowSize: readNumber(STORAGE_KEYS.reflowSize, DEFAULTS.reflowSize, 15, 28),
    reflowLeading: readNumber(STORAGE_KEYS.reflowLeading, DEFAULTS.reflowLeading, 1.35, 2.2),
    reflowWidth: readNumber(STORAGE_KEYS.reflowWidth, DEFAULTS.reflowWidth, 480, 900),
    reflowFont: readEnum(STORAGE_KEYS.reflowFont, FONTS, DEFAULTS.reflowFont),
    ttsRate: readNumber(STORAGE_KEYS.ttsRate, DEFAULTS.ttsRate, 0.5, 2),
    ttsVoice: safeGet(STORAGE_KEYS.ttsVoice) ?? DEFAULTS.ttsVoice,
    autoTurn: readBoolean(STORAGE_KEYS.autoTurn, DEFAULTS.autoTurn),
  }
}

const PERSISTED: Partial<Record<keyof Preferences, string>> = {
  view: STORAGE_KEYS.view,
  sort: STORAGE_KEYS.sort,
  readerTheme: STORAGE_KEYS.readerTheme,
  viewMode: STORAGE_KEYS.viewMode,
  fitMode: STORAGE_KEYS.fitMode,
  zoom: STORAGE_KEYS.zoom,
  focusMode: STORAGE_KEYS.focusMode,
  trimMargins: STORAGE_KEYS.trimMargins,
  brightness: STORAGE_KEYS.brightness,
  warmth: STORAGE_KEYS.warmth,
  autoWarm: STORAGE_KEYS.autoWarm,
  reflowSize: STORAGE_KEYS.reflowSize,
  reflowLeading: STORAGE_KEYS.reflowLeading,
  reflowWidth: STORAGE_KEYS.reflowWidth,
  reflowFont: STORAGE_KEYS.reflowFont,
  ttsRate: STORAGE_KEYS.ttsRate,
  ttsVoice: STORAGE_KEYS.ttsVoice,
  autoTurn: STORAGE_KEYS.autoTurn,
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Preferences>(readPreferences)
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null)
  const [installed, setInstalled] = useState(() => isStandalone())
  const installRef = useRef<InstallPromptEvent | null>(null)

  const isDark = prefs.theme === 'dark' || (prefs.theme === 'system' && systemDark)

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    query.addEventListener('change', handleChange)
    return () => query.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
    document.documentElement.dataset.accent = prefs.accent
    safeSet(STORAGE_KEYS.theme, prefs.theme)
    safeSet(STORAGE_KEYS.accent, prefs.accent)
  }, [isDark, prefs.theme, prefs.accent])

  useEffect(() => {
    const handleInstall = (event: Event) => {
      event.preventDefault()
      installRef.current = event as InstallPromptEvent
      setInstallEvent(event as InstallPromptEvent)
    }
    const handleInstalled = () => {
      setInstalled(true)
      setInstallEvent(null)
      installRef.current = null
    }
    window.addEventListener('beforeinstallprompt', handleInstall)
    window.addEventListener('appinstalled', handleInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', handleInstall)
      window.removeEventListener('appinstalled', handleInstalled)
    }
  }, [])

  const update = useCallback((patch: Partial<Preferences>) => {
    setPrefs((previous) => {
      const next = { ...previous, ...patch }
      for (const [key, storageKey] of Object.entries(PERSISTED)) {
        if (patch[key as keyof Preferences] === undefined || !storageKey) continue
        const value = next[key as keyof Preferences]
        safeSet(storageKey, String(value))
      }
      return next
    })
  }, [])

  const promptInstall = useCallback(async () => {
    const event = installRef.current
    if (!event) return false
    await event.prompt()
    const choice = await event.userChoice
    if (choice.outcome === 'accepted') {
      setInstallEvent(null)
      installRef.current = null
      setInstalled(true)
      return true
    }
    return false
  }, [])

  const value = useMemo<PreferencesContextValue>(
    () => ({
      prefs,
      isDark,
      update,
      canInstall: Boolean(installEvent) && !installed,
      installed,
      promptInstall,
    }),
    [prefs, isDark, update, installEvent, installed, promptInstall],
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

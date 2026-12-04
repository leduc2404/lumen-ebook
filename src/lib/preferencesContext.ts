import { createContext, useContext } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'
export type Accent = 'indigo' | 'emerald' | 'amber' | 'rose'
export type LibraryView = 'grid' | 'list'
export type SortMode = 'recent' | 'added' | 'title' | 'author' | 'progress'
export type ReaderTheme = 'light' | 'sepia' | 'mint' | 'dim' | 'night' | 'ink'
export type ViewMode = 'scroll' | 'single' | 'spread' | 'reflow'
export type FitMode = 'width' | 'page'
export type ReadingFont = 'sans' | 'serif'

export interface Preferences {
  theme: ThemeMode
  accent: Accent
  view: LibraryView
  sort: SortMode

  readerTheme: ReaderTheme
  viewMode: ViewMode
  fitMode: FitMode
  /** Zoom on top of the fitted page size (0.7 – 2.5), kept across sessions. */
  zoom: number
  focusMode: boolean
  trimMargins: boolean

  /** Page brightness multiplier applied to rendered pages (0.45 – 1). */
  brightness: number
  /** Warm (blue-light reducing) tint strength (0 – 1). */
  warmth: number
  autoWarm: boolean

  reflowSize: number
  reflowLeading: number
  reflowWidth: number
  reflowFont: ReadingFont

  ttsRate: number
  ttsVoice: string
  autoTurn: boolean
}

export const ACCENTS: { id: Accent; label: string; swatch: string }[] = [
  { id: 'indigo', label: 'Lam ngọc', swatch: '#3b5bdb' },
  { id: 'emerald', label: 'Ngọc bích', swatch: '#0f766e' },
  { id: 'amber', label: 'Đồng ấm', swatch: '#c2590a' },
  { id: 'rose', label: 'Đỏ ruby', swatch: '#be123c' },
]

export interface ReaderThemeMeta {
  id: ReaderTheme
  label: string
  hint: string
  page: string
  ink: string
  tone: 'light' | 'dark'
}

export const READER_THEMES: ReaderThemeMeta[] = [
  { id: 'light', label: 'Sáng', hint: 'Trang trắng gốc', page: '#ffffff', ink: '#15131a', tone: 'light' },
  { id: 'sepia', label: 'Giấy', hint: 'Ấm, dịu mắt', page: '#f6ecda', ink: '#43382a', tone: 'light' },
  { id: 'mint', label: 'Xanh', hint: 'Giảm chói', page: '#e4eddd', ink: '#243328', tone: 'light' },
  { id: 'dim', label: 'Dịu', hint: 'Xám trung tính', page: '#d8d5ce', ink: '#26252c', tone: 'light' },
  { id: 'night', label: 'Đêm', hint: 'Đảo màu nhẹ', page: '#101016', ink: '#d6d1e0', tone: 'dark' },
  { id: 'ink', label: 'Mực', hint: 'Đen tuyền OLED', page: '#000000', ink: '#b9b4c6', tone: 'dark' },
]

export const READER_VIEWS: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'scroll', label: 'Cuộn', hint: 'Đọc liền mạch' },
  { id: 'single', label: 'Từng trang', hint: 'Một trang mỗi lần' },
  { id: 'spread', label: 'Hai trang', hint: 'Như sách mở' },
  { id: 'reflow', label: 'Văn bản', hint: 'Chữ tự động dàn lại' },
]

export function readerThemeMeta(theme: ReaderTheme) {
  return READER_THEMES.find((item) => item.id === theme) ?? READER_THEMES[0]
}

export interface PreferencesContextValue {
  prefs: Preferences
  isDark: boolean
  update: (patch: Partial<Preferences>) => void
  canInstall: boolean
  installed: boolean
  promptInstall: () => Promise<boolean>
}

export const PreferencesContext = createContext<PreferencesContextValue | null>(null)

export function usePreferences() {
  const context = useContext(PreferencesContext)
  if (!context) throw new Error('usePreferences must be used inside PreferencesProvider')
  return context
}

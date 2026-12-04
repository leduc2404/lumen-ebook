import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function uid() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function dateKey(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseDateKey(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function normalizeText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim()
}

/**
 * The same Vietnamese word reaches us composed (`ều`) or decomposed (`e` plus
 * U+0302 U+0300), depending on how the PDF was generated, while a query typed
 * on a keyboard is almost always composed. Try both forms rather than forcing
 * one onto the other, so accents never make a search miss.
 */
export function searchVariants(text: string) {
  const trimmed = text.trim()
  if (!trimmed) return [] as string[]
  const composed = trimmed.normalize('NFC').toLocaleLowerCase('vi')
  const decomposed = trimmed.normalize('NFD').toLocaleLowerCase('vi')
  return composed === decomposed ? [composed] : [composed, decomposed]
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** index
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: value >= 10 ? 0 : 1 }).format(value)} ${units[index]}`
}

export function formatNumber(value: number) {
  return new Intl.NumberFormat('vi-VN').format(value)
}

export function formatPercent(value: number) {
  return `${Math.round(clamp(value, 0, 1) * 100)}%`
}

export function formatDuration(totalSeconds: number) {
  const seconds = Math.max(0, Math.round(totalSeconds))
  if (seconds < 60) return `${seconds} giây`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} phút`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  if (restMinutes === 0) return `${hours} giờ`
  return `${hours} giờ ${restMinutes} phút`
}

export function formatMinutes(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return '<1 phút'
  if (minutes < 60) return `${minutes} phút`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}g ${rest}p` : `${hours} giờ`
}

export function relativeTime(timestamp: number) {
  if (!timestamp) return 'Chưa mở'
  const now = new Date()
  const date = new Date(timestamp)
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.floor((start - target) / 86_400_000)
  if (days <= 0) return 'Hôm nay'
  if (days === 1) return 'Hôm qua'
  if (days < 7) return `${days} ngày trước`
  if (days < 30) return `${Math.floor(days / 7)} tuần trước`
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

export function greeting() {
  const hour = new Date().getHours()
  if (hour < 11) return 'Chào buổi sáng'
  if (hour < 14) return 'Chào buổi trưa'
  if (hour < 18) return 'Chào buổi chiều'
  return 'Chào buổi tối'
}

export function todayLongLabel() {
  const label = new Intl.DateTimeFormat('vi-VN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date())
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export function weekdayShort(date: Date) {
  const value = new Intl.DateTimeFormat('vi-VN', { weekday: 'short' }).format(date)
  return value.replace('Th ', 'T').replace('CN', 'CN')
}

export function shortDate(key: string) {
  const date = parseDateKey(key)
  return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit' }).format(date)
}

export function initials(value: string) {
  const words = value.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase()
}

export function hexToRgba(hex: string, alpha: number) {
  const normalized = hex.replace('#', '')
  if (normalized.length !== 6) return `rgba(109, 94, 252, ${alpha})`
  const value = Number.parseInt(normalized, 16)
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildSnippet(text: string, start: number, length: number, context = 44) {
  const before = text.slice(Math.max(0, start - context), start).replace(/\s+/g, ' ')
  const match = text.slice(start, start + length)
  const after = text
    .slice(start + length, Math.min(text.length, start + length + context))
    .replace(/\s+/g, ' ')
  const prefix = start > context ? '…' : ''
  const suffix = start + length + context < text.length ? '…' : ''
  return `${prefix}${before.trimStart()}${match}${after.trimEnd()}${suffix}`
}

export function titleFromFileName(fileName: string) {
  return fileName
    .replace(/\.pdf$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function cleanTitle(value: string | null | undefined) {
  if (!value) return ''
  return value.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()
}

export function isPdfFile(file: File) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

export function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable
}

export const HIGHLIGHT_COLORS = {
  amber: { label: 'Vàng', color: '#f5c542', soft: 'rgba(245, 197, 66, 0.55)' },
  emerald: { label: 'Lục', color: '#34d399', soft: 'rgba(52, 211, 153, 0.5)' },
  sky: { label: 'Lam', color: '#38bdf8', soft: 'rgba(56, 189, 248, 0.5)' },
  rose: { label: 'Hồng', color: '#fb7185', soft: 'rgba(251, 113, 133, 0.5)' },
} as const

export const BOOK_STATUS_LABEL = {
  unread: 'Chưa đọc',
  reading: 'Đang đọc',
  finished: 'Đã xong',
} as const

export function percentOfPages(page: number, pageCount: number) {
  if (pageCount <= 0) return 0
  return clamp(page / pageCount, 0, 1)
}

export function isStandalone() {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/**
 * Clipboard access is restricted to secure contexts, which a LAN preview over
 * plain HTTP is not. Fall back to the legacy selection trick so copying still
 * works when the app is opened from a phone during development.
 */
export async function copyText(text: string) {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Permission denied — try the legacy path below.
    }
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, text.length)
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  } catch {
    return false
  }
}

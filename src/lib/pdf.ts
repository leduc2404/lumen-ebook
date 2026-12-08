import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { analyzeDocument } from '@/lib/analysis'
import { extractCleanPageText, type FurnitureProfile } from '@/lib/reflow'
import type { DocumentInsight, PageSize, TocItem } from '@/lib/types'
import { cleanTitle, isPdfFile, titleFromFileName } from '@/lib/utils'
import { findVietnameseMatches } from '@/lib/vietnameseSearch'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

export { isPdfFile }

const SESSION_PASSWORDS = new Map<string, string>()

export function rememberBookPassword(bookId: string, password: string) {
  if (password) SESSION_PASSWORDS.set(bookId, password)
}

export function getRememberedPassword(bookId: string) {
  return SESSION_PASSWORDS.get(bookId)
}

export function forgetBookPassword(bookId: string) {
  SESSION_PASSWORDS.delete(bookId)
}

function pdfAssetBase() {
  const base = import.meta.env.BASE_URL || '/'
  return base.endsWith('/') ? `${base}pdfjs/` : `${base}/pdfjs/`
}

export type PasswordErrorKind = 'needed' | 'incorrect' | null

export function passwordErrorKind(error: unknown): PasswordErrorKind {
  const err = error as { name?: string; code?: number } | null
  if (!err || err.name !== 'PasswordException') return null
  if (err.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) return 'incorrect'
  return 'needed'
}

export type PdfInfo = {
  title: string
  author: string
  subject: string | null
  language: string | null
  pageCount: number
  cover: string
  accent: string
  tags: string[]
  insight: DocumentInsight | null
}

export function pdfErrorMessage(error: unknown) {
  const name = (error as { name?: string } | null)?.name
  if (name === 'PasswordException') {
    const kind = passwordErrorKind(error)
    return kind === 'incorrect'
      ? 'Mật khẩu không đúng. Vui lòng kiểm tra và thử lại.'
      : 'Tệp PDF này được bảo vệ bằng mật khẩu.'
  }
  if (name === 'InvalidPDFException') {
    return 'Tệp không phải là PDF hợp lệ hoặc đã bị hỏng.'
  }
  if (name === 'MissingPDFException') {
    return 'Không thể tìm thấy nội dung của tệp PDF.'
  }
  if (name === 'QuotaExceededError') {
    return 'Bộ nhớ thiết bị đã đầy. Hãy xoá bớt sách để thêm tệp mới.'
  }
  return 'Không thể mở tệp PDF này. Vui lòng thử lại với tệp khác.'
}

export interface OpenPdfOptions {
  password?: string
  onProgress?: (loaded: number, total: number) => void
}

export async function openPdf(blob: Blob, options: OpenPdfOptions = {}) {
  const buffer = await blob.arrayBuffer()
  const assets = pdfAssetBase()
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    password: options.password,
    useSystemFonts: true,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  })
  if (options.onProgress) {
    loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
      options.onProgress?.(loaded, total)
    }
  }
  const doc = await loadingTask.promise
  return { doc, destroy: () => loadingTask.destroy() }
}

function stringValue(value: unknown) {
  if (typeof value === 'string') return cleanTitle(value)
  if (Array.isArray(value)) {
    const joined = value.filter((item): item is string => typeof item === 'string').join(', ')
    return cleanTitle(joined)
  }
  return ''
}

interface XmpMetadataLike {
  get?: (name: string) => unknown
}

function xmpValue(metadata: XmpMetadataLike | null | undefined, ...keys: string[]) {
  if (!metadata || typeof metadata.get !== 'function') return ''
  for (const key of keys) {
    const found = stringValue(metadata.get(key))
    if (found) return found
  }
  return ''
}

function numberToHex(value: number) {
  return value.toString(16).padStart(2, '0')
}

function rgbToHsl(red: number, green: number, blue: number) {
  const r = red / 255
  const g = green / 255
  const b = blue / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l: lightness }
  const delta = max - min
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let hue = 0
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0)
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4
  return { h: hue * 60, s: saturation, l: lightness }
}

function hslToRgb(hue: number, saturation: number, lightness: number) {
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lightness - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

function extractAccent(canvas: HTMLCanvasElement) {
  const sample = document.createElement('canvas')
  try {
    sample.width = 32
    sample.height = 32
    const context = sample.getContext('2d', { willReadFrequently: true })
    if (!context) return '#6d5efc'
    context.drawImage(canvas, 0, 0, sample.width, sample.height)
    const data = context.getImageData(0, 0, sample.width, sample.height).data
    let weight = 0
    let red = 0
    let green = 0
    let blue = 0
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]
      const g = data[index + 1]
      const b = data[index + 2]
      const alpha = data[index + 3]
      if (alpha < 160) continue
      const { s, l } = rgbToHsl(r, g, b)
      if (s < 0.18 || l < 0.12 || l > 0.86) continue
      const score = s * (1 - Math.abs(l - 0.5) * 0.9)
      weight += score
      red += r * score
      green += g * score
      blue += b * score
    }
    if (weight < 1) return '#6d5efc'
    const average = rgbToHsl(red / weight, green / weight, blue / weight)
    const [r, g, b] = hslToRgb(
      average.h,
      Math.max(0.42, Math.min(0.78, average.s)),
      Math.max(0.42, Math.min(0.58, average.l)),
    )
    return `#${numberToHex(r)}${numberToHex(g)}${numberToHex(b)}`
  } catch {
    return '#6d5efc'
  } finally {
    sample.width = 1
    sample.height = 1
  }
}

async function renderCover(page: PDFPageProxy) {
  const base = page.getViewport({ scale: 1 })
  const scale = Math.min(440 / base.width, 580 / base.height)
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(viewport.width))
  canvas.height = Math.max(1, Math.ceil(viewport.height))
  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise
    const cover = canvas.toDataURL('image/jpeg', 0.86)
    const accent = extractAccent(canvas)
    return { cover, accent }
  } finally {
    canvas.width = 1
    canvas.height = 1
  }
}

export async function extractPdfInfo(file: File, password?: string): Promise<PdfInfo> {
  const { doc: documentProxy, destroy } = await openPdf(file, { password })
  try {
    const metadata = await documentProxy.getMetadata().catch(() => null)
    const info = (metadata?.info ?? {}) as Record<string, unknown>
    const xmp = metadata?.metadata as XmpMetadataLike | null | undefined

    // Prefer XMP UTF-8 metadata when Info dictionary fields are missing or generic.
    const rawTitle = xmpValue(xmp, 'dc:title') || stringValue(info.Title)
    const title = rawTitle || titleFromFileName(file.name)
    const author =
      xmpValue(xmp, 'dc:creator') || stringValue(info.Author) || 'Không rõ tác giả'
    const subject =
      xmpValue(xmp, 'dc:description', 'pdf:subject') || stringValue(info.Subject) || null
    const langRaw = xmpValue(xmp, 'dc:language') || stringValue(info.Language)
    const language = langRaw.toLowerCase().split(/[-_,;\s]/)[0] || null
    const keywords = xmpValue(xmp, 'pdf:keywords', 'dc:subject') || stringValue(info.Keywords)
    const tags = Array.from(
      new Set(
        keywords
          .split(/[,;]/)
          .map((tag) => tag.trim())
          .filter((tag) => tag.length > 1 && tag.length < 32),
      ),
    ).slice(0, 6)

    let cover = ''
    let accent = '#6d5efc'
    try {
      const firstPage = await documentProxy.getPage(1)
      try {
        const rendered = await renderCover(firstPage)
        cover = rendered.cover
        accent = rendered.accent
      } finally {
        firstPage.cleanup()
      }
    } catch {
      // A missing cover should never block importing the document.
    }

    // Understanding the document matters more than a perfect cover, but a
    // failure here must still leave a usable book behind.
    let insight: DocumentInsight | null = null
    try {
      insight = await analyzeDocument(documentProxy)
    } catch {
      insight = null
    }

    return {
      title,
      author,
      subject,
      language,
      pageCount: documentProxy.numPages,
      cover,
      accent,
      tags,
      insight,
    }
  } finally {
    await destroy().catch(() => undefined)
  }
}

export function pageSize(page: PDFPageProxy, scale = 1, extraRotation = 0): PageSize {
  const rotation = (page.rotate + extraRotation) % 360
  const viewport = page.getViewport({ scale, rotation })
  return { width: viewport.width, height: viewport.height }
}

export async function resolveDestination(
  documentProxy: PDFDocumentProxy,
  destination: unknown,
): Promise<number | null> {
  let explicit = destination
  if (typeof destination === 'string') {
    explicit = await documentProxy.getDestination(destination).catch(() => null)
  }
  if (!Array.isArray(explicit) || explicit.length === 0) return null
  const target = explicit[0]
  try {
    if (typeof target === 'number') {
      return Math.min(documentProxy.numPages, Math.max(1, target + 1))
    }
    if (target && typeof target === 'object' && 'num' in target) {
      const pageIndex = await documentProxy.getPageIndex(target as { num: number; gen: number })
      return pageIndex + 1
    }
    if (typeof target === 'string') {
      const named = await documentProxy.getDestination(target).catch(() => null)
      if (Array.isArray(named) && named[0] && typeof named[0] === 'object') {
        const pageIndex = await documentProxy.getPageIndex(named[0] as { num: number; gen: number })
        return pageIndex + 1
      }
    }
  } catch {
    return null
  }
  return null
}

export async function extractOutline(documentProxy: PDFDocumentProxy): Promise<TocItem[]> {
  const outline = await documentProxy.getOutline().catch(() => null)
  if (!outline || outline.length === 0) return []

  let sequence = 0
  const walk = async (items: typeof outline, depth: number): Promise<TocItem[]> => {
    const result: TocItem[] = []
    for (const item of items) {
      const page = await resolveDestination(documentProxy, item.dest)
      const children = depth < 5 && item.items?.length ? await walk(item.items, depth + 1) : []
      result.push({
        id: `toc-${sequence++}`,
        title: cleanTitle(item.title) || 'Mục không tên',
        page,
        depth,
        children,
      })
    }
    return result
  }

  return walk(outline, 0)
}

export async function extractPageText(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
  furniture?: FurnitureProfile,
) {
  return extractCleanPageText(doc, page, pageNumber, furniture)
}

export function findTextMatches(text: string, query: string, limit = 200) {
  return findVietnameseMatches(text, query, limit)
}

export function pdfjsVersion() {
  return pdfjsLib.version
}

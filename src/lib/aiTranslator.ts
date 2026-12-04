import type { AiConfig } from '@/lib/aiConfig'
import { chatCompletion } from '@/lib/aiClient'
import type { ReflowBlock } from '@/lib/reflow'
import type { TranslatedBlock } from '@/lib/types'
import { clamp } from '@/lib/utils'

export type TranslationScope = 'current' | 'range' | 'all'
export type TranslationDisplayMode = 'original' | 'translated' | 'bilingual'

export interface TranslationJobState {
  running: boolean
  paused: boolean
  scope: TranslationScope
  targetLang: string
  done: number
  total: number
  activePage: number | null
  error: string | null
}

/**
 * Builds the translation page order, always prioritizing the page the reader
 * is currently looking at and pages immediately ahead so live replacement
 * feels instantaneous.
 */
export function buildTranslationQueue(
  totalPages: number,
  currentPage: number,
  scope: TranslationScope,
  options: {
    fromPage?: number
    toPage?: number
    alreadyDone?: Set<number>
    force?: boolean
  } = {},
): number[] {
  const safeTotal = Math.max(1, totalPages)
  const safeCurrent = clamp(Math.round(currentPage), 1, safeTotal)
  const skip = options.force ? null : (options.alreadyDone ?? null)

  const pages: number[] = []
  const seen = new Set<number>()
  const push = (p: number) => {
    if (p < 1 || p > safeTotal || seen.has(p)) return
    if (skip?.has(p)) return
    seen.add(p)
    pages.push(p)
  }

  if (scope === 'current') {
    seen.add(safeCurrent)
    return [safeCurrent]
  }

  if (scope === 'range') {
    const start = clamp(Math.round(options.fromPage ?? safeCurrent), 1, safeTotal)
    const end = clamp(Math.round(options.toPage ?? start), start, safeTotal)
    if (safeCurrent >= start && safeCurrent <= end) {
      for (let p = safeCurrent; p <= end; p += 1) push(p)
      for (let p = start; p < safeCurrent; p += 1) push(p)
    } else {
      for (let p = start; p <= end; p += 1) push(p)
    }
    return pages
  }

  // Whole book: current page -> end of book -> wrap from page 1 -> current - 1.
  for (let p = safeCurrent; p <= safeTotal; p += 1) push(p)
  for (let p = 1; p < safeCurrent; p += 1) push(p)
  return pages
}

function tryExtractJson(raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // 1. Direct parse
  try {
    return JSON.parse(trimmed)
  } catch {
    // continue
  }

  // 2. Markdown code fence
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim())
    } catch {
      // continue
    }
  }

  // 3. First {...} or [...] balanced span
  const firstObj = trimmed.indexOf('{')
  const firstArr = trimmed.indexOf('[')
  const candidates: [number, number][] = []
  if (firstObj >= 0) {
    const lastObj = trimmed.lastIndexOf('}')
    if (lastObj > firstObj) candidates.push([firstObj, lastObj])
  }
  if (firstArr >= 0) {
    const lastArr = trimmed.lastIndexOf(']')
    if (lastArr > firstArr) candidates.push([firstArr, lastArr])
  }
  candidates.sort((a, b) => a[0] - b[0])
  for (const [start, end] of candidates) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      // try next candidate
    }
  }
  return null
}

function unwrapBlockArray(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  for (const key of ['blocks', 'items', 'translations', 'translated', 'result', 'data']) {
    if (Array.isArray(record[key])) return record[key] as unknown[]
  }
  return null
}

function readItemText(item: unknown): { index: number | null; text: string | null } {
  if (typeof item === 'string') return { index: null, text: item }
  if (!item || typeof item !== 'object') return { index: null, text: null }
  const rec = item as Record<string, unknown>
  const idxRaw = rec.i ?? rec.index ?? rec.id
  const index = typeof idxRaw === 'number' && Number.isInteger(idxRaw) ? idxRaw : null
  for (const key of ['s', 'text', 't_text', 'translated', 'translation', 'content']) {
    if (typeof rec[key] === 'string') {
      return { index, text: rec[key] as string }
    }
  }
  return { index, text: null }
}

/**
 * 3-tier resilient parser mapping LLM output back onto the exact ReflowBlock
 * structure of the source page so headings, verses, quotes, lists and tables
 * always stay intact.
 */
export function parseTranslatedBlocksResponse(
  raw: string,
  originals: ReflowBlock[],
): TranslatedBlock[] {
  if (originals.length === 0) return []
  const mapped = new Map<number, string>()

  // Tier 1: Structured JSON (array or { blocks: [...] })
  const parsed = tryExtractJson(raw)
  const arr = unwrapBlockArray(parsed)
  if (arr && arr.length > 0) {
    arr.forEach((entry, pos) => {
      const { index, text } = readItemText(entry)
      if (text === null) return
      const clean = text.trim()
      if (!clean) return
      const targetIdx = index !== null && index >= 0 && index < originals.length ? index : pos
      if (targetIdx >= 0 && targetIdx < originals.length && !mapped.has(targetIdx)) {
        mapped.set(targetIdx, clean)
      }
    })
  }

  // Tier 2: Indexed markers `[0] ...` or `<<<0>>> ...`
  if (mapped.size === 0) {
    const markerRegex = /(?:^|\n)(?:<<<(\d+)>>>|\[(\d+)\])\s*([\s\S]*?)(?=(?:\n(?:<<<\d+>>>|\[\d+\])\s)|$)/g
    let match: RegExpExecArray | null
    while ((match = markerRegex.exec(raw)) !== null) {
      const idx = Number(match[1] ?? match[2])
      const text = (match[3] ?? '').trim()
      if (Number.isInteger(idx) && idx >= 0 && idx < originals.length && text) {
        mapped.set(idx, text)
      }
    }
  }

  // Tier 3: Clean paragraph alignment fallback
  if (mapped.size === 0) {
    const cleaned = raw
      .replace(/^```[\w-]*\s*/i, '')
      .replace(/```$/i, '')
      .trim()
    const paragraphs = cleaned
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter(Boolean)
    if (paragraphs.length > 0) {
      if (originals.length === 1) {
        mapped.set(0, cleaned)
      } else {
        for (let i = 0; i < originals.length && i < paragraphs.length; i += 1) {
          mapped.set(i, paragraphs[i])
        }
      }
    }
  }

  return originals.map((block, index) => ({
    type: block.type,
    level: block.level,
    text: mapped.get(index) || block.text,
  }))
}

const MAX_BATCH_CHARS = 3400
const MAX_BATCH_BLOCKS = 28

function splitIntoBatches(blocks: ReflowBlock[]): ReflowBlock[][] {
  const batches: ReflowBlock[][] = []
  let current: ReflowBlock[] = []
  let chars = 0

  for (const block of blocks) {
    const len = block.text.length + 40
    if (
      current.length > 0 &&
      (chars + len > MAX_BATCH_CHARS || current.length >= MAX_BATCH_BLOCKS)
    ) {
      batches.push(current)
      current = []
      chars = 0
    }
    current.push(block)
    chars += len
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export async function translateReflowBlocks(
  config: AiConfig,
  blocks: ReflowBlock[],
  options: {
    bookTitle: string
    pageNumber: number
    targetLang: string
    prevContext?: string
    customInstruction?: string
    signal?: AbortSignal
  },
): Promise<TranslatedBlock[]> {
  if (blocks.length === 0) return []

  const batches = splitIntoBatches(blocks)
  const translatedAll: TranslatedBlock[] = []

  for (const batch of batches) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const payload = batch.map((block, index) => ({
      i: index,
      t: block.type,
      s: block.text,
    }))

    const systemPrompt = options.customInstruction
      ? [
          `Bạn là biên tập viên văn chương và học thuật tinh tế. Hãy biến đổi từng khối văn bản sau theo đúng yêu cầu: "${options.customInstruction}" bằng lời văn giàu nhịp điệu, tự nhiên, sâu sắc và trung thực với ý tác giả.`,
          `Ngôn ngữ đầu ra: ${options.targetLang}.`,
          'BẮT BUỘC trả về duy nhất JSON hợp lệ có dạng {"blocks":[{"i":0,"s":"..."}, ...]}:',
          '- Giữ chính xác số lượng khối và chỉ số `i` từ 0 đến N-1.',
          '- Với khối `t: "verse"` hoặc `t: "table"`, giữ nguyên dấu xuống dòng `\\n` giữa các dòng/hàng.',
          '- Không thêm lời giải thích ngoài JSON.',
        ].join('\n')
      : [
          `Bạn là dịch giả văn học và học thuật bậc thầy. Hãy chuyển ngữ toàn bộ các khối văn bản sau sang "${options.targetLang}" thật tự nhiên, uyển chuyển, giàu cảm xúc và nhạc điệu như ấn phẩm xuất bản thực thụ — tránh lối dịch word-by-word khô cứng.`,
          '- Giữ trọn giọng điệu tác giả, phép ẩn dụ, thành ngữ, sắc thái đối thoại, cách xưng hô và sự nhất quán tên riêng/thuật ngữ với trang trước.',
          'BẮT BUỘC trả về duy nhất JSON hợp lệ theo định dạng {"blocks":[{"i":0,"s":"bản dịch"}, ...]}:',
          '- Giữ đúng số lượng phần tử và đúng chỉ số `i` (0..N-1), không gộp hay bỏ sót bất kỳ khối nào.',
          '- Giữ đúng sắc thái theo loại khối `t` (`heading`, `paragraph`, `quote`, `verse`, `list`, `caption`, `table`).',
          '- Với `verse` (thơ) hoặc `table` (bảng), giữ nguyên dấu xuống dòng `\\n` giữa từng dòng.',
          '- Không thêm ghi chú, lời chào hay markdown thừa ngoài JSON.',
        ].join('\n')

    const userPrompt = [
      `Sách: "${options.bookTitle}" — Trang ${options.pageNumber}`,
      options.prevContext
        ? `Ngữ cảnh cuối trang trước (chỉ để giữ mạch dịch & xưng hô nhất quán, KHÔNG dịch lại):\n"""${options.prevContext.slice(-260)}"""`
        : '',
      `Các khối cần xử lý (${payload.length} khối):`,
      JSON.stringify({ blocks: payload }),
    ]
      .filter(Boolean)
      .join('\n\n')

    const response = await chatCompletion(
      config,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      {
        stream: false,
        jsonMode: true,
        maxTokens: config.maxTokens || 65536,
        temperature: Math.min(config.temperature ?? 0.95, 0.92),
        topP: config.topP ?? 0.96,
        signal: options.signal,
      },
    )

    const parsedBlocks = parseTranslatedBlocksResponse(response.content, batch)
    translatedAll.push(...parsedBlocks)
  }

  return translatedAll
}

/**
 * Vietnamese-aware text matching with exact source-index mapping.
 *
 * Solves three real-world PDF search headaches at once:
 *  1. Mixed NFC/NFD Unicode across PDF generators ("ề" vs "e" + U+0302 + U+0300).
 *  2. Multi-word queries wrapping across line breaks or multiple spaces.
 *  3. Typing unaccented queries on mobile ("nguyen nhat anh" -> "Nguyễn Nhật Ánh"),
 *     while preserving exact diacritic precision whenever the user types accents.
 */

const NON_ASCII = /[^\x20-\x7e]/
const COMBINING_MARKS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g
const ZERO_WIDTH = /[\u200b-\u200d\ufeff\u00ad]/g

export interface TextMatch {
  start: number
  length: number
}

export function hasVietnameseDiacritics(query: string) {
  return NON_ASCII.test(query.trim())
}

function foldChar(value: string, foldDiacritics: boolean) {
  let out = value.normalize('NFC').toLocaleLowerCase('vi')
  if (foldDiacritics) {
    out = out
      .normalize('NFD')
      .replace(COMBINING_MARKS, '')
      .replace(/đ/g, 'd')
  }
  return out
}

export function normalizeQuery(query: string, foldDiacritics: boolean) {
  const cleaned = query.replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return foldChar(cleaned, foldDiacritics)
}

interface NormalizedIndex {
  text: string
  /** Start offset in original string for each character of `text`. */
  starts: number[]
  /** Exclusive end offset in original string for each character of `text`. */
  ends: number[]
}

/**
 * Builds a whitespace-collapsed, NFC-composed (and optionally diacritic-folded)
 * view of `source` while keeping exact start/end indices back into `source`.
 */
export function buildNormalizedIndex(source: string, foldDiacritics: boolean): NormalizedIndex {
  let text = ''
  const starts: number[] = []
  const ends: number[] = []
  let prevSpace = false

  let i = 0
  while (i < source.length) {
    const code = source.charCodeAt(i)
    // Group a base code point together with any immediately following combining marks
    // so NFD sequences like "e" + U+0302 + U+0300 normalize as a single grapheme.
    let end = i + (code >= 0xd800 && code <= 0xdbff && i + 1 < source.length ? 2 : 1)
    while (end < source.length) {
      const nextCode = source.charCodeAt(end)
      const isCombining =
        (nextCode >= 0x0300 && nextCode <= 0x036f) ||
        (nextCode >= 0x1ab0 && nextCode <= 0x1aff) ||
        (nextCode >= 0x1dc0 && nextCode <= 0x1dff) ||
        (nextCode >= 0x20d0 && nextCode <= 0x20ff) ||
        (nextCode >= 0xfe20 && nextCode <= 0xfe2f)
      if (!isCombining) break
      end += 1
    }

    const cluster = source.slice(i, end)
    if (ZERO_WIDTH.test(cluster)) {
      ZERO_WIDTH.lastIndex = 0
      i = end
      continue
    }

    if (/^\s+$/.test(cluster)) {
      if (text.length > 0 && !prevSpace) {
        text += ' '
        starts.push(i)
        ends.push(end)
        prevSpace = true
      }
      i = end
      continue
    }

    const mapped = foldChar(cluster, foldDiacritics)
    if (mapped.length > 0) {
      prevSpace = false
      for (let k = 0; k < mapped.length; k += 1) {
        text += mapped[k]
        starts.push(i)
        ends.push(end)
      }
    }
    i = end
  }

  return { text, starts, ends }
}

/**
 * Finds all occurrences of `query` in `source` using smart Vietnamese matching:
 * - Accent-sensitive when `query` includes diacritics (e.g. "bêtô" matches "Bêtô").
 * - Accent-insensitive when `query` is plain ASCII (e.g. "beto" matches "Bêtô").
 * - Handles mixed NFC/NFD and multi-line whitespace wraps transparently.
 */
export function findVietnameseMatches(source: string, query: string, limit = 200): TextMatch[] {
  if (!source || !query.trim()) return []
  const fold = !hasVietnameseDiacritics(query)
  const needle = normalizeQuery(query, fold)
  if (!needle) return []

  const index = buildNormalizedIndex(source, fold)
  const matches: TextMatch[] = []
  let cursor = 0

  while (matches.length < limit) {
    const hit = index.text.indexOf(needle, cursor)
    if (hit === -1) break
    const hitEnd = hit + needle.length - 1
    const rawStart = index.starts[hit]
    const rawEnd = index.ends[hitEnd]
    if (rawStart !== undefined && rawEnd !== undefined && rawEnd > rawStart) {
      matches.push({ start: rawStart, length: rawEnd - rawStart })
    }
    cursor = hit + Math.max(1, needle.length)
  }

  return matches
}

import type { Book, Bookmark, Highlight } from '@/lib/types'
import { HIGHLIGHT_COLORS } from '@/lib/utils'
import { bookCategory } from '@/lib/formats'

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/plain;charset=utf-8',
) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

// JSON string escapes are valid in YAML double-quoted scalars, including newlines and backslashes.
const yamlString = (value: string) => JSON.stringify(value)
  .replace(/[\u0085\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

const normalizeLines = (value: string) => value.replace(/\r\n?/g, '\n')
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim()

// These fields are plain text. Leave ordinary inline punctuation readable;
// Preserve ordinary '!', '-', and '.', while escaping block markers and inline syntax.
function escapeMarkdown(value: string) {
  return value
    .replace(/[\\`*_{}[\]<>#|~]/g, '\\$&')
    .replace(/&(?=#[0-9]+;|#[xX][0-9a-fA-F]+;|[a-zA-Z][a-zA-Z0-9]*;)/g, '\\&')
    .replace(/={2,}/g, (run) => run.replace(/=/g, '\\='))
    .replace(/^([0-9]{1,9})([.)])(?=[ \t]|$)/, '$1\\$2')
    .replace(/^[+=-](?=[ \t=-]|$)/, '\\$&')
}

function quoteMarkdown(value: string): string[] {
  return normalizeLines(value).split('\n').map((line) => {
    if (!line.trim()) return '>'
    // A literal run of indentation would become a code block inside a quote.
    const indent = line.match(/^[ \t]+/)?.[0] ?? ''
    const encodedIndent = indent.replace(/ /g, '&#32;').replace(/\t/g, '&#9;')
    return `> ${encodedIndent}${escapeMarkdown(line.slice(indent.length))}`
  })
}

/** Keep Vietnamese and whole emoji in Markdown filenames, without changing image exports. */
export function notesMarkdownFilename(title: string): string {
  const portable = oneLine(Array.from(title.normalize('NFC'), (char) => {
    const code = char.charCodeAt(0)
    return code < 32 || code === 127 || /[\\/:*?"<>|]/.test(char) ? ' ' : char
  }).join(''))
  const segments = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter().segment(portable), ({ segment }) => segment)
    : Array.from(portable)
  let stem = ''
  let length = 0
  for (const segment of segments) {
    length += Array.from(segment).length
    if (length > 60) break
    stem += segment
  }
  return `${stem.replace(/[. ]+$/g, '') || 'lumen'}-notes.md`
}

export function slugifyFilename(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 60) || 'lumen-notes'
  )
}

/**
 * Generates Obsidian / Notion / Readwise compatible Markdown with YAML frontmatter & callouts.
 */
export function exportBookNotesMarkdown(
  book: Book,
  highlights: readonly Highlight[],
  bookmarks: readonly Bookmark[],
  locator: 'page' | 'section' = bookCategory(book) === 'ebook' ? 'section' : 'page',
): string {
  const exportedIso = new Date().toISOString()
  const tags = ['lumen-ebook', ...book.tags].map((tag) => `  - ${yamlString(tag)}`).join('\n')
  const locatorLabel = locator === 'section' ? 'Phần' : 'Trang'

  const lines: string[] = [
    '---',
    `title: ${yamlString(book.title)}`,
    `author: ${yamlString(book.author)}`,
    `format: "${book.format ?? 'pdf'}"`,
    `progress: ${Math.round((book.progress.percent ?? 0) * 100)}%`,
    `exported: "${exportedIso}"`,
    'tags:',
    tags,
    '---',
    '',
    `# ${escapeMarkdown(oneLine(book.title))}`,
    '',
    `> **Tác giả:** ${escapeMarkdown(oneLine(book.author))} · **Tiến độ:** ${Math.round((book.progress.percent ?? 0) * 100)}%`,
    '',
  ]

  if (highlights.length > 0) {
    lines.push(`## Trích dẫn & Ghi chú (${highlights.length})`, '')
    const sorted = [...highlights].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
    for (const hl of sorted) {
      const colorLabel = HIGHLIGHT_COLORS[hl.color]?.label ?? hl.color
      const loc = `${locatorLabel} ${hl.page}`
      lines.push(`> [!quote] ${loc} · ${colorLabel}`)
      for (const line of quoteMarkdown(hl.text)) lines.push(line)
      lines.push('')
      if (hl.note.trim()) {
        lines.push('**Ghi chú:**', '')
        for (const line of quoteMarkdown(hl.note)) lines.push(line)
        lines.push('')
      }
      lines.push('---', '')
    }
  }

  if (bookmarks.length > 0) {
    lines.push(`## Dấu trang (${bookmarks.length})`, '')
    const sortedBm = [...bookmarks].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
    for (const bm of sortedBm) {
      lines.push(`- **${locatorLabel} ${bm.page}:** ${escapeMarkdown(oneLine(bm.label) || 'Dấu trang')}`)
    }
    lines.push('')
  }

  if (highlights.length === 0 && bookmarks.length === 0) {
    lines.push('*Cuốn sách này chưa có highlight hoặc dấu trang nào.*', '')
  }

  return lines.join('\n')
}

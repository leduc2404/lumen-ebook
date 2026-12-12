import type { Highlight } from './types'

type ExportHighlight = Pick<Highlight, 'page' | 'text' | 'note' | 'createdAt'>

const normalizeLines = (value: string) => value.replace(/\r\n?/g, '\n')
const asOneLine = (value: string) => normalizeLines(value).replace(/\s+/g, ' ').trim()

// The reader stores these values as plain text, not Markdown. Escape them before adding structure.
const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}[\]<>#+.!|~=-]/g, '\\$&')
const quote = (value: string) => normalizeLines(value).split('\n')
  .map((line) => line ? `> ${escapeMarkdown(line)}` : '>')
  .join('\n')

export function buildNotesMarkdown(
  bookTitle: string,
  bookAuthor: string,
  highlights: readonly ExportHighlight[],
  locator: 'page' | 'section' = 'page',
) {
  const ordered = [...highlights].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)
  const lines = [
    `# Ghi chú & Highlight — ${escapeMarkdown(asOneLine(bookTitle))}`,
    '',
    `> **Tác giả:** ${escapeMarkdown(asOneLine(bookAuthor))}`,
    `> **Số đoạn đã lưu:** ${ordered.length}`,
  ]

  for (const item of ordered) {
    lines.push('', '---', '', `### ${locator === 'section' ? 'Phần' : 'Trang'} ${item.page}`, '', quote(item.text))
    if (item.note.trim()) {
      lines.push('', '**Ghi chú:**', '', quote(item.note))
    }
  }
  return lines.join('\n') + '\n'
}

export function notesMarkdownFilename(title: string) {
  const portable = Array.from(title.normalize('NFC'), (char) => {
    const code = char.charCodeAt(0)
    return code < 32 || code === 127 || /[\\/:*?"<>|]/.test(char) ? ' ' : char
  }).join('')
  const safe = asOneLine(portable)
  const stem = Array.from(safe).slice(0, 48).join('').replace(/[. ]+$/g, '')
  return `${stem || 'Lumen'} - Ghi chu.md`
}

export function downloadNotesMarkdown(
  title: string,
  author: string,
  highlights: readonly ExportHighlight[],
  locator: 'page' | 'section' = 'page',
) {
  const content = buildNotesMarkdown(title, author, highlights, locator)
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = notesMarkdownFilename(title)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

import { useState, type ReactNode } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { cn, copyText } from '@/lib/utils'

interface AiMarkdownProps {
  text: string
  numPages?: number
  onJumpPage?: (page: number) => void
  className?: string
}

const INLINE_SOURCE =
  '(\\*\\*\\*[^*\\n]+\\*\\*\\*|\\*\\*[^*\\n]+\\*\\*|~~[^~\\n]+~~|\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)|`?\\[?(?:Trang|Page|Tr\\.)\\s*(\\d{1,5})(?:\\s*[-–—]\\s*(\\d{1,5}))?\\]?`?|`[^`\\n]+`|\\*[^*\\n]+\\*)'

function renderInline(
  line: string,
  numPages: number | undefined,
  onJumpPage: ((page: number) => void) | undefined,
  keyPrefix: string,
  depth = 0,
): ReactNode[] {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  let matchIndex = 0

  const pattern = new RegExp(INLINE_SOURCE, 'gi')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index))
    }
    const token = match[0]
    const linkLabel = match[2]
    const linkHref = match[3]
    const pageStartStr = match[4]
    const pageEndStr = match[5]

    if (linkLabel && linkHref) {
      nodes.push(
        <a
          key={`${keyPrefix}-a-${matchIndex}`}
          href={linkHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-accent-text underline decoration-accent/40 underline-offset-2 transition-colors hover:decoration-accent"
        >
          {linkLabel}
          <ExternalLink size={10} className="shrink-0 opacity-75" />
        </a>,
      )
    } else if (pageStartStr && onJumpPage) {
      const page = Number.parseInt(pageStartStr, 10)
      if (Number.isFinite(page) && page >= 1 && (!numPages || page <= numPages)) {
        const label = pageEndStr ? `Trang ${page}–${pageEndStr}` : `Trang ${page}`
        nodes.push(
          <button
            key={`${keyPrefix}-p-${matchIndex}`}
            type="button"
            onClick={() => onJumpPage(page)}
            className="mx-0.5 inline-flex items-center rounded-md border border-accent/20 bg-accent-soft px-1.5 py-px align-baseline text-[10.5px] font-semibold text-accent-text transition-all hover:border-accent hover:bg-accent hover:text-white"
          >
            {label}
          </button>,
        )
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith('***') && token.endsWith('***')) {
      const inner = token.slice(3, -3)
      nodes.push(
        <strong key={`${keyPrefix}-bi-${matchIndex}`} className="font-semibold italic">
          {depth < 2
            ? renderInline(inner, numPages, onJumpPage, `${keyPrefix}-bi-${matchIndex}`, depth + 1)
            : inner}
        </strong>,
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2)
      nodes.push(
        <strong key={`${keyPrefix}-b-${matchIndex}`} className="font-semibold">
          {depth < 2
            ? renderInline(inner, numPages, onJumpPage, `${keyPrefix}-b-${matchIndex}`, depth + 1)
            : inner}
        </strong>,
      )
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      const inner = token.slice(2, -2)
      nodes.push(
        <del key={`${keyPrefix}-s-${matchIndex}`} className="opacity-65">
          {depth < 2
            ? renderInline(inner, numPages, onJumpPage, `${keyPrefix}-s-${matchIndex}`, depth + 1)
            : inner}
        </del>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${matchIndex}`}
          className="rounded-md border border-[var(--reader-line,var(--line))] bg-[var(--reader-hover,var(--surface-2))] px-1.5 py-0.5 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const inner = token.slice(1, -1)
      nodes.push(
        <em key={`${keyPrefix}-i-${matchIndex}`} className="italic">
          {depth < 2
            ? renderInline(inner, numPages, onJumpPage, `${keyPrefix}-i-${matchIndex}`, depth + 1)
            : inner}
        </em>,
      )
    } else {
      nodes.push(token)
    }

    lastIndex = match.index + token.length
    matchIndex += 1
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex))
  }
  return nodes
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const handleCopy = async () => {
    const ok = await copyText(code)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-[var(--reader-line,var(--line))] bg-[var(--reader-hover,var(--surface-2))]">
      <div className="flex items-center justify-between border-b border-[var(--reader-line,var(--line))] px-3 py-1.5 text-[10px]">
        <span className="font-mono font-semibold uppercase tracking-wider opacity-65">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium opacity-75 transition-opacity hover:opacity-100"
        >
          {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
          {copied ? 'Đã chép' : 'Sao chép'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  const cells = splitTableRow(trimmed)
  return cells.length >= 2 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))
}

function parseTableAlign(line: string): ('left' | 'center' | 'right')[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    return 'left'
  })
}

const HR_PATTERN = /^\s*(?:---+|\*\*\*+|___+)\s*$/
const HEADING_PATTERN = /^(#{1,4})\s+(.+)$/
const LIST_PATTERN = /^(\s*)(?:([-*•+])|(\d+[.)]))\s+(.*)$/

export function AiMarkdown({ text, numPages, onJumpPage, className }: AiMarkdownProps) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // 1. Fenced code block
    const fenceStart = line.trimStart().match(/^```([\w.+-]*)/)
    if (fenceStart) {
      const lang = fenceStart[1] || ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(<CodeBlock key={`code-${i}`} lang={lang} code={codeLines.join('\n')} />)
      continue
    }

    // 2. Blank line
    if (!line.trim()) {
      i += 1
      continue
    }

    // 3. Horizontal rule
    if (HR_PATTERN.test(line)) {
      blocks.push(
        <hr
          key={`hr-${i}`}
          className="my-3.5 border-0 border-t border-[var(--reader-line,var(--line))]"
        />,
      )
      i += 1
      continue
    }

    // 4. Headings (H1..H4)
    const headingMatch = line.match(HEADING_PATTERN)
    if (headingMatch) {
      const level = headingMatch[1].length
      const styles = [
        'mt-4 mb-1.5 font-display text-[16px] font-semibold leading-snug tracking-[-0.015em]',
        'mt-3.5 mb-1.5 font-display text-[14.5px] font-semibold leading-snug tracking-[-0.01em] border-b border-[var(--reader-line,var(--line))] pb-1',
        'mt-3 mb-1 text-[13.5px] font-semibold leading-snug',
        'mt-2.5 mb-1 text-[12.5px] font-semibold uppercase tracking-[0.06em] opacity-80',
      ]
      blocks.push(
        <p key={`h-${i}`} className={cn(styles[level - 1], 'first:mt-0')}>
          {renderInline(headingMatch[2], numPages, onJumpPage, `h-${i}`)}
        </p>,
      )
      i += 1
      continue
    }

    // 5. GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(line)
      const aligns = parseTableAlign(lines[i + 1])
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-2.5 overflow-x-auto rounded-xl border border-[var(--reader-line,var(--line))]"
        >
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead>
              <tr className="border-b border-[var(--reader-line,var(--line))] bg-[var(--reader-hover,var(--surface-2))]">
                {headerCells.map((cell, colIdx) => (
                  <th
                    key={colIdx}
                    style={{ textAlign: aligns[colIdx] ?? 'left' }}
                    className="px-2.5 py-2 font-semibold"
                  >
                    {renderInline(cell, numPages, onJumpPage, `th-${i}-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--reader-line,var(--line))]">
              {rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="even:bg-[var(--reader-hover,var(--surface-2))]/45">
                  {headerCells.map((_, colIdx) => (
                    <td
                      key={colIdx}
                      style={{ textAlign: aligns[colIdx] ?? 'left' }}
                      className="px-2.5 py-2 align-top leading-relaxed"
                    >
                      {renderInline(row[colIdx] ?? '', numPages, onJumpPage, `td-${i}-${rowIdx}-${colIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // 6. Editorial Blockquote
    if (line.trimStart().startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push(
        <blockquote
          key={`q-${i}`}
          className="my-2.5 rounded-r-xl border-l-[3px] border-accent/60 bg-accent-soft/45 px-3.5 py-2.5 font-serif text-[12.5px] italic leading-relaxed"
        >
          {quoteLines.map((qLine, qIdx) => (
            <p key={qIdx} className={qIdx > 0 ? 'mt-1.5' : undefined}>
              {renderInline(qLine, numPages, onJumpPage, `q-${i}-${qIdx}`)}
            </p>
          ))}
        </blockquote>,
      )
      continue
    }

    // 7. Bullet, numbered & task lists (supporting indentation levels)
    const firstListMatch = line.match(LIST_PATTERN)
    if (firstListMatch) {
      const ordered = Boolean(firstListMatch[3])
      const items: { indent: number; text: string; checked?: boolean }[] = []
      while (i < lines.length) {
        const m = lines[i].match(LIST_PATTERN)
        if (!m) break
        const indent = Math.min(2, Math.floor((m[1]?.length ?? 0) / 2))
        let content = m[4] ?? ''
        let checked: boolean | undefined
        const taskMatch = content.match(/^\[([ xX])\]\s+([\s\S]*)$/)
        if (taskMatch) {
          checked = taskMatch[1].toLowerCase() === 'x'
          content = taskMatch[2]
        }
        items.push({ indent, text: content, checked })
        i += 1
      }
      const ListTag = ordered ? 'ol' : 'ul'
      blocks.push(
        <ListTag
          key={`list-${i}`}
          className={cn(
            'my-2 space-y-1.5',
            ordered ? 'list-decimal pl-5' : 'pl-0',
          )}
        >
          {items.map((item, idx) => (
            <li
              key={idx}
              style={{ marginLeft: item.indent * 14 }}
              className={cn(
                'leading-[1.68]',
                !ordered && 'flex items-start gap-2 list-none',
              )}
            >
              {!ordered &&
                (item.checked !== undefined ? (
                  <span
                    className={cn(
                      'mt-[4px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px]',
                      item.checked
                        ? 'border-accent bg-accent text-white'
                        : 'border-[var(--reader-line,var(--line))]',
                    )}
                    aria-hidden="true"
                  >
                    {item.checked && <Check size={9} strokeWidth={3} />}
                  </span>
                ) : (
                  <span
                    className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent/70"
                    aria-hidden="true"
                  />
                ))}
              <span className="min-w-0 flex-1">
                {renderInline(item.text, numPages, onJumpPage, `li-${i}-${idx}`)}
              </span>
            </li>
          ))}
        </ListTag>,
      )
      continue
    }

    // 8. Normal paragraph
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith('```') &&
      !lines[i].trimStart().startsWith('>') &&
      !HR_PATTERN.test(lines[i]) &&
      !HEADING_PATTERN.test(lines[i]) &&
      !LIST_PATTERN.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    blocks.push(
      <p key={`p-${i}`} className="my-2 leading-[1.7] first:mt-0 last:mb-0">
        {renderInline(paraLines.join(' '), numPages, onJumpPage, `p-${i}`)}
      </p>,
    )
  }

  return <div className={cn('ai-prose text-[12.5px] leading-[1.7]', className)}>{blocks}</div>
}

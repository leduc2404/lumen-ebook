import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Resolve Lumen's Vite aliases when exercising the real exporter with node:test.
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(
      specifier.startsWith('@/') ? new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href : specifier,
      context,
    )
  },
})
const { exportBookNotesMarkdown, notesMarkdownFilename, slugifyFilename } = await import('../src/lib/exportNotes.ts')
hook.deregister()

const pdf = { title: 'Sách', author: 'Lê Đức', fileName: 'book.pdf', progress: { percent: 0.42 }, tags: [] }
const hl = (values = {}) => ({ page: 1, text: 'Trích đoạn', note: '', color: 'amber', createdAt: 1, ...values })
const bm = (values = {}) => ({ page: 1, label: 'Xem lại', createdAt: 1, ...values })

test('round-trips YAML string fields without changing the frontmatter layout', () => {
  const book = {
    ...pdf,
    title: 'Chương "Một"\\thư mục\r\nDòng hai',
    author: 'Lê\nĐức',
    tags: ['dấu "trang"', 'A\\B', 'dòng\nmới'],
  }
  const md = exportBookNotesMarkdown(book, [], [])
  const yaml = md.split('\n---\n')[0]
  for (const key of ['title', 'author']) {
    const line = yaml.split('\n').find((line) => line.startsWith(key + ': '))
    assert.equal(JSON.parse(line.slice(key.length + 2)), book[key])
  }
  assert.deepEqual([...yaml.matchAll(/^  - (.*)$/gm)].map((m) => JSON.parse(m[1])), ['lumen-ebook', ...book.tags])
  assert.match(yaml, /^format: "pdf"$/m)
  assert.match(yaml, /^progress: 42%$/m)
  assert.match(yaml, /^exported: "\d{4}-\d\d-\d\dT.*Z"$/m)
  assert.ok(md.includes('# Chương "Một"\\\\thư mục Dòng hai'))
  assert.ok(md.includes('> **Tác giả:** Lê Đức · **Tiến độ:** 42%'))
})

test('keeps the quote callout and its multiline first, blank and indented lines', () => {
  const md = exportBookNotesMarkdown(pdf, [
    hl({text: 'Dòng đầu\r\n\r\n    # Gợi ý\r\t1) Đọc thêm', note: '  - Nhớ\n\n[ví dụ](đọc-thêm)'}),
  ], [])
  assert.match(md, /^> \[!quote\] Trang 1 · .+$/m)
  assert.ok(md.includes('> Dòng đầu\n>\n> &#32;&#32;&#32;&#32;\\# Gợi ý\n> &#9;1\\) Đọc thêm'))
  assert.ok(md.includes('**Ghi chú:**\n\n> &#32;&#32;\\- Nhớ\n>\n> \\[ví dụ\\](đọc-thêm)'))
  assert.doesNotMatch(md, /\r/)
})

test('escapes structural punctuation without changing ordinary inline punctuation', () => {
  const sentence = 'Xin chào! 2026-12-19. x = 2. C++ & sách.'
  const md = exportBookNotesMarkdown(pdf, [
    hl({text: sentence + '\n12. mục\n3) mục\n---\n===\n+ mục\n[!quote] &amp; ==nhấn=='}),
  ], [])
  assert.ok(md.includes('> ' + sentence + '\n'))
  assert.ok(md.includes('> 12\\. mục\n> 3\\) mục\n> \\---\n> \\=\\=\\=\n> \\+ mục'))
  assert.ok(md.includes('> \\[!quote\\] \\&amp; \\=\\=nhấn\\=\\='))
})

test('uses section locators for reflowable books in both highlights and bookmarks', () => {
  const ebook = { ...pdf, format: 'epub', fileName: 'book.epub' }
  const md = exportBookNotesMarkdown(ebook, [hl({page: 3})], [bm({page: 2})])
  assert.match(md, /^> \[!quote\] Phần 3 · .+$/m)
  assert.match(md, /^- \*\*Phần 2:\*\* Xem lại$/m)
  const override = exportBookNotesMarkdown(ebook, [hl()], [bm()], 'page')
  assert.match(override, /^> \[!quote\] Trang 1 · .+$/m)
  assert.match(override, /^- \*\*Trang 1:\*\* Xem lại$/m)
  const comic = exportBookNotesMarkdown({ ...pdf, format: 'cbz', fileName: 'book.cbz' }, [], [bm()])
  assert.match(comic, /^- \*\*Trang 1:\*\* Xem lại$/m)
})

test('sorts without mutating highlights or bookmarks and retains same-page order', () => {
  const highlights = Object.freeze([hl({page: 2, text: 'ba'}), hl({text: 'hai', createdAt: 2}), hl({text: 'một'})])
  const bookmarks = Object.freeze([bm({page: 5, label: 'sau'}), bm({label: 'hai', createdAt: 2}), bm({label: 'một'})])
  const md = exportBookNotesMarkdown(pdf, highlights, bookmarks)
  assert.deepEqual([...md.matchAll(/^> (một|hai|ba)$/gm)].map((m) => m[1]), ['một', 'hai', 'ba'])
  assert.deepEqual([...md.matchAll(/^- \*\*Trang \d+:\*\* (.*)$/gm)].map((m) => m[1]), ['một', 'hai', 'sau'])
  assert.deepEqual(highlights.map((h) => h.text), ['ba', 'hai', 'một'])
  assert.deepEqual(bookmarks.map((b) => b.label), ['sau', 'hai', 'một'])
})

test('retains bookmark-only and empty exports without inventing a highlight', () => {
  const markdown = exportBookNotesMarkdown(pdf, [], [bm({label: ''}), bm({page: 2, label: '[đọc]\n# mai'})])
  assert.match(markdown, /^## Dấu trang \(2\)$/m)
  assert.ok(markdown.includes('- **Trang 1:** Dấu trang\n- **Trang 2:** \\[đọc\\] \\# mai'))
  assert.doesNotMatch(markdown, /Trích dẫn|chưa có highlight/)
  assert.match(exportBookNotesMarkdown(pdf, [], []), /chưa có highlight/)
  assert.doesNotMatch(exportBookNotesMarkdown(pdf, [hl({note: ' \r\n\t'})], []), /\*\*Ghi chú:/)
})

test('gives Markdown a portable Unicode filename and leaves the image slug unchanged', () => {
  assert.equal(typeof notesMarkdownFilename, 'function')
  assert.equal(notesMarkdownFilename('  Sá/ch: #1...  '), 'Sá ch #1-notes.md')
  assert.equal(notesMarkdownFilename('/??<>\u0000...'), 'lumen-notes.md')
  assert.equal(notesMarkdownFilename('a'.repeat(59) + '📚tail'), 'a'.repeat(59) + '📚-notes.md')
  assert.equal(notesMarkdownFilename('a'.repeat(58) + '👩‍🔬tail'), 'a'.repeat(58) + '-notes.md')
  assert.equal(slugifyFilename('Sách #1'), 'sach-1')
})

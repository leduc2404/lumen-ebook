import { Util, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'

/**
 * Geometry-first reconstruction of a PDF page, upgraded with the two signals
 * pdf.js exposes but most readers ignore:
 *
 *  - marked content (`includeMarkedContent`) lets us drop content the author
 *    tagged as `/Artifact` — running headers, footers, page numbers, banners.
 *  - the structure tree (`getStructTree`) maps each MCID to a semantic role
 *    (P, H1, LI, TD…), which is far more reliable than guessing from typography.
 *
 * All run coordinates are projected through `viewport.transform`, so rotated
 * pages (/Rotate 90/180/270) and non-zero CropBox origins produce accurate
 * visual geometry automatically.
 */

export type TextRole =
  | 'paragraph'
  | 'heading'
  | 'list'
  | 'table'
  | 'caption'
  | 'quote'
  | 'figure'
  | null

export interface TextRun {
  text: string
  /** Left edge in visual page units (0..pageWidth). */
  x: number
  /** Baseline in visual page units (0 = visual bottom, grows upwards). */
  y: number
  width: number
  size: number
  dir: string
  role: TextRole
  level: number
  artifact: boolean
}

export interface TextLine {
  text: string
  x: number
  right: number
  /** Baseline, grows upwards. */
  y: number
  /** Approximate visual top edge. */
  top: number
  /** Approximate visual bottom edge. */
  bottom: number
  size: number
  words: number
  /** Approximate number of table cells, derived from wide intra-line gaps. */
  cells: number
  role: TextRole
  level: number
  artifact: boolean
  /** True when the line opens a paragraph under a decorative initial. */
  dropCap?: boolean
}

export interface PageLayout {
  lines: TextLine[]
  /** Median font size of body text, weighted by character count. */
  bodySize: number
  pageWidth: number
  pageHeight: number
  /** True when at least one run carried a semantic role. */
  structured: boolean
}

interface RoleInfo {
  role: TextRole
  level: number
  artifact: boolean
}

interface MarkedFrame {
  role: TextRole
  level: number
  artifact: boolean
  hasRole: boolean
}

const EMPTY_LAYOUT: PageLayout = {
  lines: [],
  bodySize: 10,
  pageWidth: 595,
  pageHeight: 842,
  structured: false,
}

// pdf.js treats a horizontal gap below this fraction of the font size as
// tracking rather than a word space (see SPACE_IN_FLOW_MIN_FACTOR upstream).
const SPACE_FACTOR = 0.102

const LIGATURES: Record<string, string> = {
  '\ufb00': 'ff',
  '\ufb01': 'fi',
  '\ufb02': 'fl',
  '\ufb03': 'ffi',
  '\ufb04': 'ffl',
  '\ufb05': 'st',
  '\ufb06': 'st',
}

const LIGATURE_RE = /[\ufb00-\ufb06]/g

function expandLigatures(value: string) {
  return LIGATURE_RE.test(value) ? value.replace(LIGATURE_RE, (ch) => LIGATURES[ch] ?? ch) : value
}

const HEADING_ROLES: Record<string, number> = {
  H: 1,
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
  TITLE: 1,
  SUB: 2,
}

const ROLE_MAP: Record<string, TextRole> = {
  P: 'paragraph',
  DIV: 'paragraph',
  SECT: 'paragraph',
  PART: 'paragraph',
  ART: 'paragraph',
  ARTICLE: 'paragraph',
  NONSTRUCT: 'paragraph',
  PRIVATE: 'paragraph',
  NOTE: 'paragraph',
  BLOCKQUOTE: 'quote',
  QUOTE: 'quote',
  CAPTION: 'caption',
  L: 'list',
  LI: 'list',
  LBODY: 'list',
  LBL: 'list',
  TABLE: 'table',
  TR: 'table',
  TD: 'table',
  TH: 'table',
  THEAD: 'table',
  TBODY: 'table',
  TFOOT: 'table',
  FIGURE: 'figure',
  FORMULA: 'figure',
  FORM: 'figure',
}

function roleInfo(tag: string | null | undefined): RoleInfo | null {
  if (!tag) return null
  const key = tag.toUpperCase()
  if (key === 'ARTIFACT') return { role: null, level: 0, artifact: true }
  const heading = HEADING_ROLES[key]
  if (heading !== undefined) return { role: 'heading', level: heading, artifact: false }
  const role = ROLE_MAP[key]
  if (role === undefined) return null
  return { role, level: 0, artifact: false }
}

interface StructNodeLike {
  role?: string
  children?: unknown[]
}

function collectStructRoles(
  node: StructNodeLike,
  inherited: RoleInfo | null,
  out: Map<string, RoleInfo>,
) {
  const own = roleInfo(node.role) ?? inherited
  for (const child of node.children ?? []) {
    if (!child || typeof child !== 'object') continue
    const record = child as { type?: string; id?: string; role?: string; children?: unknown[] }
    if (record.type === 'content') {
      if (record.id && own) out.set(record.id, own)
      continue
    }
    if (record.role) collectStructRoles(record, own, out)
  }
}

export function countWords(text: string) {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function medianSize(lines: TextLine[]) {
  const samples: number[] = []
  for (const line of lines) {
    const weight = Math.min(120, Math.max(1, line.text.length))
    for (let index = 0; index < weight; index += 1) samples.push(line.size)
  }
  if (samples.length === 0) return 10
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length * 0.5)]
}

interface RawRun extends TextRun {
  order: number
}

interface BaselineGroup {
  y: number
  size: number
  runs: RawRun[]
}

const COMBINING = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/

/** Spacing accents some generators emit instead of the combining ones. */
const SPACING_MARKS: Record<string, string> = {
  '\u0060': '\u0300',
  '\u00a8': '\u0308',
  '\u00af': '\u0304',
  '\u00b4': '\u0301',
  '\u00b8': '\u0327',
  '\u02c6': '\u0302',
  '\u02c7': '\u030c',
  '\u02c9': '\u0304',
  '\u02ca': '\u0301',
  '\u02cb': '\u0300',
  '\u02d8': '\u0306',
  '\u02d9': '\u0307',
  '\u02da': '\u030a',
  '\u02dc': '\u0303',
  '\u02dd': '\u030b',
}

const MARK_CHARS = '\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f'
const MARKS_ONLY = new RegExp(
  `^[${MARK_CHARS}\\u0060\\u00a8\\u00af\\u00b4\\u00b8\\u02c6\\u02c7\\u02c9\\u02ca\\u02cb\\u02d8\\u02d9\\u02da\\u02dc\\u02dd]+$`,
)

/** A run that carries nothing but diacritics, in either Unicode form. */
function isMarkRun(text: string) {
  const trimmed = text.trim()
  return trimmed.length > 0 && MARKS_ONLY.test(trimmed)
}

function toCombining(text: string) {
  let out = ''
  for (const char of text) {
    if (/\s/.test(char)) continue
    out += SPACING_MARKS[char] ?? char
  }
  return out
}

/**
 * Vietnamese books are often set with every accent as its own zero-advance
 * glyph drawn over the vowel cell. Left alone those glyphs break the line into
 * pieces that look like separate words, so each mark is folded back into the
 * letter it decorates before any geometry runs.
 */
function attachDiacritics(runs: RawRun[]): RawRun[] {
  const ordered = [...runs].sort((a, b) => a.order - b.order)
  const out: RawRun[] = []

  for (const run of ordered) {
    if (isMarkRun(run.text)) {
      const previous = out[out.length - 1]
      const marks = toCombining(run.text)
      if (
        previous &&
        marks &&
        Math.abs(run.y - previous.y) <= Math.max(previous.size, run.size) * 0.8 &&
        run.x <= previous.x + previous.width + previous.size
      ) {
        previous.text += marks
        continue
      }
    }
    out.push(run)
  }

  return out
}

function medianRunSize(runs: RawRun[]) {
  const samples: number[] = []
  for (const run of runs) {
    const weight = Math.min(120, Math.max(1, run.text.length))
    for (let index = 0; index < weight; index += 1) samples.push(run.size)
  }
  if (samples.length === 0) return 10
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length * 0.5)]
}

function groupByBaseline(runs: RawRun[]): BaselineGroup[] {
  const ordered = [...runs].sort((a, b) => b.y - a.y || a.order - b.order)
  const body = medianRunSize(runs)
  const groups: BaselineGroup[] = []
  let current: BaselineGroup | null = null

  for (const run of ordered) {
    const tolerance = Math.max(1.2, (current ? Math.max(current.size, run.size) : run.size) * 0.42)
    // A drop cap shares no baseline with the body. Letting it join would widen
    // the tolerance enough to swallow the first line of its own paragraph.
    const display = run.size > body * 1.5 && run.text.trim().length <= 3
    const groupIsDisplay = current !== null && current.size > body * 1.5
    if (current && !display && !groupIsDisplay && Math.abs(run.y - current.y) <= tolerance) {
      current.runs.push(run)
      current.size = Math.max(current.size, run.size)
      continue
    }
    if (current) groups.push(current)
    current = { y: run.y, size: run.size, runs: [run] }
  }
  if (current) groups.push(current)
  return groups
}

/** How many gaps inside the group are wide enough to separate table cells. */
function wideGapCount(runs: RawRun[]) {
  const sorted = [...runs].sort((a, b) => a.x - b.x)
  let previousRight = Number.NEGATIVE_INFINITY
  let count = 0
  for (const run of sorted) {
    const gap = run.x - previousRight
    if (Number.isFinite(gap) && gap > run.size * 1.5) count += 1
    previousRight = Math.max(previousRight, run.x + run.width)
  }
  return count
}

const NUMERIC_RUN = /^[-–—\s|]*\d{1,4}[-–—\s|]*$/

/** A column of bare numbers beside text is a table of contents, not a layout. */
function numericColumn(runs: RawRun[], from: number) {
  let total = 0
  let numeric = 0
  for (const run of runs) {
    if (run.x < from) continue
    const value = run.text.trim()
    if (!value) continue
    total += 1
    if (NUMERIC_RUN.test(value)) numeric += 1
  }
  return total > 0 && numeric / total >= 0.6
}

/**
 * Finds the vertical gutters of a multi-column page. A gutter is a position that
 * most baselines leave empty, and it holds still from line to line — unlike a
 * wide word space, which lands wherever the line happens to break.
 */
function findGutters(groups: BaselineGroup[]) {
  if (groups.length < 3) return []
  const gaps: { from: number; to: number; group: number }[] = []
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY

  for (let index = 0; index < groups.length; index += 1) {
    const sorted = [...groups[index].runs].sort((a, b) => a.x - b.x)
    let previousRight = Number.NEGATIVE_INFINITY
    for (const run of sorted) {
      minX = Math.min(minX, run.x)
      maxX = Math.max(maxX, run.x + run.width)
      const gap = run.x - previousRight
      if (Number.isFinite(gap) && gap >= Math.max(6, run.size * 1.5)) {
        gaps.push({ from: previousRight, to: run.x, group: index })
      }
      previousRight = Math.max(previousRight, run.x + run.width)
    }
  }
  if (gaps.length === 0) return []

  const allRuns = groups.flatMap((group) => group.runs)
  const support = Math.max(3, Math.ceil(groups.length * 0.5))
  const narrowest = (maxX - minX) * 0.2
  const candidates = new Set<number>()
  for (const gap of gaps) {
    candidates.add(Math.round(gap.from))
    candidates.add(Math.round(gap.to))
    candidates.add(Math.round((gap.from + gap.to) / 2))
  }

  const found: number[] = []
  for (const candidate of candidates) {
    if (candidate - minX < narrowest || maxX - candidate < narrowest) continue
    if (numericColumn(allRuns, candidate)) continue
    const voters = new Set<number>()
    for (const gap of gaps) {
      if (gap.from <= candidate && candidate <= gap.to) voters.add(gap.group)
    }
    if (voters.size >= support) found.push(candidate)
  }
  found.sort((a, b) => a - b)

  const gutters: number[] = []
  for (const candidate of found) {
    const last = gutters[gutters.length - 1]
    if (last !== undefined && candidate - last <= 14) {
      gutters[gutters.length - 1] = (last + candidate) / 2
    } else {
      gutters.push(candidate)
    }
  }
  return gutters
}

function splitAtGutters(runs: RawRun[], gutters: number[]): RawRun[][] {
  if (gutters.length === 0) return [runs]
  const sorted = [...runs].sort((a, b) => a.x - b.x)
  const segments: RawRun[][] = []
  let current: RawRun[] = []
  let previousRight = Number.NEGATIVE_INFINITY

  for (const run of sorted) {
    const crosses = gutters.some((gutter) => gutter >= previousRight && gutter <= run.x)
    if (current.length > 0 && crosses) {
      segments.push(current)
      current = []
    }
    current.push(run)
    previousRight = Math.max(previousRight, run.x + run.width)
  }
  if (current.length > 0) segments.push(current)
  return segments
}

/** Rebuilds a line from glyph runs, inserting only real word spaces. */
function buildLine(
  runs: RawRun[],
  y: number,
  size: number,
  rtl: boolean,
  cells: number,
): TextLine | null {
  const sorted = [...runs].sort((a, b) => (rtl ? b.x - a.x : a.x - b.x))
  const preserveGaps = cells >= 3

  let text = ''
  let previousRight = Number.NEGATIVE_INFINITY
  let previousSize = size

  for (const run of sorted) {
    const gap = rtl ? previousRight - run.x : run.x - previousRight
    const minSize = Math.min(run.size, previousSize)
    const threshold = minSize * SPACE_FACTOR
    const needsSpace =
      text.length > 0 &&
      Number.isFinite(gap) &&
      gap > threshold &&
      !/\s$/.test(text) &&
      !/^\s/.test(run.text) &&
      !COMBINING.test(run.text.charAt(0))
    if (needsSpace) {
      const wide = preserveGaps && gap > minSize * 1.5
      text += wide ? ' '.repeat(Math.min(14, Math.max(2, Math.round(gap / (minSize * 0.3))))) : ' '
    }
    text += run.text
    previousRight = rtl ? run.x : Math.max(previousRight, run.x + run.width)
    previousSize = run.size
  }

  const unified = expandLigatures(text).replace(/[\u00a0\u2007\u202f]/g, ' ')
  // Composing "e" + U+0302 + U+0300 into "\u1ec1" is what makes Vietnamese
  // searchable, copyable and comparable with what the user types.
  const composed = unified.normalize('NFC')
  const clean = preserveGaps
    ? composed.replace(/\t/g, ' ').trim()
    : composed.replace(/\s+/g, ' ').trim()
  if (!clean) return null

  // The line inherits the role that owns most of its characters.
  const tally = new Map<TextRole, number>()
  const levelTally = new Map<number, number>()
  for (const run of sorted) {
    if (!run.role) continue
    tally.set(run.role, (tally.get(run.role) ?? 0) + run.text.length)
    if (run.role === 'heading') {
      levelTally.set(run.level, (levelTally.get(run.level) ?? 0) + run.text.length)
    }
  }
  let role: TextRole = null
  let best = 0
  for (const [candidate, weight] of tally) {
    if (weight > best) {
      best = weight
      role = candidate
    }
  }
  let level = 0
  let levelBest = 0
  for (const [candidate, weight] of levelTally) {
    if (weight > levelBest) {
      levelBest = weight
      level = candidate
    }
  }

  return {
    text: clean,
    x: Math.min(...sorted.map((run) => run.x)),
    right: Math.max(...sorted.map((run) => run.x + run.width)),
    y,
    top: y + size * 0.78,
    bottom: y - size * 0.3,
    size,
    words: countWords(clean),
    cells,
    role,
    level,
    artifact: sorted.every((run) => run.artifact),
  }
}

/** Rebuilds lines from glyph runs, splitting them at column gutters. */
function assembleLines(runs: RawRun[]): TextLine[] {
  if (runs.length === 0) return []
  const groups = groupByBaseline(runs)
  const gutters = findGutters(groups)
  const lines: TextLine[] = []

  for (const group of groups) {
    const rtl = group.runs.filter((run) => run.dir === 'rtl').length > group.runs.length / 2
    const cells = wideGapCount(group.runs) + 1
    const segments = rtl || cells >= 3 ? [group.runs] : splitAtGutters(group.runs, gutters)
    for (const segment of segments) {
      const line = buildLine(segment, group.y, group.size, rtl, cells)
      if (line) lines.push(line)
    }
  }

  return lines
}

export async function layoutPage(page: PDFPageProxy): Promise<PageLayout> {
  const viewport = page.getViewport({ scale: 1 })
  let content: Awaited<ReturnType<PDFPageProxy['getTextContent']>>
  try {
    content = await page.getTextContent({ includeMarkedContent: true })
  } catch {
    return { ...EMPTY_LAYOUT, pageWidth: viewport.width, pageHeight: viewport.height }
  }

  let roles: Map<string, RoleInfo> | null = null
  try {
    const getter = (page as unknown as { getStructTree?: () => Promise<StructNodeLike | null> })
      .getStructTree
    if (typeof getter === 'function') {
      const tree = await getter.call(page)
      if (tree?.children?.length) {
        const map = new Map<string, RoleInfo>()
        collectStructRoles(tree, null, map)
        if (map.size > 0) roles = map
      }
    }
  } catch {
    // Untagged documents simply fall through to typography-based inference.
  }

  const stack: MarkedFrame[] = []
  const runs: RawRun[] = []
  let order = 0

  for (const item of content.items) {
    if (!('str' in item)) {
      const mark = item as unknown as { type?: string; tag?: string | null; id?: string | null }
      if (mark.type === 'endMarkedContent') {
        stack.pop()
        continue
      }
      if (mark.type === 'beginMarkedContent' || mark.type === 'beginMarkedContentProps') {
        const fromStruct = mark.id ? roles?.get(mark.id) : undefined
        const info = fromStruct ?? roleInfo(mark.tag)
        stack.push({
          role: info?.role ?? null,
          level: info?.level ?? 0,
          artifact: info?.artifact ?? false,
          hasRole: Boolean(info?.role),
        })
      }
      continue
    }

    const value = item.str
    if (!value || !value.trim()) continue

    // Project raw PDF user coordinates through viewport.transform so /Rotate
    // and non-zero CropBox origins map cleanly into visual page coordinates.
    const tx = Util.transform(viewport.transform, item.transform)
    const size = Math.hypot(tx[2], tx[3]) || item.height || 10
    if (!Number.isFinite(size) || size <= 0.4) continue

    const angle = Math.atan2(tx[1], tx[0])
    const absAngle = Math.abs(angle)
    // Diagonal stamps ("DRAFT", "CONFIDENTIAL", piracy overlays) sit across
    // the page at 20°–70°; flag them as artifacts so they never pollute reading.
    const isDiagonal = absAngle > 0.28 && Math.abs(absAngle - Math.PI / 2) > 0.28 && absAngle < Math.PI - 0.28

    let role: TextRole = null
    let level = 0
    let artifact = isDiagonal
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const frame = stack[index]
      if (frame.artifact) artifact = true
      if (!role && frame.hasRole) {
        role = frame.role
        level = frame.level
      }
    }

    const visualX = tx[4]
    const visualY = viewport.height - tx[5]
    const width = Number.isFinite(item.width) ? Math.max(0, item.width) : 0

    runs.push({
      text: value,
      x: visualX,
      y: visualY,
      width,
      size,
      dir: item.dir || 'ltr',
      role,
      level,
      artifact,
      order: order++,
    })
  }

  if (runs.length === 0) {
    return {
      ...EMPTY_LAYOUT,
      pageWidth: viewport.width,
      pageHeight: viewport.height,
      structured: Boolean(roles),
    }
  }

  const lines = assembleLines(attachDiacritics(runs))
  const bodyLines = lines.filter((line) => !line.artifact && line.role !== 'heading')
  return {
    lines,
    bodySize: medianSize(bodyLines.length > 0 ? bodyLines : lines),
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    structured: Boolean(roles),
  }
}

/* ------------------------------------------------------------------ */
/* Per-document LRU cache for PageLayout                               */
/* ------------------------------------------------------------------ */

const LAYOUT_CACHE_LIMIT = 100
const layoutCache = new WeakMap<PDFDocumentProxy, Map<number, PageLayout>>()

export async function layoutPageCached(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number,
): Promise<PageLayout> {
  let docCache = layoutCache.get(doc)
  if (!docCache) {
    docCache = new Map()
    layoutCache.set(doc, docCache)
  }
  const hit = docCache.get(pageNumber)
  if (hit) {
    // Refresh LRU order.
    docCache.delete(pageNumber)
    docCache.set(pageNumber, hit)
    return hit
  }
  const layout = await layoutPage(page)
  docCache.set(pageNumber, layout)
  if (docCache.size > LAYOUT_CACHE_LIMIT) {
    const oldest = docCache.keys().next().value
    if (oldest !== undefined) docCache.delete(oldest)
  }
  return layout
}

/* ------------------------------------------------------------------ */
/* XY-cut segmentation                                                 */
/* ------------------------------------------------------------------ */

/**
 * Recursive XY-cut: split at horizontal section bands and full-height column
 * gutters until every chunk is a single flow of text. Keeps two-column papers
 * in reading order without prematurely chopping single-column paragraphs.
 */
export function orderChunks(lines: TextLine[], layout: PageLayout): TextLine[][] {
  if (lines.length === 0) return []
  const bodySize = layout.bodySize || 10
  const minimumGap = Math.max(bodySize * 1.4, 14)

  const split = (input: TextLine[], depth: number): TextLine[][] => {
    if (input.length <= 1 || depth > 16) return input.length > 0 ? [input] : []

    // Bands come first so a full-width title above two columns is separated
    // cleanly before vertical cutting runs on the two-column region below.
    const bands = splitBands(input, bodySize)
    if (bands.length > 1) {
      return bands.flatMap((band) => split(band, depth + 1))
    }

    const cut = findVerticalCut(input, minimumGap)
    if (cut !== null) {
      const left = input.filter((line) => line.right <= cut)
      const right = input.filter((line) => line.x >= cut)
      if (left.length > 0 && right.length > 0) {
        const spanning = input.filter((line) => line.right > cut && line.x < cut)
        const chunks = [...split(left, depth + 1), ...split(right, depth + 1)]
        if (spanning.length > 0) chunks.push(...split(spanning, depth + 1))
        return chunks
      }
    }

    return [input]
  }

  return split(lines, 0)
}

function findVerticalCut(lines: TextLine[], minimumGap: number) {
  const sorted = [...lines].sort((a, b) => a.x - b.x)
  let maxRight = Number.NEGATIVE_INFINITY
  let widest = 0
  let cut: number | null = null

  for (const line of sorted) {
    if (Number.isFinite(maxRight) && line.x - maxRight > widest) {
      widest = line.x - maxRight
      cut = (maxRight + line.x) / 2
    }
    maxRight = Math.max(maxRight, line.right)
  }

  if (cut === null || widest < minimumGap) return null
  const left = lines.filter((line) => line.right <= cut).length
  const right = lines.filter((line) => line.x >= cut).length
  if (left < 2 || right < 2) return null
  return cut
}

/**
 * The most common baseline-to-baseline distance on the page: the document's own
 * leading. Whatever it is — single, 1.5 or double-spaced — most line pairs sit
 * inside a paragraph, so the mode of all the neighbours is that value.
 */
export function typicalBaselineGap(lines: TextLine[]) {
  const sorted = [...lines].sort((a, b) => b.top - a.top)
  const histogram = new Map<number, number>()
  let previous: TextLine | null = null

  for (const line of sorted) {
    if (previous) {
      const gap = previous.y - line.y
      const ceiling = Math.max(previous.size, line.size) * 3
      if (gap > 0.5 && gap <= ceiling) {
        const bucket = Math.round(gap * 2) / 2
        histogram.set(bucket, (histogram.get(bucket) ?? 0) + 1)
      }
    }
    previous = line
  }

  let best = 0
  let weight = 0
  for (const [gap, count] of histogram) {
    if (count > weight) {
      weight = count
      best = gap
    }
  }
  return best
}

function splitBands(lines: TextLine[], bodySize: number) {
  // Bands must tolerate Vietnamese stacked diacritic line-height bumps (~1.5x
  // normal leading) so wrapped lines inside one paragraph never get severed
  // into separate XY-cut chunks.
  const leading = typicalBaselineGap(lines)
  const visualGap = leading > 0 ? Math.max(0, leading - bodySize * 1.08) : 0
  const threshold = Math.max(bodySize * 1.5, visualGap * 2.6, leading * 1.15)

  const sorted = [...lines].sort((a, b) => b.top - a.top)
  const bands: TextLine[][] = []
  let current: TextLine[] = []
  let lastBottom = Number.NEGATIVE_INFINITY

  for (const line of sorted) {
    if (current.length > 0 && lastBottom - line.top > threshold) {
      bands.push(current)
      current = []
    }
    current.push(line)
    lastBottom = line.bottom
  }
  if (current.length > 0) bands.push(current)
  return bands
}

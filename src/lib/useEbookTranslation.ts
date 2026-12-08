import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import { isAiConfigured, type AiConfig } from '@/lib/aiConfig'
import {
  buildTranslationQueue,
  translateReflowBlocks,
  type TranslationDisplayMode,
  type TranslationJobState,
  type TranslationScope,
} from '@/lib/aiTranslator'
import { clearBookTranslations, db, saveTranslatedPage } from '@/lib/db'
import type { FoliateBook } from '@/lib/foliate/view.js'
import type { ReflowBlock, ReflowBlockType } from '@/lib/reflow'
import type { Book, TranslatedBlock, TranslatedPage } from '@/lib/types'

const BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd, figcaption'
const CHUNK_SIZE = 24

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

function classifyElement(el: HTMLElement): { type: ReflowBlockType; level?: number } {
  const tag = el.tagName.toLowerCase()
  if (/^h[1-6]$/.test(tag)) {
    const level = Math.min(3, Math.max(1, Number(tag[1]) || 1))
    return { type: 'heading', level }
  }
  if (tag === 'blockquote') return { type: 'quote' }
  if (tag === 'li') return { type: 'list' }
  if (tag === 'figcaption') return { type: 'caption' }
  return { type: 'paragraph' }
}

/**
 * Returns deterministic leaf translatable block elements inside a Foliate chapter Document.
 * Skips injected translation elements and skips container blocks that already contain
 * finer-grained translatable children (e.g. a <blockquote> containing <p> tags).
 */
export function getEbookTranslatableElements(doc: Document): HTMLElement[] {
  const root = doc.body ?? doc.documentElement
  if (!root) return []
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(
    (el) => !el.hasAttribute('data-lumen-trans') && !el.closest('[data-lumen-trans]'),
  )
  const candidateSet = new Set(candidates)
  const leaves: HTMLElement[] = []

  for (const el of candidates) {
    // Skip container elements that hold another candidate inside them
    let hasInnerCandidate = false
    for (const desc of Array.from(el.querySelectorAll<HTMLElement>(BLOCK_SELECTOR))) {
      if (candidateSet.has(desc)) {
        hasInnerCandidate = true
        break
      }
    }
    if (hasInnerCandidate) continue

    const text = normalizeText(el.dataset.lumenOrigText ?? el.textContent ?? '')
    if (text.length < 2) continue
    leaves.push(el)
  }

  // Fallback for books that wrap all prose in bare <div> blocks without <p> tags
  if (leaves.length === 0) {
    const divs = Array.from(root.querySelectorAll<HTMLElement>('div')).filter(
      (el) =>
        !el.hasAttribute('data-lumen-trans') &&
        el.querySelector('div, p, h1, h2, h3, h4, h5, h6, li, blockquote') === null,
    )
    for (const el of divs) {
      const text = normalizeText(el.dataset.lumenOrigText ?? el.textContent ?? '')
      if (text.length >= 2) leaves.push(el)
    }
  }

  return leaves
}

export async function extractEbookSectionBlocks(
  foliateBook: FoliateBook,
  oneBasedSection: number,
): Promise<ReflowBlock[]> {
  const section = foliateBook.sections?.[oneBasedSection - 1]
  if (!section) return []

  let doc: Document | null = null
  if (section.createDocument) {
    doc = await section.createDocument().catch(() => null)
  }
  if (!doc && section.load) {
    const loaded = await section.load().catch(() => null)
    if (typeof loaded === 'string') {
      const html = loaded.startsWith('blob:')
        ? await fetch(loaded)
            .then((r) => r.text())
            .catch(() => '')
        : loaded
      if (html) {
        doc = new DOMParser().parseFromString(html, 'text/html')
      }
    }
  }
  if (!doc) return []

  const elements = getEbookTranslatableElements(doc)
  return elements.map((el) => {
    const { type, level } = classifyElement(el)
    return {
      type,
      level,
      text: normalizeText(el.textContent ?? ''),
    }
  })
}

/**
 * Idempotently injects (or clears) AI translation inside a live Foliate chapter iframe Document.
 */
export function applyEbookTranslationToDoc(
  doc: Document,
  translated: TranslatedPage | undefined,
  mode: TranslationDisplayMode,
): void {
  const root = doc.body ?? doc.documentElement
  if (!root) return

  // 1. Always restore any prior in-place replacements and remove injected bilingual nodes first
  for (const injected of Array.from(root.querySelectorAll('[data-lumen-trans]'))) {
    injected.remove()
  }
  for (const modified of Array.from(root.querySelectorAll<HTMLElement>('[data-lumen-orig-html]'))) {
    const origHtml = modified.dataset.lumenOrigHtml
    if (origHtml !== undefined) {
      modified.innerHTML = origHtml
      delete modified.dataset.lumenOrigHtml
      delete modified.dataset.lumenOrigText
    }
  }

  if (mode === 'original' || !translated || translated.blocks.length === 0) return

  const elements = getEbookTranslatableElements(doc)
  if (elements.length === 0) return

  const count = Math.min(elements.length, translated.blocks.length)
  for (let i = 0; i < count; i += 1) {
    const el = elements[i]
    const block = translated.blocks[i]
    const nextText = block?.text?.trim()
    if (!nextText) continue

    if (mode === 'translated') {
      el.dataset.lumenOrigHtml = el.innerHTML
      el.dataset.lumenOrigText = normalizeText(el.textContent ?? '')
      el.textContent = nextText
    } else if (mode === 'bilingual') {
      const tag = el.tagName.toLowerCase()
      if (tag === 'li') {
        const sub = doc.createElement('span')
        sub.setAttribute('data-lumen-trans', '1')
        sub.className = 'lumen-trans-inline'
        sub.textContent = nextText
        el.appendChild(sub)
      } else {
        const p = doc.createElement('p')
        p.setAttribute('data-lumen-trans', '1')
        p.className = /^h[1-6]$/.test(tag) ? 'lumen-trans-heading' : 'lumen-trans-block'
        p.textContent = nextText
        el.insertAdjacentElement('afterend', p)
      }
    }
  }
}

interface UseEbookTranslationOptions {
  book: Book
  foliateBook: FoliateBook
  currentSection: number
  config: AiConfig
}

export function useEbookTranslation({
  book,
  foliateBook,
  currentSection,
  config,
}: UseEbookTranslationOptions) {
  const [activeLang, setActiveLang] = useState(config.targetLang || 'Tiếng Việt')
  const [displayMode, setDisplayMode] = useState<TranslationDisplayMode>('original')
  const [job, setJob] = useState<TranslationJobState | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const pausedRef = useRef(false)
  const resumeResolverRef = useRef<(() => void) | null>(null)

  const totalSections = Math.max(1, foliateBook.sections?.length ?? 1)

  const rows = useLiveQuery(
    () => db.translations.where('[bookId+lang]').equals([book.id, activeLang]).toArray(),
    [book.id, activeLang],
  )

  const translatedPages = useMemo(() => {
    const map = new Map<number, TranslatedPage>()
    for (const row of rows ?? []) {
      map.set(row.page, row)
    }
    return map
  }, [rows])

  const cancelTranslation = useCallback(() => {
    pausedRef.current = false
    resumeResolverRef.current?.()
    resumeResolverRef.current = null
    abortRef.current?.abort()
    abortRef.current = null
    setJob(null)
  }, [])

  useEffect(() => {
    return () => {
      pausedRef.current = false
      resumeResolverRef.current?.()
      abortRef.current?.abort()
    }
  }, [book.id])

  const waitIfPaused = useCallback(async (signal: AbortSignal) => {
    while (pausedRef.current) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      await new Promise<void>((resolve) => {
        resumeResolverRef.current = resolve
      })
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  }, [])

  const togglePause = useCallback(() => {
    if (!job?.running) return
    const nextPaused = !pausedRef.current
    pausedRef.current = nextPaused
    if (!nextPaused) {
      resumeResolverRef.current?.()
      resumeResolverRef.current = null
    }
    setJob((current) => (current ? { ...current, paused: nextPaused } : null))
  }, [job?.running])

  const translateBlocksChunked = useCallback(
    async (
      blocks: ReflowBlock[],
      sectionNumber: number,
      lang: string,
      signal: AbortSignal,
      initialContext = '',
      customInstruction?: string,
    ): Promise<{ translated: TranslatedBlock[]; tailContext: string }> => {
      const results: TranslatedBlock[] = []
      let prevContext = initialContext
      for (let start = 0; start < blocks.length; start += CHUNK_SIZE) {
        await waitIfPaused(signal)
        const slice = blocks.slice(start, start + CHUNK_SIZE)
        const translatedSlice = await translateReflowBlocks(config, slice, {
          bookTitle: book.title,
          pageNumber: sectionNumber,
          targetLang: lang,
          prevContext,
          customInstruction,
          signal,
        })
        results.push(...translatedSlice)
        const tail = translatedSlice
          .slice(-2)
          .map((b) => b.text)
          .join(' ')
        if (tail) prevContext = tail.slice(-260)
      }
      return { translated: results, tailContext: prevContext }
    },
    [book.title, config, waitIfPaused],
  )

  const startTranslation = useCallback(
    async (opts: {
      scope: TranslationScope
      targetLang?: string
      fromPage?: number
      toPage?: number
      switchToReflow?: boolean
      force?: boolean
    }) => {
      if (!isAiConfigured(config)) {
        toast.error('Chưa cấu hình AI. Hãy nhập Endpoint, API key và Model trước.')
        return
      }

      const lang = (opts.targetLang || config.targetLang || 'Tiếng Việt').trim()
      setActiveLang(lang)
      setDisplayMode((prev) => (prev === 'bilingual' ? 'bilingual' : 'translated'))

      cancelTranslation()

      const existingRows = await db.translations
        .where('[bookId+lang]')
        .equals([book.id, lang])
        .toArray()
      const doneSet = new Set(existingRows.map((item) => item.page))

      const queue = buildTranslationQueue(totalSections, currentSection, opts.scope, {
        fromPage: opts.fromPage,
        toPage: opts.toPage,
        alreadyDone: doneSet,
        force: opts.force || opts.scope === 'current',
      })

      if (queue.length === 0) {
        toast.success(`Toàn bộ phạm vi đã được dịch sang ${lang}!`)
        return
      }

      const controller = new AbortController()
      abortRef.current = controller
      pausedRef.current = false

      const total = queue.length
      setJob({
        running: true,
        paused: false,
        scope: opts.scope,
        targetLang: lang,
        done: 0,
        total,
        activePage: queue[0],
        error: null,
      })

      let prevContext = ''
      let completed = 0
      let consecutiveErrors = 0

      try {
        for (const sectionNumber of queue) {
          await waitIfPaused(controller.signal)
          setJob((current) =>
            current ? { ...current, activePage: sectionNumber, error: null } : null,
          )

          const blocks = await extractEbookSectionBlocks(foliateBook, sectionNumber)
          if (blocks.length === 0) {
            await saveTranslatedPage(book.id, lang, sectionNumber, [], config.model, 'translate')
            completed += 1
            setJob((current) => (current ? { ...current, done: completed } : null))
            continue
          }

          try {
            const { translated, tailContext } = await translateBlocksChunked(
              blocks,
              sectionNumber,
              lang,
              controller.signal,
              prevContext,
            )
            await saveTranslatedPage(
              book.id,
              lang,
              sectionNumber,
              translated,
              config.model,
              'translate',
            )
            prevContext = tailContext
            consecutiveErrors = 0
            completed += 1
            setJob((current) => (current ? { ...current, done: completed } : null))
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') throw error
            consecutiveErrors += 1
            const message = error instanceof Error ? error.message : 'Lỗi dịch chương.'
            setJob((current) => (current ? { ...current, error: message } : null))
            if (consecutiveErrors >= 2 || opts.scope === 'current') {
              throw error
            }
            await new Promise((resolve) => window.setTimeout(resolve, 1400))
          }
        }

        toast.success(
          opts.scope === 'all'
            ? `Đã dịch xong toàn bộ sách sang ${lang}`
            : opts.scope === 'current'
              ? `Đã dịch xong phần ${queue[0]} sang ${lang}`
              : `Đã dịch xong ${completed} phần sang ${lang}`,
        )
        setJob(null)
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          setJob(null)
          return
        }
        const message = error instanceof Error ? error.message : 'Quá trình dịch bị gián đoạn.'
        toast.error(message)
        setJob((current) =>
          current ? { ...current, running: false, paused: false, error: message } : null,
        )
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
      }
    },
    [
      book.id,
      cancelTranslation,
      config,
      currentSection,
      foliateBook,
      totalSections,
      translateBlocksChunked,
      waitIfPaused,
    ],
  )

  const transformPageBlocks = useCallback(
    async (sectionNumber: number, instruction: string, targetLang?: string) => {
      if (!isAiConfigured(config)) {
        throw new Error('Chưa cấu hình AI.')
      }
      const lang = (targetLang || activeLang || config.targetLang || 'Tiếng Việt').trim()
      setActiveLang(lang)
      setDisplayMode('translated')

      const blocks = await extractEbookSectionBlocks(foliateBook, sectionNumber)
      if (blocks.length === 0) return { updatedBlocks: 0 }

      const controller = new AbortController()
      const { translated } = await translateBlocksChunked(
        blocks,
        sectionNumber,
        lang,
        controller.signal,
        '',
        instruction,
      )
      await saveTranslatedPage(book.id, lang, sectionNumber, translated, config.model, 'transform')
      toast.success(`Đã cập nhật nội dung phần ${sectionNumber}`)
      return { updatedBlocks: translated.length }
    },
    [activeLang, book.id, config, foliateBook, translateBlocksChunked],
  )

  const clearTranslations = useCallback(
    async (lang?: string) => {
      cancelTranslation()
      await clearBookTranslations(book.id, lang ?? activeLang)
      setDisplayMode('original')
      toast.success('Đã khôi phục văn bản gốc')
    },
    [activeLang, book.id, cancelTranslation],
  )

  return {
    activeLang,
    setActiveLang,
    displayMode,
    setDisplayMode,
    translatedPages,
    translatedCount: translatedPages.size,
    job,
    startTranslation,
    togglePause,
    cancelTranslation,
    transformPageBlocks,
    clearTranslations,
  }
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import type { PDFDocumentProxy } from 'pdfjs-dist'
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
import {
  extractReflowPage,
  getFurnitureProfile,
  type FurnitureProfile,
} from '@/lib/reflow'
import type { Book, TranslatedPage } from '@/lib/types'

interface UseBookTranslationOptions {
  book: Book
  doc: PDFDocumentProxy
  currentPage: number
  config: AiConfig
  onEnsureReflow?: () => void
}

export function useBookTranslation({
  book,
  doc,
  currentPage,
  config,
  onEnsureReflow,
}: UseBookTranslationOptions) {
  const [activeLang, setActiveLang] = useState(config.targetLang)
  const [displayMode, setDisplayMode] = useState<TranslationDisplayMode>('original')
  const [job, setJob] = useState<TranslationJobState | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const pausedRef = useRef(false)
  const resumeResolverRef = useRef<(() => void) | null>(null)
  const furnitureRef = useRef<FurnitureProfile | undefined>(undefined)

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

  // If the book already has saved translations for the default language, default to showing them nicely?
  // Keep user in control: only auto-activate 'translated' when they trigger translation or select a translated lang.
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

  const getFurniture = useCallback(async () => {
    if (furnitureRef.current) return furnitureRef.current
    const profile = await getFurnitureProfile(doc)
    furnitureRef.current = profile
    return profile
  }, [doc])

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
      setDisplayMode('translated')
      if (opts.switchToReflow !== false) {
        onEnsureReflow?.()
      }

      // Cancel any prior run cleanly before starting a new queue.
      cancelTranslation()

      const existingRows = await db.translations
        .where('[bookId+lang]')
        .equals([book.id, lang])
        .toArray()
      const doneSet = new Set(existingRows.map((item) => item.page))

      const queue = buildTranslationQueue(doc.numPages, currentPage, opts.scope, {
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
        const furniture = await getFurniture()
        for (const pageNumber of queue) {
          await waitIfPaused(controller.signal)

          setJob((current) =>
            current ? { ...current, activePage: pageNumber, error: null } : null,
          )

          const pageProxy = await doc.getPage(pageNumber)
          let reflowPage
          try {
            reflowPage = await extractReflowPage(doc, pageProxy, pageNumber, furniture)
          } finally {
            pageProxy.cleanup()
          }

          if (reflowPage.blocks.length === 0) {
            // Blank or scan-only page: mark as done without wasting an API call.
            await saveTranslatedPage(book.id, lang, pageNumber, [], config.model, 'translate')
            completed += 1
            setJob((current) => (current ? { ...current, done: completed } : null))
            continue
          }

          try {
            const translated = await translateReflowBlocks(config, reflowPage.blocks, {
              bookTitle: book.title,
              pageNumber,
              targetLang: lang,
              prevContext,
              signal: controller.signal,
            })
            await saveTranslatedPage(book.id, lang, pageNumber, translated, config.model, 'translate')
            const tail = translated
              .slice(-2)
              .map((b) => b.text)
              .join(' ')
            if (tail) prevContext = tail.slice(-260)
            consecutiveErrors = 0
            completed += 1
            setJob((current) => (current ? { ...current, done: completed } : null))
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') throw error
            consecutiveErrors += 1
            const message = error instanceof Error ? error.message : 'Lỗi dịch trang.'
            setJob((current) => (current ? { ...current, error: message } : null))
            if (consecutiveErrors >= 2 || opts.scope === 'current') {
              throw error
            }
            // Brief backoff before retrying next page on transient rate-limit.
            await new Promise((resolve) => window.setTimeout(resolve, 1400))
          }
        }

        toast.success(
          opts.scope === 'all'
            ? `Đã dịch xong toàn bộ sách sang ${lang}`
            : opts.scope === 'current'
              ? `Đã dịch xong trang ${queue[0]} sang ${lang}`
              : `Đã dịch xong ${completed} trang sang ${lang}`,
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
    [book.id, book.title, cancelTranslation, config, currentPage, doc, getFurniture, onEnsureReflow, waitIfPaused],
  )

  const transformPageBlocks = useCallback(
    async (pageNumber: number, instruction: string, targetLang?: string) => {
      if (!isAiConfigured(config)) {
        throw new Error('Chưa cấu hình AI.')
      }
      const lang = (targetLang || activeLang || config.targetLang || 'Tiếng Việt').trim()
      setActiveLang(lang)
      setDisplayMode('translated')
      onEnsureReflow?.()

      const furniture = await getFurniture()
      const pageProxy = await doc.getPage(pageNumber)
      let reflowPage
      try {
        reflowPage = await extractReflowPage(doc, pageProxy, pageNumber, furniture)
      } finally {
        pageProxy.cleanup()
      }

      if (reflowPage.blocks.length === 0) {
        return { updatedBlocks: 0 }
      }

      const transformed = await translateReflowBlocks(config, reflowPage.blocks, {
        bookTitle: book.title,
        pageNumber,
        targetLang: lang,
        customInstruction: instruction,
      })

      await saveTranslatedPage(book.id, lang, pageNumber, transformed, config.model, 'transform')
      toast.success(`Đã cập nhật trực tiếp nội dung trang ${pageNumber}`)
      return { updatedBlocks: transformed.length }
    },
    [activeLang, book.id, book.title, config, doc, getFurniture, onEnsureReflow],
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

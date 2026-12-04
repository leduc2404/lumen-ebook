import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  BookOpen,
  Check,
  Copy,
  Highlighter,
  Languages,
  MessageSquare,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Square,
} from 'lucide-react'
import { AiMarkdown } from '@/components/reader/AiMarkdown'
import { Button, Spinner } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { AI_LANGUAGES, type AiConfig } from '@/lib/aiConfig'
import { runSelectionAiAction, type SelectionAiMode } from '@/lib/aiPdfAgent'
import type { SelectionPayload } from '@/lib/readerText'
import { profileToConfig, useAiProfiles } from '@/lib/useAiProfiles'
import { cn, copyText, formatNumber } from '@/lib/utils'

interface SelectionAiModalProps {
  selection: SelectionPayload | null
  initialMode: SelectionAiMode
  bookTitle: string
  getPageText: (page: number) => Promise<string>
  onClose: () => void
  onSaveAsHighlightNote: (selection: SelectionPayload, note: string) => Promise<void>
  onContinueInChat: (selection: SelectionPayload) => void
  onOpenAiSetup: () => void
}

const MODES: { id: SelectionAiMode; label: string; icon: typeof Languages }[] = [
  { id: 'translate', label: 'Dịch', icon: Languages },
  { id: 'explain', label: 'Giải thích', icon: BookOpen },
  { id: 'summarize', label: 'Tóm tắt', icon: Sparkles },
  { id: 'ask', label: 'Hỏi tự do', icon: MessageSquare },
]

const QUICK_ASK_PROMPTS = [
  'Phân tích tầng nghĩa ẩn dụ và cảm xúc của đoạn này',
  'Giải thích bối cảnh và giọng điệu tác giả',
  'Diễn đạt lại thật dễ hiểu và ngắn gọn',
  'Rút ra thông điệp cốt lõi đáng nhớ nhất',
]

export function SelectionAiModal({
  selection,
  initialMode,
  bookTitle,
  getPageText,
  onClose,
  onSaveAsHighlightNote,
  onContinueInChat,
  onOpenAiSetup,
}: SelectionAiModalProps) {
  return (
    <SelectionAiModalInner
      key={selection ? `${selection.page}:${initialMode}:${selection.text.slice(0, 32)}` : 'closed'}
      selection={selection}
      initialMode={initialMode}
      bookTitle={bookTitle}
      getPageText={getPageText}
      onClose={onClose}
      onSaveAsHighlightNote={onSaveAsHighlightNote}
      onContinueInChat={onContinueInChat}
      onOpenAiSetup={onOpenAiSetup}
    />
  )
}

function SelectionAiModalInner({
  selection,
  initialMode,
  bookTitle,
  getPageText,
  onClose,
  onSaveAsHighlightNote,
  onContinueInChat,
  onOpenAiSetup,
}: SelectionAiModalProps) {
  const { profiles, activeProfile, activeConfig, configured, selectProfile, updateActiveLang } =
    useAiProfiles()
  const [mode, setMode] = useState<SelectionAiMode>(initialMode)
  const [targetLang, setTargetLang] = useState(activeConfig.targetLang)
  const [question, setQuestion] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(() =>
    Boolean(selection && configured && initialMode !== 'ask'),
  )
  const [savingNote, setSavingNote] = useState(false)
  const [copied, setCopied] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleClose = useCallback(() => {
    abortRef.current?.abort()
    onClose()
  }, [onClose])

  const execute = useCallback(
    async (
      nextMode: SelectionAiMode,
      lang: string,
      customPrompt?: string,
      resetState = true,
      configOverride?: AiConfig,
    ) => {
      const cfg = configOverride ?? activeConfig
      if (!selection || !configured) return
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      if (resetState) {
        setRunning(true)
        setOutput('')
        setError(null)
      }

      try {
        const pageContext = await getPageText(selection.page).catch(() => '')
        if (controller.signal.aborted) return
        const result = await runSelectionAiAction(
          cfg,
          nextMode,
          {
            bookTitle,
            page: selection.page,
            selectionText: selection.text,
            pageContext,
            targetLang: lang,
            customPrompt,
          },
          {
            signal: controller.signal,
            onToken: (full) => setOutput(full),
          },
        )
        setOutput(result)
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setError(err instanceof Error ? err.message : 'Không thể gọi AI.')
      } finally {
        setRunning(false)
        if (abortRef.current === controller) abortRef.current = null
      }
    },
    [activeConfig, bookTitle, configured, getPageText, selection],
  )

  useEffect(() => {
    if (!selection || !configured || initialMode === 'ask') return
    void execute(initialMode, activeConfig.targetLang, undefined, false)
    return () => {
      abortRef.current?.abort()
    }
    // Run once on modal mount for the initial non-ask mode; subsequent switches run in event handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleModeChange = (nextMode: SelectionAiMode) => {
    setMode(nextMode)
    if (nextMode === 'ask') {
      abortRef.current?.abort()
      setRunning(false)
      setError(null)
      window.requestAnimationFrame(() => inputRef.current?.focus())
      return
    }
    void execute(nextMode, targetLang)
  }

  const handleModelChange = (profileId: string) => {
    if (profileId === '__add_model__') {
      handleClose()
      onOpenAiSetup()
      return
    }
    const picked = profiles.find((p) => p.id === profileId)
    if (!picked) return
    void selectProfile(profileId)
    const nextConfig = profileToConfig(picked)
    if (mode !== 'ask') {
      void execute(mode, targetLang, undefined, true, nextConfig)
    } else if (question.trim() && output) {
      void execute('ask', targetLang, question.trim(), true, nextConfig)
    }
  }

  const handleLangChange = (nextLang: string) => {
    setTargetLang(nextLang)
    void updateActiveLang(nextLang)
    if (mode === 'translate') {
      void execute('translate', nextLang)
    }
  }

  const handleAskSubmit = (overridePrompt?: string) => {
    const trimmed = (overridePrompt ?? question).trim()
    if (!trimmed || running) return
    if (overridePrompt) setQuestion(overridePrompt)
    void execute('ask', targetLang, trimmed)
  }

  const handleSaveNote = async () => {
    if (!selection || !output.trim()) return
    setSavingNote(true)
    try {
      const prefix =
        mode === 'translate'
          ? `[Dịch → ${targetLang}]\n`
          : mode === 'explain'
            ? '[Giải thích AI]\n'
            : mode === 'summarize'
              ? '[Tóm tắt AI]\n'
              : `[Hỏi AI: ${question.trim()}]\n`
      await onSaveAsHighlightNote(selection, `${prefix}${output.trim()}`)
      onClose()
    } finally {
      setSavingNote(false)
    }
  }

  const handleCopy = async () => {
    if (!output.trim()) return
    const ok = await copyText(output.trim())
    if (ok) {
      setCopied(true)
      toast.success('Đã sao chép kết quả AI')
      window.setTimeout(() => setCopied(false), 1400)
    }
  }

  return (
    <Modal
      open={Boolean(selection)}
      onClose={handleClose}
      title="Trợ lý AI cho đoạn đã chọn"
      description={
        selection
          ? `Trang ${formatNumber(selection.page)} · ${activeProfile?.name ?? activeConfig.model}`
          : undefined
      }
      size="lg"
      footer={
        selection && configured ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<MessageSquare size={13} />}
              onClick={() => {
                abortRef.current?.abort()
                onContinueInChat(selection)
                onClose()
              }}
              className="mr-auto"
            >
              Chat tiếp trong sách
            </Button>
            {output.trim() && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={copied ? <Check size={13} /> : <Copy size={13} />}
                  onClick={() => void handleCopy()}
                >
                  {copied ? 'Đã chép' : 'Sao chép'}
                </Button>
                <Button
                  size="sm"
                  loading={savingNote}
                  icon={<Highlighter size={13} />}
                  onClick={() => void handleSaveNote()}
                >
                  Lưu ghi chú
                </Button>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      {selection && (
        <div className="space-y-4">
          {/* Clean, non-clipped editorial excerpt card */}
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-2/60 py-3 pl-4 pr-3.5">
            <span
              className="absolute inset-y-2.5 left-1.5 w-[3px] rounded-full bg-accent/80"
              aria-hidden="true"
            />
            <div className="max-h-28 overflow-y-auto pr-1 font-serif text-[13px] italic leading-relaxed text-ink-soft">
              “{selection.text}”
            </div>
          </div>

          {!configured ? (
            <div className="rounded-2xl border border-dashed border-line bg-surface-2/40 p-6 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
                <Sparkles size={20} />
              </span>
              <p className="mt-3 text-[13.5px] font-semibold text-ink">Chưa cấu hình Trợ lý AI</p>
              <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-muted">
                Thêm ít nhất một model AI (Endpoint, API key, Model) để dịch, phân tích hoặc hỏi
                đáp trực tiếp trên mọi đoạn văn bản.
              </p>
              <Button
                size="sm"
                icon={<Settings2 size={13} />}
                onClick={() => {
                  onClose()
                  onOpenAiSetup()
                }}
                className="mt-4"
              >
                Thêm model AI ngay
              </Button>
            </div>
          ) : (
            <>
              {/* Mode tabs + Saved model switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1 rounded-full border border-line bg-surface-2/80 p-1">
                  {MODES.map((item) => {
                    const Icon = item.icon
                    const active = mode === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleModeChange(item.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-all',
                          active
                            ? 'accent-gradient text-white shadow-sm'
                            : 'text-muted hover:text-ink',
                        )}
                      >
                        <Icon size={12} />
                        {item.label}
                      </button>
                    )
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {profiles.length > 0 && (
                    <div className="flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 shadow-[0_1px_2px_rgba(18,19,24,0.03)]">
                      <Sparkles size={11} className="shrink-0 text-accent-text" />
                      <select
                        value={activeProfile?.id ?? ''}
                        onChange={(event) => handleModelChange(event.target.value)}
                        aria-label="Chọn model AI đã lưu"
                        className="max-w-[155px] cursor-pointer truncate bg-transparent text-[11px] font-medium text-ink outline-none"
                      >
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                        <option value="__add_model__">＋ Thêm model mới…</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          onClose()
                          onOpenAiSetup()
                        }}
                        title="Thêm hoặc quản lý model AI"
                        aria-label="Thêm hoặc quản lý model AI"
                        className="ml-0.5 flex h-5 w-5 items-center justify-center rounded-full text-muted transition-colors hover:bg-surface-2 hover:text-accent-text"
                      >
                        <Plus size={11} />
                      </button>
                    </div>
                  )}

                  {mode === 'translate' && (
                    <select
                      value={targetLang}
                      onChange={(event) => handleLangChange(event.target.value)}
                      aria-label="Ngôn ngữ dịch"
                      className="h-8 rounded-full border border-line bg-surface px-2.5 text-[11px] font-medium text-ink outline-none transition focus:border-accent/45"
                    >
                      {AI_LANGUAGES.map((lang) => (
                        <option key={lang} value={lang}>
                          → {lang}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {/* Free-form prompt composer */}
              {mode === 'ask' && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    handleAskSubmit()
                  }}
                  className="flex items-center gap-2 rounded-2xl border border-line bg-surface p-1.5 pl-3.5 shadow-[0_1px_2px_rgba(18,19,24,0.03)] transition focus-within:border-accent/50 focus-within:ring-3 focus-within:ring-accent/10"
                >
                  <input
                    ref={inputRef}
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    autoFocus
                    placeholder="Hỏi bất kỳ điều gì về đoạn văn này…"
                    className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted/75"
                  />
                  {running ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<Square size={11} className="fill-current" />}
                      onClick={() => abortRef.current?.abort()}
                      className="h-8.5 px-3.5"
                    >
                      Dừng
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!question.trim()}
                      icon={<Send size={12} />}
                      className="h-8.5 px-4"
                    >
                      Hỏi
                    </Button>
                  )}
                </form>
              )}

              {/* Result surface OR smart 1-click prompt suggestions */}
              {error ? (
                <div className="rounded-2xl border border-red-500/25 bg-red-500/8 p-4 text-[12px] leading-relaxed text-red-700 dark:text-red-300">
                  {error}
                </div>
              ) : output || running ? (
                <div className="max-h-[44vh] min-h-[104px] overflow-y-auto rounded-2xl border border-line bg-surface p-4 text-ink shadow-[0_1px_2px_rgba(18,19,24,0.03)]">
                  {output ? (
                    <AiMarkdown text={output} />
                  ) : (
                    <div className="flex items-center gap-2.5 py-2 text-[12px] text-muted">
                      <Spinner className="h-4 w-4" />
                      <span>
                        {mode === 'translate'
                          ? `Đang dịch sang ${targetLang}…`
                          : mode === 'explain'
                            ? 'Đang phân tích và giải thích sâu…'
                            : mode === 'summarize'
                              ? 'Đang chắt lọc đoạn trích…'
                              : 'Đang suy nghĩ và soạn câu trả lời…'}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-line/80 bg-surface-2/40 p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Gợi ý câu hỏi nhanh
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {QUICK_ASK_PROMPTS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handleAskSubmit(chip)}
                        className="rounded-full border border-line bg-surface px-3 py-1.5 text-left text-[11.5px] font-medium text-ink-soft shadow-[0_1px_2px_rgba(18,19,24,0.025)] transition-all hover:border-accent/40 hover:bg-accent-soft/45 hover:text-accent-text"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  )
}

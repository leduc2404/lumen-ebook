import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { toast } from 'sonner'
import {
  BookOpenText,
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  History,
  Languages,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import { AiMarkdown } from '@/components/reader/AiMarkdown'
import { Button, Spinner } from '@/components/ui/Button'
import {
  AI_LANGUAGES,
  AI_PRESETS,
  DEFAULT_AI_CONFIG,
  isAiConfigured,
} from '@/lib/aiConfig'
import { fetchAvailableModels, testAiConnection } from '@/lib/aiClient'
import {
  runPdfAiTurn,
  summarizeScope,
  type PdfAgentContext,
} from '@/lib/aiPdfAgent'
import type { TranslationDisplayMode, TranslationJobState } from '@/lib/aiTranslator'
import {
  deleteAiConversation,
  deriveConversationTitle,
  getAiConversations,
  saveAiConversation,
} from '@/lib/db'
import type { AiChatMessage, AiConversation, AiModelProfile } from '@/lib/types'
import { deriveProfileName, profileToConfig, useAiProfiles } from '@/lib/useAiProfiles'
import { cn, copyText, formatNumber, relativeTime, uid } from '@/lib/utils'

interface AiPanelTabProps {
  bookId: string
  numPages: number
  currentPage: number
  agentContext: PdfAgentContext
  attachedSelection: { page: number; text: string } | null
  onClearAttachedSelection: () => void
  onConversationChanged?: () => void
  onJumpPage: (page: number) => void
  onSwitchToReflow: () => void
  translationLang: string
  onTranslationLangChange: (lang: string) => void
  translatedCount: number
  translationDisplay: TranslationDisplayMode
  translationJob: TranslationJobState | null
  onTranslatePage: () => void
  onTranslateBook: () => void
  onTogglePauseTranslation: () => void
  onCancelTranslation: () => void
  onClearTranslations: () => void
  hidePdfTranslation?: boolean
}

type SetupMode = null | 'add' | 'edit'
type ThreadSelection =
  | { bookId: string; mode: 'new' }
  | { bookId: string; mode: 'id'; id: string }
  | null

const ADD_MODEL_VALUE = '__add_new_model__'

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function buildConversationMarkdown(
  bookTitle: string,
  bookAuthor: string,
  conversationTitle: string,
  messages: AiChatMessage[],
): string {
  const lines: string[] = [
    `# ${conversationTitle}`,
    '',
    `> **Sách:** ${bookTitle} — ${bookAuthor}`,
    `> **Xuất từ Lumen AI:** ${new Date().toLocaleString('vi-VN')}`,
    '',
    '---',
    '',
  ]

  for (const msg of messages) {
    if (msg.role === 'user') {
      lines.push(`## Bạn`)
      if (msg.selection) {
        lines.push(`> *Trang ${msg.selection.page}:* “${msg.selection.text}”`, '')
      }
      lines.push(msg.content, '')
    } else {
      lines.push(`## Lumen AI${msg.model ? ` (${msg.model})` : ''}`)
      if (msg.toolNotes && msg.toolNotes.length > 0) {
        lines.push(`*Thao tác: ${msg.toolNotes.join(' · ')}*`, '')
      }
      lines.push(msg.content, '', '---', '')
    }
  }
  return lines.join('\n')
}

export function AiPanelTab({
  bookId,
  numPages,
  currentPage,
  agentContext,
  attachedSelection,
  onClearAttachedSelection,
  onConversationChanged,
  onJumpPage,
  onSwitchToReflow,
  translationLang,
  onTranslationLangChange,
  translatedCount,
  translationJob,
  onTranslatePage,
  onTranslateBook,
  onTogglePauseTranslation,
  onCancelTranslation,
  onClearTranslations,
  hidePdfTranslation = false,
}: AiPanelTabProps) {
  const {
    profiles,
    activeProfile,
    activeConfig,
    configured,
    upsertProfile,
    selectProfile,
    removeProfile,
    updateActiveLang,
  } = useAiProfiles()

  const liveConversations = useLiveQuery(() => getAiConversations(bookId), [bookId])
  const conversations = useMemo(() => liveConversations ?? [], [liveConversations])

  const [threadSelection, setThreadSelection] = useState<ThreadSelection>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [setupMode, setSetupMode] = useState<SetupMode>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [toolStatus, setToolStatus] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const scrollEndRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const activeConversation = useMemo<AiConversation | null>(() => {
    if (threadSelection && threadSelection.bookId === bookId) {
      if (threadSelection.mode === 'new') return null
      return conversations.find((c) => c.id === threadSelection.id) ?? conversations[0] ?? null
    }
    return conversations[0] ?? null
  }, [bookId, conversations, threadSelection])

  const messages = useMemo(
    () => activeConversation?.messages ?? [],
    [activeConversation],
  )

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [bookId])

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, streamingText, toolStatus])

  const persistThread = async (
    target: AiConversation | null,
    nextMessages: AiChatMessage[],
    fallbackTitle: string,
  ): Promise<AiConversation> => {
    const now = Date.now()
    const conversation: AiConversation = target
      ? {
          ...target,
          messages: nextMessages,
          updatedAt: now,
        }
      : {
          id: uid(),
          bookId,
          title: deriveConversationTitle(fallbackTitle),
          messages: nextMessages,
          createdAt: now,
          updatedAt: now,
        }
    const saved = await saveAiConversation(conversation)
    setThreadSelection({ bookId, mode: 'id', id: saved.id })
    onConversationChanged?.()
    return saved
  }

  const stopGeneration = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setBusy(false)
    setToolStatus(null)
  }

  const startNewConversation = () => {
    stopGeneration()
    setStreamingText('')
    setShowHistory(false)
    setThreadSelection({ bookId, mode: 'new' })
    window.requestAnimationFrame(() => composerRef.current?.focus())
  }

  const selectConversation = (convId: string) => {
    if (convId === activeConversation?.id) {
      setShowHistory(false)
      return
    }
    stopGeneration()
    setStreamingText('')
    setThreadSelection({ bookId, mode: 'id', id: convId })
    setShowHistory(false)
  }

  const handleDeleteConversation = async (conv: AiConversation) => {
    if (conv.id === activeConversation?.id) {
      stopGeneration()
      setStreamingText('')
    }
    await deleteAiConversation(conv.id)
    onConversationChanged?.()
    if (conv.id === activeConversation?.id) {
      const remaining = conversations.filter((item) => item.id !== conv.id)
      setThreadSelection(
        remaining[0] ? { bookId, mode: 'id', id: remaining[0].id } : { bookId, mode: 'new' },
      )
    }
    toast.info('Đã xoá cuộc trò chuyện')
  }

  const handleExportConversation = () => {
    if (messages.length === 0) return
    const title = activeConversation?.title || 'Trò chuyện AI'
    const safeBook = agentContext.book.title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 48).trim() || 'Lumen'
    const markdown = buildConversationMarkdown(
      agentContext.book.title,
      agentContext.book.author,
      title,
      messages,
    )
    downloadTextFile(`${safeBook} - AI Chat.md`, markdown)
    toast.success('Đã xuất cuộc trò chuyện dạng Markdown (.md)')
  }

  const activeModelLabel = activeProfile?.name || activeConfig.model

  const runAction = async (
    label: string,
    runner: (
      history: AiChatMessage[],
      signal: AbortSignal,
      onToken: (full: string) => void,
    ) => Promise<{ content: string; toolNotes: string[] }>,
    options: {
      selection?: { page: number; text: string }
      baseHistoryOverride?: AiChatMessage[]
      targetConversation?: AiConversation | null
    } = {},
  ) => {
    if (!configured) {
      setSetupMode('add')
      return
    }
    if (busy) return

    setShowHistory(false)

    const priorMessages = options.baseHistoryOverride ?? messages
    const targetConv =
      options.targetConversation !== undefined ? options.targetConversation : activeConversation

    const userMsg: AiChatMessage = {
      id: uid(),
      role: 'user',
      content: label,
      selection: options.selection,
      createdAt: Date.now(),
    }
    const baseHistory = [...priorMessages, userMsg]
    const savedBase = await persistThread(targetConv, baseHistory, label)
    if (options.selection) onClearAttachedSelection()

    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setStreamingText('')
    setToolStatus('Đang kết nối AI…')

    let latestStreamed = ''
    const handleToken = (full: string) => {
      latestStreamed = full
      setStreamingText(full)
    }

    try {
      const result = await runner(priorMessages, controller.signal, handleToken)
      const assistantMsg: AiChatMessage = {
        id: uid(),
        role: 'assistant',
        content: result.content || 'Đã thực hiện yêu cầu.',
        toolNotes: result.toolNotes.length > 0 ? result.toolNotes : undefined,
        model: activeModelLabel,
        createdAt: Date.now(),
      }
      await persistThread(savedBase, [...baseHistory, assistantMsg], label)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        const partial = latestStreamed.trim()
        if (partial) {
          await persistThread(
            savedBase,
            [
              ...baseHistory,
              {
                id: uid(),
                role: 'assistant',
                content: `${partial}\n\n*(Đã dừng)*`,
                model: activeModelLabel,
                createdAt: Date.now(),
              },
            ],
            label,
          )
        }
        return
      }
      const errText = error instanceof Error ? error.message : 'Không thể gọi AI.'
      toast.error(errText)
      await persistThread(
        savedBase,
        [
          ...baseHistory,
          {
            id: uid(),
            role: 'assistant',
            content: `**Lỗi AI:** ${errText}`,
            model: activeModelLabel,
            createdAt: Date.now(),
          },
        ],
        label,
      )
    } finally {
      setBusy(false)
      setStreamingText('')
      setToolStatus(null)
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const handleSend = () => {
    const prompt = input.trim()
    if (!prompt || busy) return
    setInput('')
    const activeSelection = attachedSelection ?? undefined
    void runAction(
      prompt,
      (history, signal, onToken) =>
        runPdfAiTurn(activeConfig, history, prompt, activeSelection, agentContext, {
          signal,
          onToken,
          onToolStatus: (status) => setToolStatus(status),
        }),
      { selection: activeSelection },
    )
  }

  const handleSummarize = (scope: 'page' | 'book') => {
    const label =
      scope === 'page'
        ? `Tóm tắt trang ${currentPage}`
        : `Tóm tắt toàn bộ cuốn sách (${formatNumber(numPages)} trang)`
    void runAction(label, (_history, signal, onToken) =>
      summarizeScope(activeConfig, scope, agentContext, {
        signal,
        onToken,
        onToolStatus: (status) => setToolStatus(status),
      }),
    )
  }

  const handleRegenerateLast = () => {
    if (busy || messages.length < 2) return
    const lastMsg = messages[messages.length - 1]
    const prevUser = messages[messages.length - 2]
    if (lastMsg.role !== 'assistant' || prevUser.role !== 'user') return

    const trimmedHistory = messages.slice(0, -2)
    const prompt = prevUser.content
    const selection = prevUser.selection

    if (prompt.startsWith('Tóm tắt toàn bộ cuốn sách')) {
      void runAction(
        prompt,
        (_history, signal, onToken) =>
          summarizeScope(activeConfig, 'book', agentContext, {
            signal,
            onToken,
            onToolStatus: (status) => setToolStatus(status),
          }),
        { baseHistoryOverride: trimmedHistory, targetConversation: activeConversation },
      )
      return
    }
    if (prompt.startsWith('Tóm tắt trang ')) {
      void runAction(
        prompt,
        (_history, signal, onToken) =>
          summarizeScope(activeConfig, 'page', agentContext, {
            signal,
            onToken,
            onToolStatus: (status) => setToolStatus(status),
          }),
        { baseHistoryOverride: trimmedHistory, targetConversation: activeConversation },
      )
      return
    }

    void runAction(
      prompt,
      (history, signal, onToken) =>
        runPdfAiTurn(activeConfig, history, prompt, selection, agentContext, {
          signal,
          onToken,
          onToolStatus: (status) => setToolStatus(status),
        }),
      {
        selection,
        baseHistoryOverride: trimmedHistory,
        targetConversation: activeConversation,
      },
    )
  }

  const handleCopy = async (id: string, text: string) => {
    const ok = await copyText(text)
    if (ok) {
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500)
    }
  }

  if (!configured || setupMode !== null) {
    const isAdd = !configured || setupMode === 'add'
    const editingProfile = isAdd ? null : activeProfile
    return (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <InlineAiSetup
          key={isAdd ? `add-${profiles.length}` : `edit-${editingProfile?.id ?? 'none'}`}
          initial={editingProfile}
          isNew={isAdd}
          profiles={profiles}
          canCancel={configured}
          onSelectExisting={(id) => {
            void selectProfile(id)
            setSetupMode(null)
          }}
          onDeleteProfile={(p) => {
            void removeProfile(p.id)
            toast.info(`Đã xoá model “${p.name}”`)
          }}
          upsertProfile={upsertProfile}
          onDone={() => setSetupMode(null)}
        />
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Studio AI header: Conversation bar + Model bar + Quick Actions */}
      <div className="shrink-0 space-y-2.5 border-b border-[var(--reader-line)] bg-[var(--reader-panel-solid)] p-3">
        {/* Row 1: Conversation Switcher + Prominent "+ Mới" New Chat Button */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            aria-expanded={showHistory}
            title="Lịch sử các cuộc trò chuyện của sách này"
            className={cn(
              'flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full border px-2.5 text-left transition-colors',
              showHistory
                ? 'border-accent/45 bg-accent-soft text-accent-text'
                : 'border-[var(--reader-line)] bg-[var(--reader-hover)] hover:border-accent/35',
            )}
          >
            <History size={12.5} className="shrink-0 opacity-75" />
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">
              {activeConversation ? activeConversation.title : 'Cuộc trò chuyện mới'}
            </span>
            {conversations.length > 0 && (
              <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-px text-[9px] font-semibold tabular-nums dark:bg-white/10">
                {conversations.length}
              </span>
            )}
            <ChevronDown
              size={12}
              className={cn('shrink-0 opacity-60 transition-transform', showHistory && 'rotate-180')}
            />
          </button>

          <button
            type="button"
            onClick={startNewConversation}
            title="Bắt đầu cuộc trò chuyện AI mới"
            aria-label="Cuộc trò chuyện AI mới"
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full accent-gradient px-3 text-[11px] font-semibold text-white shadow-[0_8px_18px_-10px_var(--accent)] transition-all hover:brightness-105 active:scale-95"
          >
            <Plus size={13.5} strokeWidth={2.4} />
            <span>Mới</span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleExportConversation}
              title="Xuất cuộc trò chuyện ra Markdown (.md)"
              aria-label="Xuất cuộc trò chuyện ra Markdown"
              className="reader-btn h-8 w-8 shrink-0"
            >
              <Download size={13} />
            </button>
          )}
          {activeConversation && (
            <button
              type="button"
              onClick={() => void handleDeleteConversation(activeConversation)}
              title="Xoá cuộc trò chuyện này"
              aria-label="Xoá cuộc trò chuyện này"
              className="reader-btn h-8 w-8 shrink-0 hover:text-red-500"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        {/* Collapsible Conversation History Drawer */}
        {showHistory && (
          <div className="animate-pop rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-hover)]/75 p-2">
            <div className="mb-1.5 flex items-center justify-between px-1.5">
              <span className="text-[9.5px] font-semibold uppercase tracking-[0.14em] reader-muted">
                Lịch sử trò chuyện ({conversations.length})
              </span>
              <button
                type="button"
                onClick={startNewConversation}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-accent-text hover:underline"
              >
                <Plus size={11} />
                Tạo mới
              </button>
            </div>
            {conversations.length === 0 ? (
              <p className="px-2 py-3 text-center text-[10.5px] reader-muted">
                Chưa có cuộc trò chuyện nào được lưu cho cuốn sách này.
              </p>
            ) : (
              <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
                {conversations.map((conv) => {
                  const isCurrent = activeConversation?.id === conv.id
                  return (
                    <div
                      key={conv.id}
                      className={cn(
                        'group flex items-center gap-1.5 rounded-xl px-2 py-1.5 transition-colors',
                        isCurrent
                          ? 'bg-accent-soft text-accent-text'
                          : 'hover:bg-[var(--reader-panel-solid)]',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => selectConversation(conv.id)}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                      >
                        <MessageSquare
                          size={12}
                          className="mt-0.5 shrink-0 opacity-70"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] font-semibold">
                            {conv.title}
                          </span>
                          <span className="mt-0.5 block text-[9.5px] opacity-70">
                            {conv.messages.length} tin nhắn · {relativeTime(conv.updatedAt)}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteConversation(conv)}
                        aria-label={`Xoá ${conv.title}`}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg opacity-55 transition-all hover:bg-red-500/12 hover:text-red-500 hover:opacity-100"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Row 2: Model selector (with inline "+ Thêm model mới…") & target language */}
        <div className="flex items-center gap-1.5">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] pl-2.5 pr-1.5">
            <Sparkles size={11} className="shrink-0 text-accent-text" />
            {profiles.length > 0 ? (
              <select
                value={activeProfile?.id ?? ''}
                onChange={(event) => {
                  const val = event.target.value
                  if (val === ADD_MODEL_VALUE) {
                    setSetupMode('add')
                    return
                  }
                  const picked = profiles.find((p) => p.id === val)
                  void selectProfile(val)
                  if (picked) toast.success(`Đã chuyển sang ${picked.name}`)
                }}
                aria-label="Chọn model AI đã lưu"
                className="min-w-0 flex-1 cursor-pointer truncate bg-transparent text-[10.5px] font-medium text-[var(--reader-ink)] outline-none"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value={ADD_MODEL_VALUE}>＋ Thêm model mới…</option>
              </select>
            ) : (
              <span className="truncate text-[10.5px] font-medium text-accent-text">
                {activeConfig.model}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setSetupMode('edit')}
            title="Cấu hình & quản lý model AI"
            aria-label="Cấu hình model AI"
            className="reader-btn h-7 w-7 shrink-0 border border-[var(--reader-line)]"
          >
            <Settings2 size={12.5} />
          </button>

          <select
            value={translationLang}
            onChange={(event) => {
              const lang = event.target.value
              onTranslationLangChange(lang)
              void updateActiveLang(lang)
            }}
            aria-label="Ngôn ngữ dịch đích"
            className="h-7 shrink-0 rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-2 text-[10px] font-medium outline-none"
          >
            {AI_LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                → {lang}
              </option>
            ))}
          </select>
        </div>

        {/* 1-click Quick Actions */}
        <div className="grid grid-cols-2 gap-1.5">
          <QuickActionButton
            icon={FileText}
            label={`Tóm tắt tr. ${currentPage}`}
            disabled={busy}
            onClick={() => handleSummarize('page')}
          />
          <QuickActionButton
            icon={BookOpenText}
            label="Tóm tắt cả sách"
            hint={`Đọc đủ ${formatNumber(numPages)} tr.`}
            disabled={busy}
            onClick={() => handleSummarize('book')}
          />
          {!hidePdfTranslation && (
            <>
              <QuickActionButton
                icon={Languages}
                label={`Dịch tr. ${currentPage}`}
                disabled={Boolean(translationJob?.running)}
                onClick={onTranslatePage}
              />
              <QuickActionButton
                icon={Type}
                label="Dịch cả sách"
                hint="Chế độ Văn bản"
                accent
                disabled={Boolean(translationJob?.running)}
                onClick={onTranslateBook}
              />
            </>
          )}
        </div>

        {/* Live Translation status card */}
        {(translationJob || translatedCount > 0) && (
          <div className="rounded-xl border border-[var(--reader-line)] bg-[var(--reader-hover)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-[10.5px] font-semibold">
                {translationJob?.running
                  ? translationJob.paused
                    ? `Tạm dừng · ${translationJob.done}/${translationJob.total} trang`
                    : `Đang dịch trang ${translationJob.activePage ?? ''} (${translationJob.done}/${translationJob.total})`
                  : `Đã dịch ${translatedCount}/${numPages} trang (${translationLang})`}
              </p>
              <div className="flex shrink-0 items-center gap-1">
                {translationJob?.running ? (
                  <>
                    <button
                      type="button"
                      onClick={onTogglePauseTranslation}
                      className="reader-btn h-6 w-6"
                      title={translationJob.paused ? 'Tiếp tục' : 'Tạm dừng'}
                    >
                      {translationJob.paused ? <Play size={11} /> : <Pause size={11} />}
                    </button>
                    <button
                      type="button"
                      onClick={onCancelTranslation}
                      className="reader-btn h-6 w-6"
                      title="Dừng dịch"
                    >
                      <Square size={10} />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={onSwitchToReflow}
                      className="rounded-full bg-accent px-2.5 py-0.5 text-[9.5px] font-semibold text-white"
                    >
                      Xem Văn bản
                    </button>
                    <button
                      type="button"
                      onClick={onClearTranslations}
                      title="Xoá bản dịch"
                      className="reader-btn h-6 w-6"
                    >
                      <Trash2 size={11} />
                    </button>
                  </>
                )}
              </div>
            </div>
            {translationJob?.running && (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                <div
                  className="h-full rounded-full accent-gradient transition-[width] duration-300"
                  style={{
                    width: `${Math.max(4, (translationJob.done / Math.max(1, translationJob.total)) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Chat message list */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3.5">
        {messages.length === 0 && !busy && (
          <div className="rounded-2xl border border-dashed border-[var(--reader-line)] bg-[var(--reader-hover)]/45 p-5 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
              <Sparkles size={19} />
            </span>
            <p className="mt-3 font-display text-[15px] font-semibold">
              Cuộc trò chuyện AI mới
            </p>
            <p className="mt-1.5 text-[11px] leading-relaxed reader-muted">
              Hỏi bất kỳ điều gì về cuốn sách, yêu cầu tóm tắt toàn bộ 100% trang, dịch cả sách
              sang chế độ Văn bản hoặc bôi đen một đoạn để trao đổi sâu hơn.
            </p>
            <div className="mt-3.5 flex flex-wrap justify-center gap-1.5">
              {[
                'Tìm các tư tưởng và thông điệp cốt lõi nhất',
                'Dịch cả sách sang tiếng Việt',
                `Phân tích chiều sâu trang ${currentPage}`,
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => {
                    setInput(suggestion)
                    composerRef.current?.focus()
                  }}
                  className="rounded-full border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-3 py-1.5 text-[10.5px] font-medium transition-all hover:border-accent/45 hover:text-accent-text"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => {
          const isLastAssistant =
            msg.role === 'assistant' && idx === messages.length - 1 && !busy
          return (
            <div
              key={msg.id}
              className={cn(
                'rounded-2xl px-3.5 py-3',
                msg.role === 'user'
                  ? 'ml-7 accent-gradient text-white shadow-[0_10px_24px_-14px_var(--accent)]'
                  : 'mr-1 border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] shadow-[0_1px_2px_rgba(18,19,24,0.03)]',
              )}
            >
              {msg.selection && (
                <div
                  className={cn(
                    'mb-2 rounded-xl border-l-2 px-2.5 py-1.5 text-[10px] leading-snug',
                    msg.role === 'user'
                      ? 'border-white/55 bg-white/15 text-white/90'
                      : 'border-accent/55 bg-[var(--reader-hover)] reader-muted',
                  )}
                >
                  <span className="font-semibold">Trang {msg.selection.page}: </span>“
                  {msg.selection.text.slice(0, 140)}
                  {msg.selection.text.length > 140 ? '…' : ''}”
                </div>
              )}

              {msg.toolNotes && msg.toolNotes.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {msg.toolNotes.map((note, noteIdx) => (
                    <span
                      key={noteIdx}
                      className="inline-flex items-center gap-1 rounded-full border border-accent/15 bg-accent-soft px-2 py-0.5 text-[9px] font-semibold text-accent-text"
                    >
                      <Sparkles size={8.5} />
                      {note}
                    </span>
                  ))}
                </div>
              )}

              {msg.role === 'user' ? (
                <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed">{msg.content}</p>
              ) : (
                <>
                  <AiMarkdown text={msg.content} numPages={numPages} onJumpPage={onJumpPage} />
                  <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--reader-line)]/60 pt-1.5">
                    <span className="truncate text-[9px] reader-muted">
                      {msg.model ?? ''}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {isLastAssistant && (
                        <button
                          type="button"
                          onClick={handleRegenerateLast}
                          title={`Tạo lại với ${activeModelLabel}`}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px] font-medium reader-muted transition-colors hover:bg-[var(--reader-hover)] hover:text-[var(--reader-ink)]"
                        >
                          <RotateCcw size={10} />
                          Tạo lại
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy(msg.id, msg.content)}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px] font-medium reader-muted transition-colors hover:bg-[var(--reader-hover)] hover:text-[var(--reader-ink)]"
                      >
                        {copiedId === msg.id ? <Check size={10.5} /> : <Copy size={10.5} />}
                        {copiedId === msg.id ? 'Đã chép' : 'Sao chép'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )
        })}

        {busy && (
          <div className="mr-1 rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-panel-solid)] px-3.5 py-3 shadow-[0_1px_2px_rgba(18,19,24,0.03)]">
            {toolStatus && (
              <p className="mb-2 flex items-center gap-2 text-[10.5px] font-medium text-accent-text">
                <Spinner className="h-3.5 w-3.5 shrink-0" />
                <span>{toolStatus}</span>
              </p>
            )}
            {streamingText ? (
              <AiMarkdown text={streamingText} numPages={numPages} onJumpPage={onJumpPage} />
            ) : (
              !toolStatus && (
                <p className="flex items-center gap-2 text-[11px] reader-muted">
                  <Spinner className="h-3.5 w-3.5" /> Đang suy nghĩ…
                </p>
              )
            )}
          </div>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Unified modern composer */}
      <div className="shrink-0 border-t border-[var(--reader-line)] bg-[var(--reader-panel-solid)] p-3">
        {attachedSelection && (
          <div className="mb-2 flex items-start gap-2 rounded-xl border border-accent/25 bg-accent-soft/55 px-2.5 py-2">
            <div className="min-w-0 flex-1 text-[10px] leading-snug">
              <span className="font-semibold text-accent-text">
                Đoạn chọn · Trang {attachedSelection.page}:{' '}
              </span>
              <span className="line-clamp-2 opacity-85">“{attachedSelection.text}”</span>
            </div>
            <button
              type="button"
              onClick={onClearAttachedSelection}
              aria-label="Bỏ đoạn trích đính kèm"
              className="reader-btn h-5 w-5 shrink-0"
            >
              <X size={11} />
            </button>
          </div>
        )}

        <form
          onSubmit={(event) => {
            event.preventDefault()
            handleSend()
          }}
          className="flex items-end gap-2 rounded-2xl border border-[var(--reader-line)] bg-[var(--reader-hover)] p-1.5 pl-3 transition focus-within:border-accent/50 focus-within:bg-[var(--reader-panel-solid)] focus-within:ring-3 focus-within:ring-accent/10"
        >
          <textarea
            ref={composerRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                handleSend()
              }
            }}
            rows={2}
            placeholder="Hỏi AI, yêu cầu dịch cả sách, phân tích chương…"
            className="max-h-28 min-h-[42px] flex-1 resize-none bg-transparent py-1.5 text-[12.5px] leading-snug text-[var(--reader-ink)] outline-none placeholder:text-[var(--reader-muted)]"
          />
          {busy ? (
            <button
              type="button"
              onClick={stopGeneration}
              aria-label="Dừng AI"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-600 transition-colors hover:bg-red-500/25 dark:text-red-400"
            >
              <Square size={13} className="fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Gửi cho AI"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl accent-gradient text-white shadow-sm transition-opacity hover:brightness-105 disabled:opacity-35"
            >
              <Send size={14} />
            </button>
          )}
        </form>
      </div>
    </div>
  )
}

function QuickActionButton({
  icon: Icon,
  label,
  hint,
  accent,
  disabled,
  onClick,
}: {
  icon: typeof FileText
  label: string
  hint?: string
  accent?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-all disabled:opacity-45',
        accent
          ? 'border-accent/35 bg-accent-soft text-accent-text hover:bg-accent hover:text-white'
          : 'border-[var(--reader-line)] bg-[var(--reader-panel-solid)] hover:border-accent/35 hover:bg-[var(--reader-hover)]',
      )}
    >
      <Icon size={13.5} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-semibold leading-tight">{label}</span>
        {hint && <span className="mt-0.5 block truncate text-[9px] opacity-70">{hint}</span>}
      </span>
    </button>
  )
}

function InlineAiSetup({
  initial,
  isNew,
  profiles,
  canCancel,
  onSelectExisting,
  onDeleteProfile,
  upsertProfile,
  onDone,
}: {
  initial: AiModelProfile | null
  isNew: boolean
  profiles: AiModelProfile[]
  canCancel: boolean
  onSelectExisting: (id: string) => void
  onDeleteProfile: (profile: AiModelProfile) => void
  upsertProfile: ReturnType<typeof useAiProfiles>['upsertProfile']
  onDone: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [endpoint, setEndpoint] = useState(initial?.endpoint ?? DEFAULT_AI_CONFIG.endpoint)
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '')
  const [model, setModel] = useState(initial?.model ?? DEFAULT_AI_CONFIG.model)
  const [targetLang, setTargetLang] = useState(initial?.targetLang ?? DEFAULT_AI_CONFIG.targetLang)
  const [maxTokens, setMaxTokens] = useState(initial?.maxTokens ?? DEFAULT_AI_CONFIG.maxTokens)
  const [temperature, setTemperature] = useState(
    initial?.temperature ?? DEFAULT_AI_CONFIG.temperature,
  )
  const [topP, setTopP] = useState(initial?.topP ?? DEFAULT_AI_CONFIG.topP)
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [testing, setTesting] = useState(false)

  const handleLoadModels = async () => {
    setLoadingModels(true)
    try {
      const list = await fetchAvailableModels({ endpoint, apiKey })
      setModels(list)
      if (list.length > 0 && !model.trim()) setModel(list[0])
      toast.success(`Đã tải ${list.length} model từ endpoint`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tải được danh sách model.')
    } finally {
      setLoadingModels(false)
    }
  }

  const handleSaveAndTest = async (shouldTest: boolean) => {
    const candidate = {
      endpoint,
      apiKey,
      model,
      targetLang,
      maxTokens,
      temperature,
      topP,
    }
    if (!isAiConfigured(candidate)) {
      toast.error('Hãy nhập đủ Endpoint, Model và API key (nếu không chạy local).')
      return
    }
    const saved = await upsertProfile(
      {
        id: isNew ? undefined : initial?.id,
        name: name.trim() || deriveProfileName(model, endpoint),
        endpoint,
        apiKey,
        model,
        targetLang,
        temperature,
        topP,
        maxTokens,
      },
      true,
    )
    if (!shouldTest) {
      toast.success(isNew ? `Đã lưu & chọn “${saved.name}”` : `Đã cập nhật “${saved.name}”`)
      onDone()
      return
    }
    setTesting(true)
    const result = await testAiConnection(profileToConfig(saved))
    setTesting(false)
    if (result.ok) {
      toast.success(`Kết nối ${saved.model} thành công (${result.latencyMs}ms)`)
      onDone()
    } else {
      toast.error(result.error || 'Không thể kết nối AI.')
    }
  }

  return (
    <div className="space-y-3.5 p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-[13px] font-semibold">
            <Sparkles size={14} className="text-accent-text" />
            {isNew ? 'Thêm model AI mới' : `Sửa model: ${initial?.name}`}
          </p>
          <p className="mt-0.5 text-[10px] leading-relaxed reader-muted">
            Tự động lưu vào dữ liệu cá nhân & đồng bộ khi đăng nhập.
          </p>
        </div>
        {canCancel && (
          <button type="button" onClick={onDone} className="reader-btn h-7 w-7">
            <X size={14} />
          </button>
        )}
      </div>

      {/* Existing saved models quick list */}
      {profiles.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-semibold uppercase tracking-wider reader-muted">
            Model đã lưu ({profiles.length})
          </p>
          <div className="flex flex-wrap gap-1.5">
            {profiles.map((item) => (
              <span
                key={item.id}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border pl-2.5 pr-1 py-0.5 text-[10px] font-medium',
                  item.isDefault === 1
                    ? 'border-accent/45 bg-accent-soft text-accent-text'
                    : 'border-[var(--reader-line)] bg-[var(--reader-hover)]',
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelectExisting(item.id)}
                  className="max-w-[140px] truncate"
                >
                  {item.name}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteProfile(item)}
                  aria-label={`Xoá ${item.name}`}
                  className="flex h-4 w-4 items-center justify-center rounded-full opacity-60 hover:bg-red-500/15 hover:text-red-500 hover:opacity-100"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {AI_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              setEndpoint(preset.endpoint)
              setModel(preset.defaultModel)
              if (!name.trim() || isNew) {
                setName(deriveProfileName(preset.defaultModel, preset.endpoint))
              }
            }}
            className={cn(
              'rounded-full border px-2.5 py-1 text-[9.5px] font-medium transition-colors',
              endpoint.includes(preset.endpoint.replace(/^https?:\/\//, '').split('/')[0])
                ? 'border-accent/50 bg-accent-soft text-accent-text'
                : 'border-[var(--reader-line)] bg-[var(--reader-hover)] hover:border-accent/30',
            )}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <label className="block">
        <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
          Tên gợi nhớ (tuỳ chọn)
        </span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={deriveProfileName(model, endpoint)}
          className="reader-input h-9 w-full rounded-xl px-3 text-[11.5px] outline-none"
        />
      </label>

      <label className="block">
        <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
          Endpoint URL
        </span>
        <input
          value={endpoint}
          onChange={(event) => setEndpoint(event.target.value)}
          placeholder="https://api.openai.com/v1 hoặc http://localhost:8045/v1"
          className="reader-input h-9 w-full rounded-xl px-3 text-[11px] outline-none"
        />
      </label>

      <label className="block">
        <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
          API Key
        </span>
        <div className="relative">
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="sk-… (để trống nếu dùng Ollama local)"
            className="reader-input h-9 w-full rounded-xl pl-3 pr-9 text-[11px] outline-none"
          />
          <button
            type="button"
            onClick={() => setShowKey((prev) => !prev)}
            className="absolute right-2 top-1/2 -translate-y-1/2 reader-muted"
            aria-label={showKey ? 'Ẩn API key' : 'Hiện API key'}
          >
            {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </div>
      </label>

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
            Model ID
          </span>
          <button
            type="button"
            disabled={loadingModels}
            onClick={() => void handleLoadModels()}
            className="inline-flex items-center gap-1 text-[9.5px] font-medium text-accent-text hover:underline disabled:opacity-50"
          >
            <RefreshCw size={10} className={loadingModels ? 'animate-spin' : ''} />
            Tải danh sách
          </button>
        </div>
        <input
          value={model}
          onChange={(event) => setModel(event.target.value)}
          list="lumen-inline-models"
          placeholder="gpt-4o-mini, gemini-4-hydrogen-sonar…"
          className="reader-input h-9 w-full rounded-xl px-3 text-[11.5px] outline-none"
        />
        {models.length > 0 && (
          <datalist id="lumen-inline-models">
            {models.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
            Ngôn ngữ dịch
          </span>
          <select
            value={targetLang}
            onChange={(event) => setTargetLang(event.target.value)}
            className="reader-input h-9 w-full rounded-xl px-2.5 text-[11px] outline-none"
          >
            {AI_LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-[9.5px] font-semibold uppercase tracking-wider reader-muted">
            Max tokens
          </span>
          <select
            value={maxTokens}
            onChange={(event) => setMaxTokens(Number(event.target.value))}
            className="reader-input h-9 w-full rounded-xl px-2.5 text-[11px] outline-none"
          >
            <option value={4096}>4.096</option>
            <option value={8192}>8.192</option>
            <option value={16384}>16.384</option>
            <option value={32768}>32.768</option>
            <option value={65536}>65.536 (Tối đa)</option>
          </select>
        </label>

        <label className="block">
          <span className="mb-0.5 flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider reader-muted">
            <span>Temp</span>
            <span className="tabular-nums text-accent-text">{temperature.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0}
            max={1.2}
            step={0.05}
            value={temperature}
            onChange={(event) => setTemperature(Number(event.target.value))}
            className="range"
            style={{ '--range-progress': `${(temperature / 1.2) * 100}%` } as CSSProperties}
            aria-label="Temperature"
          />
        </label>

        <label className="block">
          <span className="mb-0.5 flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider reader-muted">
            <span>Top-P</span>
            <span className="tabular-nums text-accent-text">{topP.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.02}
            value={topP}
            onChange={(event) => setTopP(Number(event.target.value))}
            className="range"
            style={{ '--range-progress': `${((topP - 0.1) / 0.9) * 100}%` } as CSSProperties}
            aria-label="Top-P"
          />
        </label>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <Button
          size="sm"
          loading={testing}
          onClick={() => void handleSaveAndTest(true)}
          className="h-9 flex-1 justify-center text-[11.5px]"
        >
          {isNew ? 'Kiểm tra & Thêm' : 'Kiểm tra & Lưu'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleSaveAndTest(false)}
          className="h-9 px-3.5 text-[11.5px]"
        >
          Lưu
        </Button>
      </div>
    </div>
  )
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Eye, EyeOff, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useAuth } from '@/lib/authContext'
import { firebaseErrorMessage } from '@/lib/firebase'
import { uploadBookToCloud } from '@/lib/cloudSync'
import { formatBadgeMeta, isSupportedBookFile } from '@/lib/formats'
import {
  ImporterContext,
  type ImportItem,
  type ImporterContextValue,
} from '@/lib/importerContext'
import { importBookFile } from '@/lib/library'
import { formatBytes, formatNumber, uid } from '@/lib/utils'

interface PendingFile {
  id: string
  file: File
}

interface LaunchQueue {
  setConsumer: (consumer: (params: { files?: FileSystemFileHandle[] }) => void) => void
}

interface PasswordPromptState {
  fileName: string
  incorrect: boolean
  resolve: (password: string | null) => void
}

function isPasswordException(error: unknown) {
  return (error as { name?: string } | null)?.name === 'PasswordException'
}

function isIncorrectPassword(error: unknown) {
  return (error as { code?: number } | null)?.code === 2
}

function fallbackBookErrorMessage(error: unknown) {
  const name = (error as { name?: string } | null)?.name
  if (name === 'PasswordException') {
    return 'Tệp được bảo vệ bằng mật khẩu.'
  }
  if (name === 'InvalidPDFException') {
    return 'Tệp không phải là PDF hợp lệ hoặc đã bị hỏng.'
  }
  if (name === 'MissingPDFException') {
    return 'Không thể tìm thấy nội dung của tệp PDF.'
  }
  if (name === 'QuotaExceededError') {
    return 'Bộ nhớ thiết bị đã đầy. Hãy xoá bớt sách để thêm tệp mới.'
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'Không thể mở tệp này. Vui lòng thử lại với tệp khác.'
}

export function ImportProvider({ children }: { children: ReactNode }) {
  const { user, ownerId } = useAuth()
  const ownerIdRef = useRef(ownerId)
  const userUidRef = useRef(user?.uid ?? null)
  useEffect(() => {
    ownerIdRef.current = ownerId
    userUidRef.current = user?.uid ?? null
  }, [ownerId, user?.uid])

  const [items, setItems] = useState<ImportItem[]>([])
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptState | null>(null)
  const queueRef = useRef<PendingFile[]>([])
  const processingRef = useRef(false)
  const autoClearRef = useRef<number | null>(null)

  const clearAutoTimer = () => {
    if (autoClearRef.current) {
      window.clearTimeout(autoClearRef.current)
      autoClearRef.current = null
    }
  }

  const askPassword = useCallback((fileName: string, incorrect: boolean) => {
    return new Promise<string | null>((resolve) => {
      setPasswordPrompt({ fileName, incorrect, resolve })
    })
  }, [])

  const processQueue = useCallback(async () => {
    if (processingRef.current) return
    processingRef.current = true
    clearAutoTimer()

    try {
      while (queueRef.current.length > 0) {
        const job = queueRef.current.shift()
        if (!job) break
        setItems((previous) =>
          previous.map((item) =>
            item.id === job.id ? { ...item, status: 'processing' as const } : item,
          ),
        )

        try {
          let password: string | undefined
          let result: Awaited<ReturnType<typeof importBookFile>> | null = null

          while (!result) {
            try {
              result = await importBookFile(job.file, password, ownerIdRef.current)
            } catch (error) {
              if (!isPasswordException(error)) throw error
              const entered = await askPassword(
                job.file.name,
                password !== undefined || isIncorrectPassword(error),
              )
              if (entered === null) {
                throw error
              }
              password = entered
            }
          }

          if (result.duplicate) {
            toast.info(`“${result.book.title}” đã có trong thư viện`)
            setItems((previous) =>
              previous.map((item) =>
                item.id === job.id
                  ? { ...item, status: 'duplicate' as const, title: result.book.title }
                  : item,
              ),
            )
          } else {
            const activeUid = userUidRef.current
            const badge = formatBadgeMeta(result.book.format)
            const countUnit = badge.category === 'ebook' ? 'phần' : 'trang'
            toast.success(`Đã thêm “${result.book.title}”`, {
              description: activeUid
                ? `${badge.label} · ${formatNumber(result.book.pageCount)} ${countUnit} · Đang đồng bộ đám mây…`
                : `${badge.label} · ${formatNumber(result.book.pageCount)} ${countUnit} · ${formatBytes(result.book.size)}`,
            })
            if (activeUid) {
              void uploadBookToCloud(result.book, activeUid)
                .then(() => window.dispatchEvent(new Event('lumen:library-changed')))
                .catch((uploadErr) => {
                  toast.warning(`Đã lưu “${result.book.title}” cục bộ, chưa tải lên đám mây`, {
                    description: firebaseErrorMessage(uploadErr),
                  })
                })
            }
            setItems((previous) =>
              previous.map((item) =>
                item.id === job.id
                  ? { ...item, status: 'done' as const, title: result.book.title }
                  : item,
              ),
            )
          }
          window.dispatchEvent(new Event('lumen:library-changed'))
        } catch (error) {
          const message = fallbackBookErrorMessage(error)
          toast.error(`Không thể thêm “${job.file.name}”`, { description: message })
          setItems((previous) =>
            previous.map((item) =>
              item.id === job.id ? { ...item, status: 'error' as const, error: message } : item,
            ),
          )
        }
      }
    } finally {
      processingRef.current = false
      if (queueRef.current.length > 0) {
        window.setTimeout(() => void processQueue(), 0)
      } else {
        autoClearRef.current = window.setTimeout(() => {
          setItems((previous) =>
            previous.filter((item) => item.status === 'queued' || item.status === 'processing'),
          )
        }, 7000)
      }
    }
  }, [askPassword])

  const importFiles = useCallback(
    (files: File[] | FileList) => {
      const list = Array.from(files)
      if (list.length === 0) return

      const rejected = list.filter((file) => !isSupportedBookFile(file))
      if (rejected.length > 0) {
        toast.error(
          rejected.length === 1
            ? `“${rejected[0].name}” chưa thuộc định dạng hỗ trợ (PDF, EPUB, Kindle, CBZ/CBR/CBT/CB7)`
            : `${rejected.length} tệp không hỗ trợ đã bị bỏ qua`,
        )
      }

      const accepted = list.filter(isSupportedBookFile).filter((file) => {
        const alreadyQueued = queueRef.current.some(
          (job) => job.file.name === file.name && job.file.size === file.size,
        )
        return !alreadyQueued
      })
      if (accepted.length === 0) return

      clearAutoTimer()
      const pending: PendingFile[] = accepted.map((file) => ({ id: uid(), file }))
      queueRef.current.push(...pending)
      setItems((previous) => {
        const active = previous.filter(
          (item) => item.status === 'queued' || item.status === 'processing',
        )
        return [
          ...active,
          ...pending.map((job) => ({
            id: job.id,
            name: job.file.name,
            status: 'queued' as const,
          })),
        ]
      })
      window.setTimeout(() => void processQueue(), 30)
    },
    [processQueue],
  )

  const dismiss = useCallback(() => {
    clearAutoTimer()
    setItems((previous) =>
      previous.filter((item) => item.status === 'processing' || item.status === 'queued'),
    )
  }, [])

  useEffect(() => {
    const launchQueue = (window as Window & { launchQueue?: LaunchQueue }).launchQueue
    if (!launchQueue) return
    launchQueue.setConsumer((params) => {
      const handles = params.files ?? []
      if (handles.length === 0) return
      void Promise.all(handles.map((handle) => handle.getFile()))
        .then((files) => importFiles(files))
        .catch(() => undefined)
    })
  }, [importFiles])

  useEffect(
    () => () => {
      if (autoClearRef.current) window.clearTimeout(autoClearRef.current)
    },
    [],
  )

  const busy = items.some((item) => item.status === 'queued' || item.status === 'processing')
  const value = useMemo<ImporterContextValue>(
    () => ({ items, busy, importFiles, dismiss }),
    [items, busy, importFiles, dismiss],
  )

  const handlePasswordSubmit = (password: string) => {
    const current = passwordPrompt
    setPasswordPrompt(null)
    current?.resolve(password)
  }

  const handlePasswordCancel = () => {
    const current = passwordPrompt
    setPasswordPrompt(null)
    current?.resolve(null)
  }

  return (
    <ImporterContext.Provider value={value}>
      {children}
      <ImportPasswordDialog
        key={passwordPrompt ? `${passwordPrompt.fileName}:${passwordPrompt.incorrect}` : 'closed'}
        prompt={passwordPrompt}
        onSubmit={handlePasswordSubmit}
        onCancel={handlePasswordCancel}
      />
    </ImporterContext.Provider>
  )
}

function ImportPasswordDialog({
  prompt,
  onSubmit,
  onCancel,
}: {
  prompt: PasswordPromptState | null
  onSubmit: (password: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState('')
  const [visible, setVisible] = useState(false)

  return (
    <Modal
      open={Boolean(prompt)}
      onClose={onCancel}
      title="PDF được bảo vệ bằng mật khẩu"
      description={
        prompt ? (
          <>
            Nhập mật khẩu để mở và thêm <span className="font-medium text-ink">“{prompt.fileName}”</span>.
            Mật khẩu không bao giờ được lưu lên đĩa.
          </>
        ) : undefined
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Bỏ qua
          </Button>
          <Button size="sm" disabled={!value} onClick={() => onSubmit(value)}>
            Mở khoá
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (value) onSubmit(value)
        }}
        className="space-y-3"
      >
        <div className="relative flex items-center">
          <Lock size={14} className="pointer-events-none absolute left-3.5 text-muted" />
          <input
            type={visible ? 'text' : 'password'}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoFocus
            placeholder="Nhập mật khẩu PDF…"
            className="h-11 w-full rounded-xl border border-line bg-surface-2 pl-10 pr-10 text-[13px] text-ink outline-none transition placeholder:text-muted/60 focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
          />
          <button
            type="button"
            onClick={() => setVisible((prev) => !prev)}
            aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
            className="absolute right-2.5 flex h-7 w-7 items-center justify-center rounded-full text-muted hover:text-ink"
          >
            {visible ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>
        {prompt?.incorrect && (
          <p className="text-[11px] font-medium text-red-500">
            Mật khẩu không đúng. Vui lòng thử lại.
          </p>
        )}
      </form>
    </Modal>
  )
}

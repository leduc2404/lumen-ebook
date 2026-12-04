import { useState } from 'react'
import {
  Check,
  CloudUpload,
  Copy,
  ExternalLink,
  Link2,
  Share2,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { BookCover } from '@/components/ui/BookCover'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { useAuth } from '@/lib/authContext'
import { buildShortShareUrl, createShareLink, revokeShareLink } from '@/lib/cloudSync'
import { firebaseErrorMessage } from '@/lib/firebase'
import type { Book } from '@/lib/types'
import { copyText, formatBytes, formatNumber } from '@/lib/utils'

interface ShareBookModalProps {
  book: Book | null
  onClose: () => void
}

export function ShareBookModal({ book, onClose }: ShareBookModalProps) {
  return (
    <Modal
      open={Boolean(book)}
      onClose={onClose}
      title="Chia sẻ sách"
      description="Tạo đường dẫn rút gọn để bạn bè mở đọc ngay trên trình duyệt."
      size="sm"
    >
      {book && <ShareBookBody key={`${book.id}:${book.shareCode ?? ''}`} book={book} onClose={onClose} />}
    </Modal>
  )
}

function ShareBookBody({ book, onClose }: { book: Book; onClose: () => void }) {
  const { user, configured, openAuth } = useAuth()
  const [shareCode, setShareCode] = useState(book.shareCode ?? '')
  const [allowDownload, setAllowDownload] = useState(true)
  const [busy, setBusy] = useState(false)
  const [uploadPercent, setUploadPercent] = useState<number | null>(null)
  const [copied, setCopied] = useState(false)

  const shareUrl = shareCode ? buildShortShareUrl(shareCode) : ''

  if (!user) {
    return (
      <div className="space-y-4 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
          <Share2 size={20} />
        </span>
        <div>
          <h3 className="font-display text-[17px] font-semibold text-ink">
            Đăng nhập để chia sẻ đám mây
          </h3>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
            {configured
              ? 'Sách cần được tải lên tài khoản đám mây để tạo đường link rút gọn có thể mở ở bất kỳ đâu.'
              : 'Tính năng chia sẻ link rút gọn sẽ tự động hoạt động ngay khi cấu hình Firebase của hệ thống được kích hoạt.'}
          </p>
        </div>
        <div className="flex items-center justify-center gap-2">
          {configured && (
            <Button
              size="sm"
              onClick={() => {
                onClose()
                openAuth()
              }}
            >
              Đăng nhập ngay
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            Đóng
          </Button>
        </div>
      </div>
    )
  }

  const handleCreate = async () => {
    setBusy(true)
    setUploadPercent(book.cloudStatus === 'synced' ? null : 0)
    try {
      const ownerName = user.displayName || user.email?.split('@')[0] || 'Người dùng Lumen'
      const result = await createShareLink(book, user.uid, ownerName, {
        allowDownload,
        onUploadProgress: (percent) => setUploadPercent(percent),
      })
      setShareCode(result.code)
      toast.success('Đã tạo link chia sẻ rút gọn')
      window.dispatchEvent(new Event('lumen:library-changed'))
    } catch (error) {
      toast.error('Không thể tạo link chia sẻ', {
        description: firebaseErrorMessage(error),
      })
    } finally {
      setBusy(false)
      setUploadPercent(null)
    }
  }

  const handleCopy = async () => {
    if (!shareUrl) return
    const ok = await copyText(shareUrl)
    if (ok) {
      setCopied(true)
      toast.success('Đã sao chép đường link rút gọn')
      window.setTimeout(() => setCopied(false), 1800)
    } else {
      toast.error('Không thể sao chép tự động')
    }
  }

  const handleNativeShare = async () => {
    if (!shareUrl || !navigator.share) return
    try {
      await navigator.share({
        title: book.title,
        text: `Đọc “${book.title}” trên Lumen`,
        url: shareUrl,
      })
    } catch {
      // User cancelled system share sheet.
    }
  }

  const handleRevoke = async () => {
    setBusy(true)
    try {
      await revokeShareLink({ ...book, shareCode }, user.uid)
      setShareCode('')
      toast.success('Đã thu hồi link chia sẻ')
      window.dispatchEvent(new Event('lumen:library-changed'))
    } catch (error) {
      toast.error('Không thể thu hồi link', { description: firebaseErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface-2/60 p-3">
        <div className="h-14 w-10 shrink-0 overflow-hidden rounded-[6px] border border-black/10 dark:border-white/10">
          <BookCover book={book} compact />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-ink">{book.title}</p>
          <p className="mt-0.5 truncate text-[10.5px] text-muted">{book.author}</p>
          <p className="mt-1 text-[9.5px] text-muted/80">
            {formatNumber(book.pageCount)} trang · {formatBytes(book.size)}
          </p>
        </div>
      </div>

      {uploadPercent !== null && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10.5px] text-muted">
            <span>Đang tải tệp PDF lên đám mây…</span>
            <span className="font-semibold tabular-nums text-accent-text">{uploadPercent}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-ink/10">
            <div
              className="h-full rounded-full accent-gradient transition-[width] duration-200"
              style={{ width: `${Math.max(4, uploadPercent)}%` }}
            />
          </div>
        </div>
      )}

      {shareCode ? (
        <div className="space-y-3">
          <div>
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Đường link rút gọn
            </p>
            <div className="flex items-center gap-1.5 rounded-xl border border-accent/30 bg-accent-soft/40 p-1.5 pl-3">
              <Link2 size={14} className="shrink-0 text-accent-text" />
              <input
                readOnly
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1 bg-transparent text-[11.5px] font-medium text-ink outline-none"
                aria-label="Đường link rút gọn"
              />
              <Button
                size="sm"
                onClick={() => void handleCopy()}
                icon={copied ? <Check size={13} /> : <Copy size={13} />}
                className="h-8 shrink-0 px-3 text-[11px]"
              >
                {copied ? 'Đã chép' : 'Sao chép'}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {typeof navigator !== 'undefined' && 'share' in navigator && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Share2 size={13} />}
                onClick={() => void handleNativeShare()}
              >
                Gửi qua ứng dụng…
              </Button>
            )}
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface-2 px-3 text-[11px] font-medium text-ink-soft hover:bg-surface hover:text-ink"
            >
              <ExternalLink size={12} /> Xem trước
            </a>
            <Button
              variant="ghost"
              size="sm"
              loading={busy}
              icon={<Trash2 size={12} />}
              onClick={() => void handleRevoke()}
              className="ml-auto text-red-600 hover:bg-red-500/10 dark:text-red-400"
            >
              Thu hồi
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-2/50 px-3 py-2.5 text-[11.5px]">
            <span className="text-ink-soft">Cho phép người xem tải PDF xuống</span>
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(event) => setAllowDownload(event.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>

          <Button
            loading={busy}
            icon={<CloudUpload size={15} />}
            onClick={() => void handleCreate()}
            className="h-10 w-full justify-center text-[12.5px]"
          >
            {book.cloudStatus === 'synced' ? 'Tạo link rút gọn' : 'Tải lên đám mây & tạo link'}
          </Button>
        </div>
      )}
    </div>
  )
}

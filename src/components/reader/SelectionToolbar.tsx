import { useState, type CSSProperties } from 'react'
import { Copy, Languages, Sparkles, StickyNote, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import type { Highlight, HighlightColor } from '@/lib/types'
import type { SelectionPayload } from '@/lib/readerText'
import { HIGHLIGHT_COLORS, cn, formatNumber } from '@/lib/utils'

const COLORS = Object.entries(HIGHLIGHT_COLORS) as [
  HighlightColor,
  (typeof HIGHLIGHT_COLORS)[HighlightColor],
][]

interface SelectionToolbarProps {
  selection: SelectionPayload
  onCreate: (color: HighlightColor) => void
  onNote: () => void
  onCopy: () => void
  onTranslate?: () => void
  onAskAi?: () => void
}

export function SelectionToolbar({
  selection,
  onCreate,
  onNote,
  onCopy,
  onTranslate,
  onAskAi,
}: SelectionToolbarProps) {
  return (
    <div
      className="selection-toolbar"
      style={{
        left: selection.left,
        top: selection.top,
        transform: `translate(-50%, ${selection.below ? '0' : '-100%'})`,
      }}
      onPointerDown={(event) => event.preventDefault()}
      role="toolbar"
      aria-label="Tuỳ chọn cho đoạn văn đã chọn"
    >
      {COLORS.map(([id, color]) => (
        <button
          key={id}
          type="button"
          aria-label={`Highlight màu ${color.label}`}
          title={`Highlight ${color.label}`}
          className="selection-swatch"
          style={{ '--swatch': color.color } as CSSProperties}
          onClick={() => onCreate(id)}
        />
      ))}
      <span className="mx-1 h-5 w-px bg-line" />
      <button
        type="button"
        aria-label="Sao chép đoạn văn"
        title="Sao chép"
        onClick={onCopy}
        className="flex h-[30px] w-[30px] items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/[0.06] hover:text-ink"
      >
        <Copy size={14} />
      </button>
      <button
        type="button"
        aria-label="Thêm ghi chú cho đoạn văn"
        title="Ghi chú"
        onClick={onNote}
        className="flex h-[30px] w-[30px] items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-ink/[0.06] hover:text-ink"
      >
        <StickyNote size={14} />
      </button>
      {(onTranslate || onAskAi) && <span className="mx-1 h-5 w-px bg-line" />}
      {onTranslate && (
        <button
          type="button"
          aria-label="Dịch đoạn văn bằng AI"
          title="Dịch bằng AI"
          onClick={onTranslate}
          className="flex h-[30px] items-center gap-1 rounded-full px-2 text-[11px] font-semibold text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent-text"
        >
          <Languages size={13.5} />
          <span className="hidden sm:inline">Dịch</span>
        </button>
      )}
      {onAskAi && (
        <button
          type="button"
          aria-label="Hỏi AI về đoạn văn"
          title="Hỏi AI"
          onClick={onAskAi}
          className="flex h-[30px] items-center gap-1 rounded-full bg-accent-soft px-2.5 text-[11px] font-semibold text-accent-text transition-colors hover:bg-accent hover:text-white"
        >
          <Sparkles size={13} />
          <span>Hỏi AI</span>
        </button>
      )}
    </div>
  )
}

interface NoteDraftDialogProps {
  selection: SelectionPayload | null
  onClose: () => void
  onSave: (color: HighlightColor, note: string) => void
}

export function NoteDraftDialog({ selection, onClose, onSave }: NoteDraftDialogProps) {
  return (
    <NoteDraftInner
      key={selection ? `${selection.page}:${selection.text.slice(0, 32)}` : 'closed'}
      selection={selection}
      onClose={onClose}
      onSave={onSave}
    />
  )
}

function NoteDraftInner({ selection, onClose, onSave }: NoteDraftDialogProps) {
  const [note, setNote] = useState('')
  const [color, setColor] = useState<HighlightColor>('amber')

  return (
    <Modal
      open={Boolean(selection)}
      onClose={onClose}
      title="Ghi chú cho đoạn văn"
      description="Highlight và ghi lại suy nghĩ của bạn về đoạn này."
      size="md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Huỷ
          </Button>
          <Button size="sm" onClick={() => onSave(color, note.trim())}>
            Lưu ghi chú
          </Button>
        </>
      }
    >
      {selection && (
        <div className="space-y-4">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-2/60 py-3 pl-4 pr-3.5">
            <span
              className="absolute inset-y-2.5 left-1.5 w-[3px] rounded-full"
              style={{ background: HIGHLIGHT_COLORS[color].color }}
              aria-hidden="true"
            />
            <div className="max-h-32 overflow-y-auto pr-1 font-serif text-[12.5px] italic leading-relaxed text-ink-soft">
              “{selection.text}”
            </div>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">Màu highlight</p>
            <div className="mt-2 flex gap-2">
              {COLORS.map(([id, option]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Màu ${option.label}`}
                  aria-pressed={color === id}
                  onClick={() => setColor(id)}
                  className={cn(
                    'h-8 w-8 rounded-full border-2 transition-transform',
                    color === id ? 'scale-110 border-ink/50' : 'border-transparent hover:scale-105',
                  )}
                  style={{ background: option.color }}
                />
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Ghi chú
            </span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={4}
              autoFocus
              placeholder="Điều bạn muốn ghi nhớ, câu hỏi, hoặc liên hệ với ý tưởng khác…"
              className="w-full resize-none rounded-xl border border-line bg-surface-2 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink outline-none transition placeholder:text-muted/60 focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
            />
          </label>
        </div>
      )}
    </Modal>
  )
}

interface EditHighlightDialogProps {
  highlight: Highlight | null
  onClose: () => void
  onSave: (color: HighlightColor, note: string) => void
  onDelete: () => void
}

export function EditHighlightDialog({ highlight, onClose, onSave, onDelete }: EditHighlightDialogProps) {
  return (
    <EditHighlightInner
      key={highlight?.id ?? 'closed'}
      highlight={highlight}
      onClose={onClose}
      onSave={onSave}
      onDelete={onDelete}
    />
  )
}

function EditHighlightInner({ highlight, onClose, onSave, onDelete }: EditHighlightDialogProps) {
  const [note, setNote] = useState(highlight?.note ?? '')
  const [color, setColor] = useState<HighlightColor>(highlight?.color ?? 'amber')

  return (
    <Modal
      open={Boolean(highlight)}
      onClose={onClose}
      title="Đoạn highlight"
      description={highlight ? `Trang ${formatNumber(highlight.page)}` : undefined}
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon={<Trash2 size={13} />}
            onClick={onDelete}
            className="mr-auto text-red-600 hover:bg-red-500/10 dark:text-red-400"
          >
            Xoá
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Huỷ
          </Button>
          <Button size="sm" onClick={() => onSave(color, note.trim())}>
            Lưu
          </Button>
        </>
      }
    >
      {highlight && (
        <div className="space-y-4">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-2/60 py-3 pl-4 pr-3.5">
            <span
              className="absolute inset-y-2.5 left-1.5 w-[3px] rounded-full"
              style={{ background: HIGHLIGHT_COLORS[color].color }}
              aria-hidden="true"
            />
            <div className="max-h-40 overflow-y-auto pr-1 font-serif text-[12.5px] italic leading-relaxed text-ink-soft">
              “{highlight.text}”
            </div>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">Màu highlight</p>
            <div className="mt-2 flex gap-2">
              {COLORS.map(([id, option]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Màu ${option.label}`}
                  aria-pressed={color === id}
                  onClick={() => setColor(id)}
                  className={cn(
                    'h-8 w-8 rounded-full border-2 transition-transform',
                    color === id ? 'scale-110 border-ink/50' : 'border-transparent hover:scale-105',
                  )}
                  style={{ background: option.color }}
                />
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
              Ghi chú
            </span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={4}
              placeholder="Thêm ghi chú cho đoạn highlight…"
              className="w-full resize-none rounded-xl border border-line bg-surface-2 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink outline-none transition placeholder:text-muted/60 focus:border-accent/40 focus:ring-2 focus:ring-accent/10"
            />
          </label>
        </div>
      )}
    </Modal>
  )
}

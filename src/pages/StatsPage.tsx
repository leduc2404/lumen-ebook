import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  ArrowRight,
  BarChart3,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Clock,
  Flame,
  Highlighter,
  Library,
  Sparkles,
  TrendingUp,
} from 'lucide-react'
import { BookCover } from '@/components/ui/BookCover'
import { useAuth } from '@/lib/authContext'
import { db, getBooksForOwner } from '@/lib/db'
import type { Book, ReadingSession } from '@/lib/types'
import {
  cn,
  dateKey,
  formatMinutes,
  formatNumber,
  formatPercent,
  greeting,
  relativeTime,
  shortDate,
  todayLongLabel,
  weekdayShort,
} from '@/lib/utils'

type Range = 7 | 30

interface StatsData {
  books: Book[]
  sessions: ReadingSession[]
  bookmarks: number
  highlights: number
}

const EMPTY_DATA: StatsData = { books: [], sessions: [], bookmarks: 0, highlights: 0 }

export function StatsPage() {
  const { ownerId } = useAuth()
  const [range, setRange] = useState<Range>(7)
  const [todayMs] = useState(() => Date.now())
  const data = useLiveQuery<StatsData>(async () => {
    const books = await getBooksForOwner(ownerId)
    const ownedIds = new Set(books.map((book) => book.id))
    const [allSessions, allBookmarks, allHighlights] = await Promise.all([
      db.sessions.toArray(),
      db.bookmarks.toArray(),
      db.highlights.toArray(),
    ])
    const sessions = allSessions.filter((s) => ownedIds.has(s.bookId))
    const bookmarks = allBookmarks.filter((b) => ownedIds.has(b.bookId)).length
    const highlights = allHighlights.filter((h) => ownedIds.has(h.bookId)).length
    return { books, sessions, bookmarks, highlights }
  }, [ownerId])
  const ready = Boolean(data)
  const { books, sessions, bookmarks, highlights } = data ?? EMPTY_DATA

  useEffect(() => {
    document.title = 'Thống kê — Lumen'
  }, [])

  const bookMap = useMemo(() => new Map(books.map((book) => [book.id, book])), [books])

  const sessionStats = useMemo(() => {
    const byDate = new Map<string, number>()
    const byBook = new Map<string, number>()
    let totalSeconds = 0
    let bestDay = { date: '', seconds: 0 }

    for (const session of sessions) {
      if (session.seconds <= 0) continue
      totalSeconds += session.seconds
      byDate.set(session.date, (byDate.get(session.date) ?? 0) + session.seconds)
      byBook.set(session.bookId, (byBook.get(session.bookId) ?? 0) + session.seconds)
      if ((byDate.get(session.date) ?? 0) > bestDay.seconds) {
        bestDay = { date: session.date, seconds: byDate.get(session.date) ?? 0 }
      }
    }

    let streak = 0
    const cursor = new Date(todayMs)
    if (!byDate.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1)
    while (byDate.has(dateKey(cursor))) {
      streak += 1
      cursor.setDate(cursor.getDate() - 1)
    }

    return { byDate, byBook, totalSeconds, bestDay, streak, activeDays: byDate.size }
  }, [sessions, todayMs])

  const series = useMemo(() => {
    const result: { key: string; date: Date; label: string; seconds: number }[] = []
    for (let offset = range - 1; offset >= 0; offset -= 1) {
      const date = new Date(todayMs)
      date.setHours(12, 0, 0, 0)
      date.setDate(date.getDate() - offset)
      const key = dateKey(date)
      result.push({
        key,
        date,
        label: range === 7 ? weekdayShort(date) : String(date.getDate()),
        seconds: sessionStats.byDate.get(key) ?? 0,
      })
    }
    return result
  }, [range, sessionStats.byDate, todayMs])

  const rangeSeconds = series.reduce((total, day) => total + day.seconds, 0)
  const maxSeconds = Math.max(...series.map((day) => day.seconds), 1)
  const todayKey = dateKey()
  const pagesTraversed = books.reduce((total, book) => total + book.progress.page, 0)
  const finished = books.filter((book) => book.status === 'finished')
  const reading = books
    .filter((book) => book.status === 'reading')
    .sort((a, b) => b.progress.updatedAt - a.progress.updatedAt)
  const recentlyFinished = [...finished]
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .slice(0, 4)

  const topBooks = useMemo(
    () =>
      [...sessionStats.byBook.entries()]
        .map(([bookId, seconds]) => ({ book: bookMap.get(bookId), seconds }))
        .filter((item): item is { book: Book; seconds: number } => Boolean(item.book))
        .sort((a, b) => b.seconds - a.seconds)
        .slice(0, 5),
    [sessionStats.byBook, bookMap],
  )
  const maxBookSeconds = Math.max(...topBooks.map((item) => item.seconds), 1)

  const last14 = useMemo(() => {
    const days: { key: string; active: boolean; seconds: number; label: string }[] = []
    for (let offset = 13; offset >= 0; offset -= 1) {
      const date = new Date(todayMs)
      date.setDate(date.getDate() - offset)
      const key = dateKey(date)
      days.push({
        key,
        active: sessionStats.byDate.has(key),
        seconds: sessionStats.byDate.get(key) ?? 0,
        label: new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit' }).format(date),
      })
    }
    return days
  }, [sessionStats.byDate, todayMs])

  if (!ready) return <StatsSkeleton />

  const hasBooks = books.length > 0
  const hasSessions = sessionStats.totalSeconds > 0

  return (
    <div className="relative mx-auto w-full max-w-[1500px] px-4 pb-16 pt-5 sm:px-6 sm:pt-7 lg:px-8 lg:pb-10 xl:px-10">
      <header className="animate-rise border-b border-line pb-5">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.18em] text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_0_3px_var(--accent-soft)]" />
              {todayLongLabel()}
            </p>
            <h1 className="mt-2.5 font-display text-[30px] font-semibold leading-[1.08] tracking-[-0.025em] text-ink sm:text-[38px]">
              Nhật ký đọc
            </h1>
            <p className="mt-2 text-[13px] text-muted">
              {greeting()} — đây là nhịp đọc của bạn trong thời gian qua.
            </p>
          </div>

          <div className="flex w-fit items-center rounded-full border border-line bg-surface/60 p-0.5">
            {([7, 30] as Range[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setRange(value)}
                aria-pressed={range === value}
                className={cn(
                  'h-8 rounded-full px-3.5 text-[10.5px] font-semibold transition-all',
                  range === value ? 'bg-ink text-shell shadow-sm' : 'text-muted hover:text-ink',
                )}
              >
                {value} ngày
              </button>
            ))}
          </div>
        </div>
      </header>

      {!hasBooks ? (
        <EmptyStats />
      ) : (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 lg:mt-8 lg:grid-cols-4 lg:gap-4">
            <StatTile
              icon={Clock}
              label="Thời gian đọc"
              value={hasSessions ? formatMinutes(rangeSeconds) : '0 phút'}
              hint={`${formatMinutes(rangeSeconds / range)} mỗi ngày`}
              delay={0}
            />
            <StatTile
              icon={Flame}
              label="Chuỗi ngày"
              value={`${formatNumber(sessionStats.streak)} ngày`}
              hint={
                sessionStats.streak > 0
                  ? 'Đang giữ nhịp đọc đều'
                  : 'Đọc hôm nay để bắt đầu chuỗi'
              }
              delay={1}
              accent={sessionStats.streak > 0}
            />
            <StatTile
              icon={BookOpen}
              label="Trang đã đọc"
              value={formatNumber(pagesTraversed)}
              hint={`Trên ${formatNumber(books.length)} cuốn sách`}
              delay={2}
            />
            <StatTile
              icon={CheckCircle2}
              label="Hoàn thành"
              value={formatNumber(finished.length)}
              hint={`${formatNumber(reading.length)} cuốn đang đọc`}
              delay={3}
            />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <section
              className="editorial-card animate-rise overflow-hidden rounded-[22px] p-5 sm:p-6 lg:col-span-2"
              style={{ animationDelay: '120ms' }}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">
                    <TrendingUp size={15} className="text-accent-text" />
                    Nhịp đọc {range} ngày
                  </h2>
                  <p className="mt-1 text-[10.5px] text-muted">
                    {hasSessions
                      ? `${formatMinutes(rangeSeconds)} trong ${formatNumber(
                          series.filter((day) => day.seconds > 0).length,
                        )} ngày có đọc`
                      : 'Chưa có phiên đọc nào — mở một cuốn sách để bắt đầu.'}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[18px] font-semibold leading-none tracking-[-0.03em] text-ink">
                    {formatMinutes(rangeSeconds / range)}
                  </p>
                  <p className="mt-1 text-[9px] uppercase tracking-[0.12em] text-muted">trung bình / ngày</p>
                </div>
              </div>

              <div className="relative mt-6">
                <div className="pointer-events-none absolute inset-x-0 top-0 h-[168px]">
                  {[0, 1, 2, 3].map((line) => (
                    <div
                      key={line}
                      className="absolute inset-x-0 border-t border-dashed border-line/70"
                      style={{ top: `${line * 33.33}%` }}
                    />
                  ))}
                </div>

                <div className="relative flex h-[168px] items-end gap-[3px] sm:gap-1.5">
                  {series.map((day) => {
                    const height = day.seconds > 0 ? Math.max(4, (day.seconds / maxSeconds) * 150) : 3
                    const isToday = day.key === todayKey
                    return (
                      <div key={day.key} className="group relative flex h-full flex-1 items-end">
                        <div
                          className={cn(
                            'w-full rounded-t-[4px] transition-all duration-500',
                            day.seconds === 0
                              ? 'bg-ink/[0.07]'
                              : isToday
                                ? 'accent-gradient'
                                : 'bg-accent/35 group-hover:bg-accent/50',
                          )}
                          style={{ height: `${height}px` }}
                          title={`${shortDate(day.key)} · ${formatMinutes(day.seconds)}`}
                        />
                        <span className="pointer-events-none absolute -top-1 left-1/2 z-10 hidden -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-full border border-line bg-elevated px-2 py-1 text-[9px] font-medium text-ink shadow-lg group-hover:block">
                          {formatMinutes(day.seconds)}
                        </span>
                      </div>
                    )
                  })}
                </div>

                <div className="mt-2 flex items-center gap-[3px] sm:gap-1.5">
                  {series.map((day, index) => {
                    const show = range === 7 || index % 5 === 0 || index === series.length - 1
                    return (
                      <span
                        key={day.key}
                        className={cn(
                          'flex-1 text-center text-[8.5px] tabular-nums',
                          day.key === todayKey ? 'font-semibold text-accent-text' : 'text-muted/75',
                        )}
                      >
                        {show ? day.label : ''}
                      </span>
                    )
                  })}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line/70 pt-3 text-[9.5px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full accent-gradient" /> Hôm nay
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-accent/35" /> Ngày có đọc
                </span>
                <span className="ml-auto tabular-nums">Tốt nhất: {formatMinutes(maxSeconds)}</span>
              </div>
            </section>

            <section
              className="editorial-card animate-rise relative isolate overflow-hidden rounded-[22px] p-5 sm:p-6"
              style={{ animationDelay: '180ms' }}
            >
              <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-amber-500/12 blur-3xl" />
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-display text-[17px] font-semibold tracking-[-0.015em] text-ink">
                    <Flame size={15} className="text-amber-600 dark:text-amber-400" />
                    Chuỗi đọc
                  </h2>
                  <p className="mt-1 text-[11.5px] text-muted">
                    {sessionStats.streak > 0
                      ? 'Một thói quen nhỏ, một trí nhớ lớn.'
                      : 'Ngày đọc đầu tiên đang chờ bạn.'}
                  </p>
                </div>
                <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-amber-700 dark:text-amber-300">
                  {sessionStats.streak > 0 ? 'Đang giữ' : 'Bắt đầu'}
                </span>
              </div>

              <div className="mt-5 flex items-end gap-2">
                <span className="font-display text-[52px] font-semibold leading-none tracking-[-0.04em] text-ink">
                  {sessionStats.streak}
                </span>
                <span className="pb-1.5 text-[12px] text-muted">ngày liên tiếp</span>
              </div>

              <div className="mt-5 flex flex-wrap gap-1.5">
                {last14.map((day) => (
                  <span
                    key={day.key}
                    title={`${day.label} · ${formatMinutes(day.seconds)}`}
                    className={cn(
                      'h-5 w-5 rounded-[6px] border',
                      day.active
                        ? day.key === todayKey
                          ? 'accent-gradient border-transparent'
                          : 'border-transparent bg-accent/30'
                        : 'border-line/80 bg-surface-2/50',
                    )}
                  />
                ))}
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-line/70 pt-4">
                <div>
                  <dt className="text-[9px] uppercase tracking-[0.12em] text-muted">Ngày có đọc</dt>
                  <dd className="mt-1 text-[15px] font-semibold text-ink">
                    {formatNumber(sessionStats.activeDays)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[9px] uppercase tracking-[0.12em] text-muted">Kỷ lục một ngày</dt>
                  <dd className="mt-1 text-[15px] font-semibold text-ink">
                    {sessionStats.bestDay.seconds > 0 ? formatMinutes(sessionStats.bestDay.seconds) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[9px] uppercase tracking-[0.12em] text-muted">Tổng thời gian</dt>
                  <dd className="mt-1 text-[15px] font-semibold text-ink">
                    {hasSessions ? formatMinutes(sessionStats.totalSeconds) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[9px] uppercase tracking-[0.12em] text-muted">Ghi chú</dt>
                  <dd className="mt-1 flex items-center gap-2 text-[15px] font-semibold text-ink">
                    {formatNumber(highlights)}
                    <span className="flex items-center gap-1 text-[9.5px] font-medium text-muted">
                      <Bookmark size={10} /> {formatNumber(bookmarks)}
                    </span>
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          {!hasSessions && (
            <section className="mt-4 flex flex-col items-start gap-4 rounded-[22px] border border-accent/20 bg-accent-soft/40 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent text-white shadow-[0_10px_24px_-12px_var(--accent)]">
                  <Sparkles size={17} />
                </span>
                <div>
                  <p className="text-[13px] font-semibold text-ink">Chưa có phiên đọc nào</p>
                  <p className="mt-1 max-w-lg text-[11px] leading-relaxed text-muted">
                    Mở một cuốn sách và đọc vài phút. Lumen sẽ tự ghi nhận thời gian, tiến độ và vẽ
                    nên nhật ký đọc của bạn tại đây.
                  </p>
                </div>
              </div>
              <Link
                to="/"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-ink px-4 text-[11px] font-semibold text-shell transition-opacity hover:opacity-90"
              >
                Mở thư viện <ArrowRight size={13} />
              </Link>
            </section>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <InsightCard
              title="Đọc nhiều nhất"
              icon={BarChart3}
              delay={220}
              action={
                hasSessions ? (
                  <span className="text-[9.5px] text-muted">Theo thời gian đọc</span>
                ) : (
                  <span className="text-[9.5px] text-muted">Chưa có dữ liệu</span>
                )
              }
            >
              {topBooks.length > 0 ? (
                <div className="space-y-3.5">
                  {topBooks.map(({ book, seconds }, index) => (
                    <Link
                      key={book.id}
                      to={`/read/${book.id}`}
                      className="group flex items-center gap-3"
                    >
                      <span className="w-3 shrink-0 text-[10px] font-semibold tabular-nums text-muted/60">
                        {index + 1}
                      </span>
                      <div className="h-11 w-[34px] shrink-0 overflow-hidden rounded-[5px] border border-black/[0.06] dark:border-white/10">
                        <BookCover book={book} compact />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11.5px] font-semibold text-ink transition-colors group-hover:text-accent-text">
                          {book.title}
                        </p>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1 flex-1 overflow-hidden rounded-full bg-ink/[0.08]">
                            <div
                              className="h-full rounded-full bg-accent/70"
                              style={{ width: `${Math.max(3, (seconds / maxBookSeconds) * 100)}%` }}
                            />
                          </div>
                          <span className="shrink-0 text-[8.5px] tabular-nums text-muted">
                            {formatMinutes(seconds)}
                          </span>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                <QuietHint icon={Clock} text="Thời gian đọc từng cuốn sách sẽ xuất hiện ở đây." />
              )}
            </InsightCard>

            <InsightCard
              title="Đang đọc"
              icon={BookOpen}
              delay={260}
              action={
                reading.length > 0 ? (
                  <Link to="/?shelf=reading" className="text-[9.5px] font-medium text-accent-text">
                    Xem tất cả
                  </Link>
                ) : null
              }
            >
              {reading.length > 0 ? (
                <div className="space-y-3">
                  {reading.slice(0, 4).map((book) => (
                    <Link
                      key={book.id}
                      to={`/read/${book.id}`}
                      className="group flex items-center gap-3 rounded-xl p-1 -m-1 transition-colors hover:bg-ink/[0.035]"
                    >
                      <div className="h-11 w-[34px] shrink-0 overflow-hidden rounded-[5px] border border-black/[0.06] dark:border-white/10">
                        <BookCover book={book} compact />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11.5px] font-semibold text-ink">{book.title}</p>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1 flex-1 overflow-hidden rounded-full bg-ink/[0.08]">
                            <div
                              className="h-full rounded-full bg-accent transition-[width] duration-500"
                              style={{ width: `${Math.max(2, book.progress.percent * 100)}%` }}
                            />
                          </div>
                          <span className="shrink-0 text-[8.5px] tabular-nums text-muted">
                            {formatPercent(book.progress.percent)}
                          </span>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              ) : (
                <QuietHint icon={BookOpen} text="Không có sách nào đang đọc dở." />
              )}
            </InsightCard>

            <InsightCard
              title="Vừa hoàn thành"
              icon={CheckCircle2}
              delay={300}
              action={
                finished.length > 0 ? (
                  <Link to="/?shelf=finished" className="text-[9.5px] font-medium text-accent-text">
                    Xem tất cả
                  </Link>
                ) : null
              }
            >
              {recentlyFinished.length > 0 ? (
                <div className="space-y-3">
                  {recentlyFinished.map((book) => (
                    <Link
                      key={book.id}
                      to={`/read/${book.id}`}
                      className="group flex items-center gap-3"
                    >
                      <div className="h-11 w-[34px] shrink-0 overflow-hidden rounded-[5px] border border-black/[0.06] dark:border-white/10">
                        <BookCover book={book} compact />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11.5px] font-semibold text-ink">{book.title}</p>
                        <p className="mt-0.5 text-[9px] text-muted">
                          {relativeTime(book.finishedAt ?? book.progress.updatedAt)} ·{' '}
                          {formatNumber(book.pageCount)} trang
                        </p>
                      </div>
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />
                    </Link>
                  ))}
                </div>
              ) : (
                <QuietHint icon={CheckCircle2} text="Đọc hết một cuốn sách để ăn mừng tại đây." />
              )}
            </InsightCard>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <MiniStat
              icon={Highlighter}
              value={formatNumber(highlights)}
              label="Đoạn highlight"
              hint="Những câu bạn muốn giữ lại"
            />
            <MiniStat
              icon={Bookmark}
              value={formatNumber(bookmarks)}
              label="Dấu trang"
              hint={`${formatNumber(reading.length)} cuốn đang chờ đọc tiếp`}
            />
          </div>

          <p className="mt-8 flex items-center justify-center gap-2 text-center text-[9.5px] uppercase tracking-[0.16em] text-muted/60">
            <Library size={11} />
            Số liệu được tính từ các phiên đọc trên thiết bị này
          </p>
        </>
      )}
    </div>
  )
}

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
  delay = 0,
  accent = false,
}: {
  icon: ComponentType<{ size?: number | string; className?: string; strokeWidth?: number }>
  label: string
  value: string
  hint: string
  delay?: number
  accent?: boolean
}) {
  return (
    <div
      className="editorial-card animate-rise rounded-[20px] p-4 transition-colors hover:border-ink/15 sm:p-4.5"
      style={{ animationDelay: `${140 + delay * 45}ms` }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted">
          {label}
        </span>
        <span
          className={cn(
            'flex h-7 w-7 items-center justify-center rounded-full',
            accent ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-accent-soft text-accent-text',
          )}
        >
          <Icon size={14} />
        </span>
      </div>
      <p className="mt-3 truncate font-display text-[23px] font-semibold leading-none tracking-[-0.02em] text-ink sm:text-[26px]">
        {value}
      </p>
      <p className="mt-2 truncate text-[11px] text-muted">{hint}</p>
    </div>
  )
}

function InsightCard({
  title,
  icon: Icon,
  action,
  delay = 0,
  children,
}: {
  title: string
  icon: ComponentType<{ size?: number | string; className?: string }>
  action?: ReactNode
  delay?: number
  children: ReactNode
}) {
  return (
    <section
      className="editorial-card animate-rise rounded-[22px] p-5 sm:p-5.5"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-display text-[16px] font-semibold tracking-[-0.015em] text-ink">
          <Icon size={15} className="text-accent-text" />
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function QuietHint({
  icon: Icon,
  text,
}: {
  icon: ComponentType<{ size?: number | string; className?: string }>
  text: string
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-line/80 px-4 py-8 text-center">
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink/[0.04] text-muted">
        <Icon size={16} />
      </span>
      <p className="max-w-[220px] text-[10.5px] leading-relaxed text-muted">{text}</p>
    </div>
  )
}

function MiniStat({
  icon: Icon,
  value,
  label,
  hint,
}: {
  icon: ComponentType<{ size?: number | string; className?: string }>
  value: string
  label: string
  hint: string
}) {
  return (
    <div className="editorial-card flex items-center gap-4 rounded-[22px] p-4 sm:p-5">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
        <Icon size={19} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="font-display text-[23px] font-semibold leading-none tracking-[-0.025em] text-ink">
            {value}
          </span>
          <span className="text-[11px] font-medium text-muted">{label}</span>
        </div>
        <p className="mt-1.5 truncate text-[10.5px] text-muted">{hint}</p>
      </div>
    </div>
  )
}

function EmptyStats() {
  return (
    <section className="editorial-card mt-8 animate-rise rounded-[28px] p-8 text-center sm:p-12">
      <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-[22px] accent-gradient text-white shadow-[0_18px_40px_-14px_var(--accent)]">
        <BarChart3 size={26} />
      </span>
      <h2 className="mt-5 text-[22px] font-semibold tracking-[-0.03em] text-ink sm:text-[26px]">
        Nhật ký đọc bắt đầu từ trang đầu tiên
      </h2>
      <p className="mx-auto mt-2.5 max-w-md text-[12px] leading-relaxed text-muted">
        Thêm một tệp PDF, đọc vài phút mỗi ngày. Lumen ghi nhận thời gian, số trang, highlight và
        dựng biểu đồ thói quen đọc cho riêng bạn.
      </p>
      <Link
        to="/"
        className="mt-6 inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[12.5px] font-medium text-white shadow-[0_14px_34px_-16px_var(--accent)] transition-colors hover:bg-accent-hover"
      >
        Mở thư viện <ArrowRight size={15} />
      </Link>
      <div className="mx-auto mt-8 grid max-w-lg grid-cols-3 gap-3 text-left">
        {[
          { icon: Clock, label: 'Thời gian đọc' },
          { icon: Flame, label: 'Chuỗi ngày' },
          { icon: BarChart3, label: 'Nhịp đọc' },
        ].map((item) => (
          <div key={item.label} className="rounded-2xl border border-line/70 bg-surface/50 p-3">
            <item.icon size={15} className="text-accent-text" />
            <p className="mt-2 text-[10px] font-medium text-ink-soft">{item.label}</p>
            <div className="mt-2 h-1 w-full rounded-full bg-ink/[0.06]">
              <div className="h-full w-1/3 rounded-full bg-accent/30" />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function StatsSkeleton() {
  return (
    <div className="relative mx-auto w-full max-w-[1500px] px-4 pb-16 pt-5 sm:px-6 sm:pt-7 lg:px-8">
      <div className="skeleton h-16 w-64 rounded-2xl" />
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="skeleton h-[96px] rounded-[20px]" />
        ))}
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="skeleton h-[320px] rounded-[24px] lg:col-span-2" />
        <div className="skeleton h-[320px] rounded-[24px]" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="skeleton h-[220px] rounded-[24px]" />
        ))}
      </div>
    </div>
  )
}

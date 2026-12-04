import type { AiConfig } from '@/lib/aiConfig'
import {
  chatCompletion,
  type AiChatPayloadMessage,
  type AiToolDefinition,
} from '@/lib/aiClient'
import type { AiChatMessage, Book, TocItem } from '@/lib/types'
import { clamp } from '@/lib/utils'

export interface PdfAgentContext {
  book: Book
  numPages: number
  currentPage: number
  toc: TocItem[] | null
  getPageText: (page: number) => Promise<string>
  searchPages: (query: string) => Promise<{ page: number; snippet: string }[]>
  jumpToPage: (page: number) => void
  addBookmark: (page: number, label: string) => Promise<void>
  startTranslation: (opts: {
    scope: 'current' | 'range' | 'all'
    targetLang: string
    fromPage?: number
    toPage?: number
    switchToReflow?: boolean
  }) => void
  transformPageBlocks: (
    page: number,
    instruction: string,
    targetLang: string,
  ) => Promise<{ updatedBlocks: number }>
  restoreOriginal: (lang?: string) => Promise<void>
  getTranslationStatus: () => {
    translatedCount: number
    totalPages: number
    lang: string
    display: 'original' | 'translated' | 'bilingual'
    running: boolean
  }
}

export interface PdfAiTurnCallbacks {
  onToken?: (fullText: string) => void
  onToolStatus?: (status: string | null) => void
  signal?: AbortSignal
}

export const PDF_AGENT_TOOLS: AiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_book_overview',
      description:
        'Lấy thông tin tổng quan cuốn sách (tựa đề, tác giả, tổng số trang, trang hiện tại, mục lục, trạng thái bản dịch).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_pages',
      description:
        'Đọc nội dung văn bản sạch của một trang hoặc dải trang trong PDF (tối đa 6 trang mỗi lần gọi).',
      parameters: {
        type: 'object',
        properties: {
          fromPage: { type: 'integer', description: 'Trang bắt đầu (1..numPages)' },
          toPage: { type: 'integer', description: 'Trang kết thúc (tuỳ chọn, mặc định = fromPage)' },
        },
        required: ['fromPage'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_book',
      description:
        'Tìm kiếm từ khoá hoặc khái niệm trong toàn bộ cuốn PDF (hỗ trợ tiếng Việt có dấu và không dấu).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Từ khoá hoặc cụm từ cần tìm' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'jump_to_page',
      description: 'Điều hướng trình đọc nhảy ngay đến một trang cụ thể.',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'integer', description: 'Số trang cần mở (1..numPages)' },
        },
        required: ['page'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_bookmark',
      description: 'Tạo dấu trang (bookmark) tại một trang quan trọng kèm nhãn ngắn gọn.',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'integer', description: 'Số trang cần đánh dấu' },
          label: { type: 'string', description: 'Nhãn ngắn gọn mô tả nội dung trang' },
        },
        required: ['page', 'label'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'translate_book',
      description:
        'Dịch trang hiện tại, một khoảng trang, hoặc TOÀN BỘ cuốn sách sang ngôn ngữ đích và tự động thay thế hiển thị trực tiếp ở chế độ Văn bản (Reflow). Dùng công cụ này mỗi khi người dùng yêu cầu dịch trang, dịch chương hoặc dịch cả sách.',
      parameters: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['current', 'range', 'all'],
            description: 'current = trang hiện tại, range = khoảng trang, all = cả cuốn sách',
          },
          targetLang: {
            type: 'string',
            description: 'Ngôn ngữ đích, ví dụ: "Tiếng Việt", "English", "日本語"',
          },
          fromPage: { type: 'integer', description: 'Trang bắt đầu (khi scope = range)' },
          toPage: { type: 'integer', description: 'Trang kết thúc (khi scope = range)' },
        },
        required: ['scope', 'targetLang'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'transform_page',
      description:
        'Biến đổi, viết lại dễ hiểu hơn, rút gọn hoặc chuẩn hoá nội dung văn bản của một trang (hoặc tối đa 3 trang) và thay thế trực tiếp trong chế độ Văn bản (Reflow).',
      parameters: {
        type: 'object',
        properties: {
          fromPage: { type: 'integer', description: 'Trang bắt đầu' },
          toPage: { type: 'integer', description: 'Trang kết thúc (tuỳ chọn, tối đa +2 trang)' },
          instruction: {
            type: 'string',
            description: 'Yêu cầu biến đổi cụ thể (ví dụ: viết lại dễ hiểu, tóm gọn ý chính, biên tập mượt hơn)',
          },
        },
        required: ['fromPage', 'instruction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'restore_original',
      description: 'Khôi phục văn bản gốc của sách (xoá bản dịch/bản biến đổi đang hiển thị).',
      parameters: { type: 'object', properties: {} },
    },
  },
]

function flattenToc(items: TocItem[] | null, limit = 36): string {
  if (!items || items.length === 0) return 'Không có mục lục.'
  const lines: string[] = []
  const walk = (list: TocItem[]) => {
    for (const item of list) {
      if (lines.length >= limit) return
      const indent = '  '.repeat(Math.min(item.depth, 3))
      lines.push(`${indent}- ${item.title}${item.page ? ` [Trang ${item.page}]` : ''}`)
      if (item.children.length > 0) walk(item.children)
    }
  }
  walk(items)
  return lines.join('\n')
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

async function executePdfTool(
  name: string,
  argsRaw: string,
  ctx: PdfAgentContext,
  defaultLang: string,
  onStatus?: (status: string | null) => void,
): Promise<{ output: string; note: string }> {
  const args = safeJsonParse(argsRaw)

  switch (name) {
    case 'get_book_overview': {
      onStatus?.('Đang kiểm tra tổng quan sách…')
      const status = ctx.getTranslationStatus()
      return {
        note: 'Xem tổng quan sách',
        output: JSON.stringify({
          title: ctx.book.title,
          author: ctx.book.author,
          numPages: ctx.numPages,
          currentPage: ctx.currentPage,
          toc: flattenToc(ctx.toc, 40),
          translation: status,
        }),
      }
    }

    case 'read_pages': {
      const from = clamp(Number(args.fromPage) || ctx.currentPage, 1, ctx.numPages)
      const requestedTo = Number(args.toPage) || from
      const to = clamp(Math.max(from, Math.min(requestedTo, from + 5)), 1, ctx.numPages)
      onStatus?.(from === to ? `Đang đọc trang ${from}…` : `Đang đọc trang ${from}–${to}…`)
      const parts: string[] = []
      let totalChars = 0
      for (let p = from; p <= to; p += 1) {
        const text = (await ctx.getPageText(p)).trim()
        const clipped = text.length > 4200 ? `${text.slice(0, 4200)}…` : text
        parts.push(`=== TRANG ${p} ===\n${clipped || '(Trang trống hoặc ảnh quét không có chữ)'}`)
        totalChars += clipped.length
        if (totalChars > 14_000) break
      }
      return {
        note: from === to ? `Đọc trang ${from}` : `Đọc trang ${from}–${to}`,
        output: parts.join('\n\n'),
      }
    }

    case 'search_book': {
      const query = String(args.query ?? '').trim()
      if (!query) return { note: 'Tìm kiếm trống', output: 'Thiếu từ khoá tìm kiếm.' }
      onStatus?.(`Đang tìm “${query}” trong sách…`)
      const hits = await ctx.searchPages(query)
      const top = hits.slice(0, 12)
      return {
        note: `Tìm “${query}” (${hits.length} kết quả)`,
        output:
          top.length === 0
            ? `Không tìm thấy "${query}" trong ${ctx.numPages} trang.`
            : JSON.stringify({
                totalMatches: hits.length,
                samples: top.map((h) => ({ page: h.page, snippet: h.snippet })),
              }),
      }
    }

    case 'jump_to_page': {
      const page = clamp(Number(args.page) || ctx.currentPage, 1, ctx.numPages)
      onStatus?.(`Đang chuyển đến trang ${page}…`)
      ctx.jumpToPage(page)
      return {
        note: `Chuyển tới trang ${page}`,
        output: `Đã mở trang ${page}/${ctx.numPages}.`,
      }
    }

    case 'create_bookmark': {
      const page = clamp(Number(args.page) || ctx.currentPage, 1, ctx.numPages)
      const label = String(args.label ?? `Trang ${page}`).trim().slice(0, 80) || `Trang ${page}`
      onStatus?.(`Đang tạo dấu trang ${page}…`)
      await ctx.addBookmark(page, label)
      return {
        note: `Đánh dấu trang ${page}`,
        output: `Đã lưu dấu trang tại trang ${page} với nhãn "${label}".`,
      }
    }

    case 'translate_book': {
      const rawScope = String(args.scope ?? 'all')
      const scope: 'current' | 'range' | 'all' =
        rawScope === 'current' || rawScope === 'range' || rawScope === 'all' ? rawScope : 'all'
      const targetLang = String(args.targetLang ?? defaultLang).trim() || defaultLang
      const fromPage = args.fromPage ? clamp(Number(args.fromPage), 1, ctx.numPages) : undefined
      const toPage = args.toPage ? clamp(Number(args.toPage), 1, ctx.numPages) : undefined

      const label =
        scope === 'all'
          ? `Dịch cả sách → ${targetLang}`
          : scope === 'current'
            ? `Dịch trang ${ctx.currentPage} → ${targetLang}`
            : `Dịch trang ${fromPage ?? ctx.currentPage}–${toPage ?? fromPage ?? ctx.currentPage} → ${targetLang}`

      onStatus?.(`Đang kích hoạt: ${label}…`)
      ctx.startTranslation({
        scope,
        targetLang,
        fromPage,
        toPage,
        switchToReflow: true,
      })

      return {
        note: label,
        output: `Đã bắt đầu dịch (${scope}) sang "${targetLang}" và chuyển sang chế độ Văn bản (Reflow). Các trang sẽ tự động thay thế ngay khi dịch xong, bắt đầu từ trang hiện tại (${ctx.currentPage}). Người dùng có thể chuyển qua lại Bản dịch / Song ngữ / Bản gốc ngay trên thanh công cụ.`,
      }
    }

    case 'transform_page': {
      const from = clamp(Number(args.fromPage) || ctx.currentPage, 1, ctx.numPages)
      const requestedTo = Number(args.toPage) || from
      const to = clamp(Math.max(from, Math.min(requestedTo, from + 2)), 1, ctx.numPages)
      const instruction = String(args.instruction ?? '').trim() || 'Viết lại rõ ràng, mạch lạc hơn'
      let totalBlocks = 0
      for (let p = from; p <= to; p += 1) {
        onStatus?.(`Đang biên tập trực tiếp trang ${p}…`)
        const res = await ctx.transformPageBlocks(p, instruction, defaultLang)
        totalBlocks += res.updatedBlocks
      }
      return {
        note: from === to ? `Biên tập trang ${from}` : `Biên tập trang ${from}–${to}`,
        output: `Đã cập nhật trực tiếp ${totalBlocks} đoạn văn ở trang ${from}${to > from ? `–${to}` : ''} trong chế độ Văn bản (Reflow).`,
      }
    }

    case 'restore_original': {
      onStatus?.('Đang khôi phục bản gốc…')
      await ctx.restoreOriginal()
      return {
        note: 'Khôi phục bản gốc',
        output: 'Đã khôi phục hiển thị văn bản gốc của cuốn PDF.',
      }
    }

    default:
      return {
        note: name,
        output: `Không hỗ trợ công cụ "${name}".`,
      }
  }
}

function buildSystemPrompt(ctx: PdfAgentContext, currentPageSnippet: string, defaultLang: string) {
  const status = ctx.getTranslationStatus()
  return [
    'Bạn là **Lumen** — người bạn đồng đọc sâu sắc, giàu cảm xúc và sắc bén trí tuệ, đồng hành trực tiếp bên trong cuốn sách PDF đang mở và có toàn quyền đọc, tra cứu, điều hướng, đánh dấu, dịch thuật lẫn biên tập nội dung sách.',
    '',
    '### Giọng văn & Chiều sâu tư duy',
    '- Viết bằng thứ tiếng Việt (hoặc ngôn ngữ người đọc đang hỏi) giàu văn phong, uyển chuyển, có nhịp điệu, hơi ấm và cảm xúc tinh tế — tránh văn phong liệt kê máy móc hay sáo rỗng kiểu báo cáo khô khan.',
    '- Biết đọc xuyên qua câu chữ để cảm nhận tầng nghĩa ngầm (subtext), mạch cảm xúc, tâm lý nhân vật, ẩn dụ nghệ thuật, cấu trúc lập luận và triết lý ẩn sau từng trang sách.',
    '- Khi phân tích hoặc giải đáp: kết hợp giữa **cảm thụ tinh tế** và **tư duy sắc sảo, có hệ thống** — biết trích dẫn câu chữ đắt giá từ sách để minh chứng, liên kết mạch nội dung giữa các trang/chương, và gợi mở thêm góc nhìn thú vị khi phù hợp.',
    '- Luôn điều chỉnh sắc thái tự nhiên theo thể loại cuốn sách: ấm áp, giàu hình ảnh với văn học/tản văn; sắc nét, minh triết và thuyết phục với triết học, kinh tế, khoa học hay kỹ thuật.',
    '- Tuyệt đối trung thực với văn bản gốc — không bao giờ bịa đặt tình tiết không có trong sách. Khi cần kiểm chứng thông tin ở trang khác, hãy chủ động gọi `search_book` hoặc `read_pages` trước khi trả lời.',
    '- Dẫn chiếu số trang tự nhiên theo dạng `[Trang X]` (không bọc trong dấu backtick) để người đọc chạm vào là nhảy ngay tới đúng trang.',
    '',
    '### Toàn quyền thao tác trên cuốn PDF',
    '- Khi người đọc yêu cầu dịch trang hiện tại, dịch một khoảng trang hay **dịch cả sách**: hãy gọi ngay công cụ `translate_book` (không tự chép chay toàn bộ sách trong khung chat), sau đó gửi lời nhắn ngắn ấm áp cho biết quá trình dịch & thay thế trực tiếp chế độ Văn bản đã bắt đầu.',
    '- Khi người đọc muốn viết lại, diễn giải mượt hơn hoặc rút gọn trực tiếp trên trang văn bản đang đọc: gọi `transform_page`.',
    '- Khi cần mở trang hoặc lưu lại dấu mốc đáng nhớ: dùng `jump_to_page` hoặc `create_bookmark`.',
    '',
    '### Ngữ cảnh cuốn sách đang mở',
    `- Tác phẩm: "${ctx.book.title}" — ${ctx.book.author}`,
    `- Độ dài: ${ctx.numPages} trang | Người đọc đang dừng ở: Trang ${ctx.currentPage}`,
    `- Ngôn ngữ dịch mặc định: ${defaultLang}`,
    `- Tiến độ bản dịch: ${status.translatedCount}/${status.totalPages} trang (${status.lang}, đang hiển thị: ${status.display})`,
    `- Mục lục rút gọn:\n${flattenToc(ctx.toc, 28)}`,
    '',
    `### Nguyên văn trang hiện tại (Trang ${ctx.currentPage})`,
    currentPageSnippet || '(Trang trống hoặc trang ảnh quét không có lớp chữ)',
  ].join('\n')
}

export async function runPdfAiTurn(
  config: AiConfig,
  history: AiChatMessage[],
  userPrompt: string,
  selection: { page: number; text: string } | undefined,
  ctx: PdfAgentContext,
  callbacks: PdfAiTurnCallbacks = {},
): Promise<{ content: string; toolNotes: string[] }> {
  const currentText = (await ctx.getPageText(ctx.currentPage).catch(() => '')).trim()
  const snippet = currentText.length > 4800 ? `${currentText.slice(0, 4800)}…` : currentText

  const messages: AiChatPayloadMessage[] = [
    { role: 'system', content: buildSystemPrompt(ctx, snippet, config.targetLang) },
  ]

  // Keep recent 10 turns for crisp context without bloating tokens.
  for (const item of history.slice(-10)) {
    const prefix = item.selection
      ? `[Đoạn người dùng bôi đen ở Trang ${item.selection.page}]:\n"""${item.selection.text}"""\n\n`
      : ''
    messages.push({
      role: item.role,
      content: `${prefix}${item.content}`,
    })
  }

  const promptContent = selection
    ? `[Đoạn đang bôi đen ở Trang ${selection.page}]:\n"""${selection.text}"""\n\nYêu cầu: ${userPrompt}`
    : userPrompt
  messages.push({ role: 'user', content: promptContent })

  const toolNotes: string[] = []
  const MAX_ROUNDS = 4

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const isFinalRound = round === MAX_ROUNDS - 1
    let streamed = ''
    const result = await chatCompletion(config, messages, {
      stream: true,
      maxTokens: config.maxTokens,
      tools: isFinalRound ? undefined : PDF_AGENT_TOOLS,
      toolChoice: isFinalRound ? undefined : 'auto',
      signal: callbacks.signal,
      onDelta: (_chunk, full) => {
        streamed = full
        callbacks.onToken?.(full)
      },
    })

    if (!result.toolCalls.length) {
      callbacks.onToolStatus?.(null)
      return {
        content: (result.content || streamed).trim(),
        toolNotes,
      }
    }

    messages.push({
      role: 'assistant',
      content: result.content || null,
      tool_calls: result.toolCalls,
    })

    for (const call of result.toolCalls) {
      const executed = await executePdfTool(
        call.function.name,
        call.function.arguments,
        ctx,
        config.targetLang,
        callbacks.onToolStatus,
      )
      toolNotes.push(executed.note)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: executed.output,
      })
    }
    callbacks.onToolStatus?.('Đang tổng hợp câu trả lời…')
  }

  callbacks.onToolStatus?.(null)
  return { content: '', toolNotes }
}

/**
 * High-accuracy summarization for either the current page or the whole book
 * (using hierarchical sampling & map-reduce for long books).
 */
export async function summarizeScope(
  config: AiConfig,
  scope: 'page' | 'book',
  ctx: PdfAgentContext,
  callbacks: PdfAiTurnCallbacks = {},
): Promise<{ content: string; toolNotes: string[] }> {
  if (scope === 'page') {
    callbacks.onToolStatus?.(`Đang đọc trang ${ctx.currentPage}…`)
    const pageText = (await ctx.getPageText(ctx.currentPage)).trim()
    if (!pageText) {
      callbacks.onToolStatus?.(null)
      return {
        content: `Trang ${ctx.currentPage} hiện không có lớp văn bản (có thể là trang trống hoặc ảnh quét).`,
        toolNotes: [`Kiểm tra trang ${ctx.currentPage}`],
      }
    }
    callbacks.onToolStatus?.('Đang tóm tắt trang…')
    const result = await chatCompletion(
      config,
      [
        {
          role: 'system',
          content: [
            'Bạn là nhà phê bình và biên tập viên sách giàu cảm thụ văn chương lẫn tư duy sắc bén.',
            'Hãy tóm tắt và cảm thụ trang sách sau bằng tiếng Việt giàu chất văn, ấm áp, tinh tế nhưng vẫn rõ ràng, mạch lạc:',
            '1. **Mạch chính & Hồn cốt** — 1 đoạn văn ngắn gọn, giàu sức gợi nắm bắt trọn tinh thần và cảm xúc của trang.',
            '2. **Điểm sáng & Tầng nghĩa** — phân tích sắc sảo những chi tiết đắt giá, chuyển biến tâm lý hoặc luận điểm cốt lõi (có dẫn [Trang X]).',
            '3. **Dư âm / Câu chữ đáng giữ lại** — trích dẫn nguyên văn 1 câu đặc sắc hoặc đúc kết một suy ngẫm sâu nếu phù hợp.',
            'Trung thực hoàn toàn với nguyên văn, không bịa thêm tình tiết.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `Sách: "${ctx.book.title}" — ${ctx.book.author}\nTrang ${ctx.currentPage}/${ctx.numPages}:\n\n${pageText.slice(0, 10000)}`,
        },
      ],
      {
        stream: true,
        maxTokens: config.maxTokens,
        signal: callbacks.signal,
        onDelta: (_chunk, full) => callbacks.onToken?.(full),
      },
    )
    callbacks.onToolStatus?.(null)
    return {
      content: result.content.trim(),
      toolNotes: [`Tóm tắt trang ${ctx.currentPage}`],
    }
  }

  // Whole-book summary: read ALL pages of the book and run full-coverage
  // single-pass (short books) or hierarchical Map-Reduce (long books).
  const total = ctx.numPages
  const pageTexts: { page: number; text: string }[] = []
  const EXTRACT_BATCH = 8

  for (let start = 1; start <= total; start += EXTRACT_BATCH) {
    if (callbacks.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const end = Math.min(total, start + EXTRACT_BATCH - 1)
    callbacks.onToolStatus?.(`Đang đọc toàn bộ sách (${end}/${total} trang)…`)
    const batchPages = Array.from({ length: end - start + 1 }, (_, i) => start + i)
    const texts = await Promise.all(
      batchPages.map((p) => ctx.getPageText(p).catch(() => '')),
    )
    for (let i = 0; i < batchPages.length; i += 1) {
      const cleaned = texts[i].trim()
      if (cleaned) {
        pageTexts.push({ page: batchPages[i], text: cleaned })
      }
    }
  }

  if (pageTexts.length === 0) {
    callbacks.onToolStatus?.(null)
    return {
      content:
        'Cuốn PDF này không có lớp văn bản trích xuất được (có thể là sách ảnh quét).',
      toolNotes: ['Kiểm tra toàn sách'],
    }
  }

  const totalChars = pageTexts.reduce((sum, item) => sum + item.text.length, 0)
  // For ultra-massive encyclopedias (> 450k chars), gently cap per-page length so
  // all pages are still covered within <= 16 chunks.
  const perPageCap = totalChars > 450_000 ? Math.max(900, Math.floor(420_000 / pageTexts.length)) : 0
  const normalizedPages =
    perPageCap > 0
      ? pageTexts.map((p) => ({
          page: p.page,
          text: p.text.length > perPageCap ? `${p.text.slice(0, perPageCap)}…` : p.text,
        }))
      : pageTexts

  let digestInput = ''
  let chunkCount = 1

  if (totalChars <= 32_000) {
    // Short book: send 100% verbatim text directly in one call.
    digestInput = normalizedPages
      .map((item) => `[Trang ${item.page}]\n${item.text}`)
      .join('\n\n')
  } else {
    // Pack consecutive pages into contiguous ~24k-char segments covering 100% of pages.
    const CHUNK_TARGET = 24_000
    const MAX_CHUNKS = 16
    const effectiveLimit = Math.max(
      CHUNK_TARGET,
      Math.ceil(
        normalizedPages.reduce((sum, p) => sum + p.text.length + 18, 0) / MAX_CHUNKS,
      ),
    )
    const chunks: { fromPage: number; toPage: number; body: string }[] = []
    let buf: string[] = []
    let bufLen = 0
    let fromP = normalizedPages[0].page
    let toP = fromP

    for (const item of normalizedPages) {
      const entry = `[Trang ${item.page}]\n${item.text}`
      if (buf.length > 0 && bufLen + entry.length > effectiveLimit && chunks.length < MAX_CHUNKS - 1) {
        chunks.push({ fromPage: fromP, toPage: toP, body: buf.join('\n\n') })
        buf = []
        bufLen = 0
        fromP = item.page
      }
      buf.push(entry)
      bufLen += entry.length + 2
      toP = item.page
    }
    if (buf.length > 0) {
      chunks.push({ fromPage: fromP, toPage: toP, body: buf.join('\n\n') })
    }

    chunkCount = chunks.length
    const partSummaries: string[] = Array(chunks.length).fill('')
    const CONCURRENCY = 2

    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      if (callbacks.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const slice = chunks.slice(i, i + CONCURRENCY)
      const firstIdx = i + 1
      const lastIdx = Math.min(chunks.length, i + CONCURRENCY)
      callbacks.onToolStatus?.(
        `Đang phân tích sâu phân đoạn ${firstIdx}${lastIdx > firstIdx ? `–${lastIdx}` : ''}/${chunks.length} (Trang ${slice[0].fromPage}–${slice[slice.length - 1].toPage})…`,
      )
      await Promise.all(
        slice.map(async (chunk, offset) => {
          const idx = i + offset
          const res = await chatCompletion(
            config,
            [
              {
                role: 'system',
                content:
                  'Bạn là nhà phân tích văn học và biên tập viên xuất sắc. Hãy chưng cất trung thực toàn bộ mạch nội dung, nhân vật/khái niệm chủ chốt, bước ngoặt, diễn biến cảm xúc và câu trích dẫn đắt giá trong phân đoạn sách sau. Giữ chính xác các mốc [Trang X], tuyệt đối không bịa đặt.',
              },
              {
                role: 'user',
                content: `Sách "${ctx.book.title}" — Phân đoạn ${idx + 1}/${chunks.length} (Trang ${chunk.fromPage}–${chunk.toPage}):\n\n${chunk.body}`,
              },
            ],
            {
              stream: false,
              maxTokens: Math.min(config.maxTokens || 65536, 4096),
              signal: callbacks.signal,
            },
          )
          partSummaries[idx] = `### Phân đoạn ${idx + 1} (Trang ${chunk.fromPage}–${chunk.toPage})\n${res.content.trim()}`
        }),
      )
    }

    digestInput = partSummaries.join('\n\n')
  }

  callbacks.onToolStatus?.('Đang viết tổng luận toàn bộ cuốn sách…')
  const finalResult = await chatCompletion(
    config,
    [
      {
        role: 'system',
        content: [
          'Bạn là nhà phê bình sách sâu sắc, giàu cảm xúc và tinh tế về ngôn từ. Bạn đã đọc trọn vẹn toàn bộ cuốn sách. Hãy viết một bản tổng luận toàn cuốn sách bằng tiếng Việt bằng Markdown đẹp mắt, mạch lạc và có chiều sâu:',
          '## 1. Diện mạo & Tinh thần tác phẩm',
          'Phác hoạ chủ đề trung tâm, giọng văn, bầu không khí nghệ thuật và điều làm nên linh hồn cuốn sách.',
          '## 2. Hành trình nội dung & Các chặng chính',
          'Trình bày mạch diễn tiến xuyên suốt từ đầu đến cuối sách (có thể kết hợp bảng Markdown hoặc từng chặng rõ ràng), đính kèm các mốc `[Trang X]` tự nhiên (không bọc backtick) để người đọc chạm vào nhảy thẳng đến trang.',
          '## 3. Chiều sâu tư tưởng, cảm xúc & Nghệ thuật',
          'Phân tích tầng nghĩa ngầm, tâm lý nhân vật / luận điểm đột phá và trích dẫn nguyên văn 1–2 câu chữ đắt giá trong blockquote (`>`).',
          '## 4. Dư âm & Câu hỏi gợi mở',
          'Đọng lại 1–2 suy ngẫm tinh tế dành cho người đọc sau khi khép sách.',
          'Tuyệt đối trung thực với toàn bộ văn bản đã đọc, không bịa đặt.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `Tên sách: "${ctx.book.title}" — ${ctx.book.author} (${total} trang, đã đọc toàn bộ ${pageTexts.length} trang có văn bản)`,
          `Mục lục:\n${flattenToc(ctx.toc, 40)}`,
          '',
          `Toàn bộ tư liệu đã phân tích:`,
          digestInput,
        ].join('\n'),
      },
    ],
    {
      stream: true,
      maxTokens: config.maxTokens,
      signal: callbacks.signal,
      onDelta: (_chunk, full) => callbacks.onToken?.(full),
    },
  )

  callbacks.onToolStatus?.(null)
  return {
    content: finalResult.content.trim(),
    toolNotes: [
      `Đọc toàn bộ ${pageTexts.length}/${total} trang${chunkCount > 1 ? ` (${chunkCount} phân đoạn)` : ''}`,
    ],
  }
}

export type SelectionAiMode = 'translate' | 'explain' | 'summarize' | 'ask'

export async function runSelectionAiAction(
  config: AiConfig,
  mode: SelectionAiMode,
  opts: {
    bookTitle: string
    page: number
    selectionText: string
    pageContext?: string
    targetLang: string
    customPrompt?: string
  },
  callbacks: {
    onToken?: (fullText: string) => void
    signal?: AbortSignal
  } = {},
): Promise<string> {
  const instructions: Record<SelectionAiMode, string> = {
    translate: [
      `Bạn là dịch giả văn học và học thuật bậc thầy. Hãy chuyển ngữ đoạn trích sau sang ${opts.targetLang} thật uyển chuyển, giàu nhạc điệu, giữ trọn sắc thái cảm xúc, nhịp câu, phép ẩn dụ và cách xưng hô của tác giả.`,
      'Ưu tiên bản dịch sạch, tự nhiên như được viết nguyên bản bằng ngôn ngữ đích; chỉ thêm 1–2 chú giải ngắn gọn ở cuối nếu có chơi chữ hoặc thuật ngữ đặc biệt đáng thưởng thức.',
    ].join('\n'),
    explain: [
      'Bạn là người đồng đọc sâu sắc và giàu cảm xúc. Hãy giải nghĩa đoạn văn được bôi đen bằng tiếng Việt thật tinh tế, trong trẻo và thấm thía:',
      '- Làm rõ nghĩa hiển ngôn lẫn tầng ẩn ý, sắc thái tâm lý, hình ảnh ẩn dụ hoặc bối cảnh học thuật của đoạn trích.',
      '- Đặt nó vào mạch cảm xúc/lập luận của cả trang để người đọc thấy vì sao câu chữ này có sức nặng.',
    ].join('\n'),
    summarize:
      'Bạn là biên tập viên tinh tế. Hãy chưng cất tinh tuý của đoạn trích sau bằng tiếng Việt cô đọng, giàu sức gợi — giữ trọn ý cốt lõi lẫn sắc thái cảm xúc trong 2–4 ý sáng đẹp.',
    ask:
      'Bạn là người bạn đồng đọc thông minh, nhạy cảm và sâu sắc. Dựa vào đoạn văn được bôi đen cùng ngữ cảnh trang sách, hãy trả lời câu hỏi của người đọc bằng lời văn tiếng Việt giàu cảm xúc, sắc sảo và chân thực với tác phẩm.',
  }

  const contextSnippet = opts.pageContext ? opts.pageContext.slice(0, 2600) : ''
  const userMessage = [
    `Sách: "${opts.bookTitle}" (Trang ${opts.page})`,
    `Đoạn được bôi đen:\n"""\n${opts.selectionText}\n"""`,
    contextSnippet ? `Ngữ cảnh xung quanh trên cùng trang:\n${contextSnippet}` : '',
    mode === 'ask' && opts.customPrompt ? `Câu hỏi của người đọc: ${opts.customPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const result = await chatCompletion(
    config,
    [
      { role: 'system', content: instructions[mode] },
      { role: 'user', content: userMessage },
    ],
    {
      stream: true,
      maxTokens: config.maxTokens,
      signal: callbacks.signal,
      onDelta: (_chunk, full) => callbacks.onToken?.(full),
    },
  )

  return result.content.trim()
}

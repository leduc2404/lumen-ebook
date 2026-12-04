import { isAiConfigured, normalizeEndpoint, type AiConfig } from '@/lib/aiConfig'

export interface AiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface AiChatPayloadMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls?: AiToolCall[]
  tool_call_id?: string
  name?: string
}

export interface AiToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ChatCompletionOptions {
  stream?: boolean
  temperature?: number
  topP?: number
  maxTokens?: number
  tools?: AiToolDefinition[]
  toolChoice?: 'auto' | 'none'
  jsonMode?: boolean
  signal?: AbortSignal
  onDelta?: (chunk: string, fullText: string) => void
}

export interface ChatCompletionResult {
  content: string
  toolCalls: AiToolCall[]
  finishReason: string | null
}

function buildHeaders(config: AiConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`
  }
  const normalized = normalizeEndpoint(config.endpoint)
  if (normalized.includes('openrouter.ai') && typeof window !== 'undefined') {
    headers['HTTP-Referer'] = window.location.origin
    headers['X-Title'] = 'Lumen PDF Reader'
  }
  return headers
}

export async function extractErrorDetail(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim()
    if (!text) return ''
    try {
      const rawParsed: unknown = JSON.parse(text)
      // Google Gemini OpenAI-compat wraps errors in a JSON array: `[{ "error": { ... } }]`.
      const candidate = Array.isArray(rawParsed) ? rawParsed[0] : rawParsed
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
      if (!candidate || typeof candidate !== 'object') return text.slice(0, 220)

      const parsed = candidate as {
        error?:
          | {
              message?: string
              detail?: string
              metadata?: { raw?: string; provider_name?: string }
            }
          | string
        message?: string
        detail?: string
        msg?: string
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim()
      if (parsed.error && typeof parsed.error === 'object') {
        const msg = parsed.error.message?.trim() || parsed.error.detail?.trim() || ''
        const raw = parsed.error.metadata?.raw?.trim() || ''
        if (msg && raw && !msg.includes(raw)) return `${msg} (${raw.slice(0, 140)})`
        if (msg) return msg
        if (raw) return raw.slice(0, 200)
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim()
      if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim()
      if (typeof parsed.msg === 'string' && parsed.msg.trim()) return parsed.msg.trim()
    } catch {
      return text.slice(0, 220)
    }
  } catch {
    return ''
  }
  return ''
}

function formatHttpError(status: number, detail: string): string {
  switch (status) {
    case 401:
      return `API key không hợp lệ hoặc đã hết hạn (401).${detail ? ` ${detail}` : ''}`
    case 402:
      return `Tài khoản hoặc API key không đủ số dư / hạn mức token (HTTP 402). Hãy kiểm tra số dư, hạ Max tokens trong Cài đặt AI hoặc chọn model miễn phí/rẻ hơn.${detail ? ` Chi tiết: ${detail}` : ''}`
    case 403:
      return `Không có quyền truy cập model hoặc endpoint này (403).${detail ? ` ${detail}` : ''}`
    case 404:
      return `Không tìm thấy endpoint hoặc model (404). Kiểm tra lại URL /v1 và tên model.${detail ? ` ${detail}` : ''}`
    case 429:
      return `Vượt giới hạn tốc độ hoặc hết hạn mức yêu cầu (429).${detail ? ` ${detail}` : ''}`
    default:
      if (status >= 500) {
        return `Máy chủ AI đang gặp lỗi (${status}). Thử lại sau giây lát.${detail ? ` ${detail}` : ''}`
      }
      return detail || `Lỗi gọi AI (HTTP ${status}).`
  }
}

async function parseErrorMessage(response: Response): Promise<string> {
  const detail = await extractErrorDetail(response)
  return formatHttpError(response.status, detail)
}

/**
 * Extracts an affordable token cap from HTTP 402 responses (e.g. OpenRouter:
 * "You requested up to 65536 tokens, but can only afford 1842").
 */
export function parseAffordableTokens(detail: string): number | null {
  const patterns = [
    /can only afford\s+(\d{2,6})/i,
    /affordable[^\d]{0,16}(\d{2,6})/i,
    /max_tokens[^\d]{0,20}(\d{2,6})/i,
  ]
  for (const regex of patterns) {
    const match = detail.match(regex)
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10)
      if (Number.isFinite(value) && value >= 128) return value
    }
  }
  return null
}

/**
 * Extracts a model's maximum allowed `max_tokens` ceiling from HTTP 400/422 errors
 * (e.g. "max_tokens is too large: 65536. Maximum allowed is 8192" or "<= 16384").
 */
export function parseMaxTokensCeiling(detail: string): number | null {
  if (!/max[_ ]?(?:output[_ ]?)?tokens|output.*token|too large|exceed/i.test(detail)) {
    return null
  }
  const patterns = [
    /(?:maximum|max(?:imum)?\s+allowed|at most|<=|less than or equal to|limit(?:\s+is)?|up to)\D{0,16}(\d{3,6})/i,
    /range\s*\[?\s*\d+\s*,\s*(\d{3,6})\s*\]?/i,
    /(\d{3,6})\s*(?:tokens?\s*(?:max|maximum|limit))/i,
  ]
  for (const regex of patterns) {
    const match = detail.match(regex)
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10)
      if (Number.isFinite(value) && value >= 256 && value < 65536) return value
    }
  }
  return null
}

const PROXY_PATH = '/__lumen_ai_proxy'
const proxyOrigins = new Set<string>()
/** Remembers endpoint+model pairs whose SSE stream returns empty payloads so future calls use non-streaming directly. */
const nonStreamModels = new Set<string>()
/** Remembers discovered per-model upper `max_tokens` limits when a provider caps below 65536. */
const modelMaxTokenCaps = new Map<string, number>()
/** Remembers models that reject `top_p` (e.g. certain reasoning-only models). */
const noTopPModels = new Set<string>()

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

/**
 * Fetches an AI endpoint directly, and automatically falls back to Lumen's
 * same-origin Vite dev/preview relay (`/__lumen_ai_proxy`) when a self-hosted
 * proxy blocks browser CORS or Private-Network-Access preflight requests.
 */
async function fetchAiEndpoint(url: string, init: RequestInit): Promise<Response> {
  const canUseRelay = typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
  const targetOrigin = originOf(url)

  const viaRelay = async (): Promise<Response | null> => {
    if (!canUseRelay) return null
    const headers = new Headers(init.headers)
    headers.set('X-Lumen-Target', url)
    try {
      const relayed = await fetch(PROXY_PATH, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        signal: init.signal,
      })
      if (relayed.headers.get('x-lumen-proxy') === '1') {
        if (relayed.status !== 502) proxyOrigins.add(targetOrigin)
        return relayed
      }
      return null
    } catch (relayErr) {
      if (relayErr instanceof DOMException && relayErr.name === 'AbortError') {
        throw relayErr
      }
      return null
    }
  }

  // If this origin already required the local relay earlier, skip wasted CORS preflights.
  if (canUseRelay && proxyOrigins.has(targetOrigin)) {
    const relayed = await viaRelay()
    if (relayed) return relayed
    proxyOrigins.delete(targetOrigin)
  }

  try {
    return await fetch(url, init)
  } catch (directErr) {
    if (directErr instanceof DOMException && directErr.name === 'AbortError') {
      throw directErr
    }
    const relayed = await viaRelay()
    if (relayed) return relayed
    throw directErr
  }
}

function explainFetchError(error: unknown, endpoint: string): Error {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return error
  }
  if (error instanceof Error && error.message && !/failed to fetch|networkerror/i.test(error.message)) {
    return error
  }
  return new Error(
    `Không kết nối được tới ${endpoint}. Nếu bạn dùng proxy tự host, hãy kiểm tra: (1) proxy đang chạy đúng cổng, (2) đã bật CORS (Access-Control-Allow-Origin + cho phép header Authorization, Content-Type và OPTIONS), hoặc mở Lumen bằng npm run dev / npm run preview để tự động vượt CORS.`,
  )
}

export async function fetchAvailableModels(
  config: Pick<AiConfig, 'endpoint' | 'apiKey'>,
  signal?: AbortSignal,
): Promise<string[]> {
  const base = normalizeEndpoint(config.endpoint)
  if (!base) throw new Error('Vui lòng nhập Endpoint URL trước.')
  const headers: Record<string, string> = {}
  if (config.apiKey.trim()) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`
  }

  let response: Response
  try {
    response = await fetchAiEndpoint(`${base}/models`, {
      method: 'GET',
      headers,
      signal,
    })
  } catch (error) {
    throw explainFetchError(error, base)
  }

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response))
  }

  const data = (await response.json()) as {
    data?: { id?: string }[]
    models?: { id?: string; name?: string }[]
  }

  const ids = new Set<string>()
  for (const item of data.data ?? []) {
    if (typeof item.id === 'string' && item.id.trim()) ids.add(item.id.trim())
  }
  for (const item of data.models ?? []) {
    const raw = item.id || item.name
    if (typeof raw === 'string' && raw.trim()) {
      ids.add(raw.replace(/^models\//, '').trim())
    }
  }

  return Array.from(ids).sort((a, b) => a.localeCompare(b))
}

export async function testAiConnection(
  config: AiConfig,
  signal?: AbortSignal,
): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
  const started = performance.now()
  if (!isAiConfigured(config)) {
    return {
      ok: false,
      latencyMs: 0,
      error: 'Hãy điền đủ Endpoint URL, Model và API key (nếu không chạy local).',
    }
  }
  try {
    const result = await chatCompletion(
      config,
      [
        { role: 'system', content: 'Trả lời cực ngắn bằng 1-3 từ.' },
        { role: 'user', content: 'Reply OK' },
      ],
      { stream: false, maxTokens: 24, temperature: 0, signal },
    )
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - started),
      reply: result.content.trim() || 'OK',
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      error: error instanceof Error ? error.message : 'Không thể kết nối AI.',
    }
  }
}

interface RawDeltaToolCall {
  index?: number
  id?: string
  type?: string
  function?: {
    name?: string
    arguments?: string
  }
}

interface RawChoice {
  finish_reason?: string | null
  message?: {
    content?: string | { type?: string; text?: string }[] | null
    tool_calls?: AiToolCall[]
  }
  delta?: {
    content?: string | { type?: string; text?: string }[] | null
    tool_calls?: RawDeltaToolCall[]
  }
}

function extractTextContent(
  value: string | { type?: string; text?: string }[] | null | undefined,
): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
  }
  return ''
}

export async function chatCompletion(
  config: AiConfig,
  messages: AiChatPayloadMessage[],
  options: ChatCompletionOptions = {},
): Promise<ChatCompletionResult> {
  if (!isAiConfigured(config)) {
    throw new Error('Chưa cấu hình AI (Endpoint, API key và Model).')
  }

  const base = normalizeEndpoint(config.endpoint)
  const url = `${base}/chat/completions`
  const modelKey = `${base}|${config.model.trim()}`

  // Start from the highest configured max_tokens (default 65536), automatically bounded
  // by any smaller per-model ceiling discovered in earlier calls.
  const configuredCap = config.maxTokens || 65536
  const discoveredCap = modelMaxTokenCaps.get(modelKey)
  const requestedCap = options.maxTokens
    ? Math.min(options.maxTokens, Math.max(configuredCap, 256))
    : configuredCap
  const initialMaxTokens = discoveredCap ? Math.min(requestedCap, discoveredCap) : requestedCap

  const runRequest = async (
    includeTools: boolean,
    includeJsonMode: boolean,
    includeTopP: boolean,
    maxTokens: number,
    stream: boolean,
  ): Promise<Response> => {
    const body: Record<string, unknown> = {
      model: config.model.trim(),
      messages,
      temperature: options.temperature ?? config.temperature,
      max_tokens: maxTokens,
      stream,
    }
    if (includeTopP) {
      const topP = options.topP ?? config.topP ?? 0.96
      if (Number.isFinite(topP)) body.top_p = topP
    }
    if (includeTools && options.tools && options.tools.length > 0) {
      body.tools = options.tools
      body.tool_choice = options.toolChoice ?? 'auto'
    }
    if (includeJsonMode && options.jsonMode) {
      body.response_format = { type: 'json_object' }
    }

    try {
      return await fetchAiEndpoint(url, {
        method: 'POST',
        headers: buildHeaders(config),
        body: JSON.stringify(body),
        signal: options.signal,
      })
    } catch (error) {
      throw explainFetchError(error, base)
    }
  }

  let activeMaxTokens = initialMaxTokens
  let useTools = Boolean(options.tools?.length)
  let useJsonMode = Boolean(options.jsonMode)
  let useTopP = !noTopPModels.has(modelKey)
  let useStream = Boolean(options.stream) && !nonStreamModels.has(modelKey)

  let response = await runRequest(useTools, useJsonMode, useTopP, activeMaxTokens, useStream)

  // Automatic recovery for HTTP 402 ONLY when max_tokens reservation exceeds
  // remaining credit budget (skip retrying when prepayment credits are depleted).
  if (!response.ok && response.status === 402) {
    const detail402 = await extractErrorDetail(response.clone())
    const depleted = /depleted|insufficient_quota|no credits|billing/i.test(detail402)
    const affordable = parseAffordableTokens(detail402)
    let retryCap: number | null = null

    if (affordable !== null && affordable >= 128) {
      retryCap = Math.max(128, Math.min(activeMaxTokens - 64, Math.floor(affordable * 0.9)))
    } else if (!depleted && /max_tokens|fewer.*tokens|token/i.test(detail402) && activeMaxTokens > 1024) {
      retryCap = Math.max(1024, Math.min(4096, Math.floor(activeMaxTokens / 4)))
    }

    if (retryCap !== null && retryCap < activeMaxTokens) {
      activeMaxTokens = retryCap
      if (retryCap < 900) useTools = false
      response = await runRequest(useTools, useJsonMode, useTopP, activeMaxTokens, useStream)
    }
  }

  // Graceful adaptation on HTTP 400/422: handle provider max_tokens ceilings,
  // unsupported `top_p`, `tools`, or `response_format` transparently.
  for (let attempt = 0; attempt < 3 && !response.ok && (response.status === 400 || response.status === 422); attempt += 1) {
    const detail400 = await extractErrorDetail(response.clone())
    const ceiling = parseMaxTokensCeiling(detail400)
    if (ceiling !== null && ceiling < activeMaxTokens) {
      activeMaxTokens = ceiling
      modelMaxTokenCaps.set(modelKey, ceiling)
      response = await runRequest(useTools, useJsonMode, useTopP, activeMaxTokens, useStream)
      continue
    }
    if (/max[_ ]?(?:output[_ ]?)?tokens/i.test(detail400) && activeMaxTokens > 4096) {
      const stepped = activeMaxTokens > 16384 ? 16384 : activeMaxTokens > 8192 ? 8192 : 4096
      activeMaxTokens = stepped
      modelMaxTokenCaps.set(modelKey, stepped)
      response = await runRequest(useTools, useJsonMode, useTopP, activeMaxTokens, useStream)
      continue
    }
    if (useTopP && /top_p/i.test(detail400)) {
      useTopP = false
      noTopPModels.add(modelKey)
      response = await runRequest(useTools, useJsonMode, false, activeMaxTokens, useStream)
      continue
    }
    if (useTools && /tool|function/i.test(detail400)) {
      useTools = false
      response = await runRequest(false, useJsonMode, useTopP, activeMaxTokens, useStream)
      continue
    }
    if (useJsonMode && /response_format|json_object/i.test(detail400)) {
      useJsonMode = false
      response = await runRequest(useTools, false, useTopP, activeMaxTokens, useStream)
      continue
    }
    break
  }

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response))
  }

  const readJsonResponse = async (res: Response): Promise<ChatCompletionResult> => {
    const json = (await res.json()) as { choices?: RawChoice[] }
    const choice = json.choices?.[0]
    const text = extractTextContent(choice?.message?.content)
    const calls = choice?.message?.tool_calls ?? []
    if (text && options.onDelta) options.onDelta(text, text)
    return {
      content: text,
      toolCalls: calls,
      finishReason: choice?.finish_reason ?? null,
    }
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (!useStream || !response.body || !contentType.includes('text/event-stream')) {
    return readJsonResponse(response)
  }

  // SSE streaming parser supporting both streamed text and streamed tool_calls.
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let finishReason: string | null = null
  const toolAcc = new Map<
    number,
    { id: string; type: 'function'; function: { name: string; arguments: string } }
  >()

  const consumeEvent = (rawData: string) => {
    const trimmed = rawData.trim()
    if (!trimmed || trimmed === '[DONE]') return
    let parsed: { choices?: RawChoice[] }
    try {
      parsed = JSON.parse(trimmed) as { choices?: RawChoice[] }
    } catch {
      return
    }
    const choice = parsed.choices?.[0]
    if (!choice) return
    if (choice.finish_reason) finishReason = choice.finish_reason

    const piece = extractTextContent(choice.delta?.content)
    if (piece) {
      content += piece
      options.onDelta?.(piece, content)
    }

    const deltaTools = choice.delta?.tool_calls
    if (deltaTools && deltaTools.length > 0) {
      for (const item of deltaTools) {
        const index = item.index ?? 0
        const existing = toolAcc.get(index) ?? {
          id: item.id || `call_${index}`,
          type: 'function' as const,
          function: { name: '', arguments: '' },
        }
        if (item.id) existing.id = item.id
        if (item.function?.name) existing.function.name += item.function.name
        if (item.function?.arguments) existing.function.arguments += item.function.arguments
        toolAcc.set(index, existing)
      }
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('data:')) {
          consumeEvent(line.slice(5))
        }
      }
    }
    if (buffer.trim().startsWith('data:')) {
      consumeEvent(buffer.trim().slice(5))
    }
  } finally {
    reader.releaseLock()
  }

  const toolCalls = Array.from(toolAcc.entries())
    .sort(([a], [b]) => a - b)
    .map(([, call]) => call)
    .filter((call) => call.function.name.trim().length > 0)

  // Some proxies/models (e.g. certain Gemini proxies) accept `stream: true` with HTTP 200
  // but immediately emit an empty chunk + `[DONE]`. Automatically fall back to non-streaming
  // and remember this model so subsequent turns return cleanly on the first attempt.
  if (!content.trim() && toolCalls.length === 0 && !options.signal?.aborted) {
    nonStreamModels.add(modelKey)
    useStream = false
    const fallbackRes = await runRequest(useTools, useJsonMode, useTopP, activeMaxTokens, false)
    if (!fallbackRes.ok) {
      throw new Error(await parseErrorMessage(fallbackRes))
    }
    return readJsonResponse(fallbackRes)
  }

  return { content, toolCalls, finishReason }
}

import { useSyncExternalStore } from 'react'

export interface AiConfig {
  endpoint: string
  apiKey: string
  model: string
  targetLang: string
  temperature: number
  topP: number
  maxTokens: number
}

export interface AiPreset {
  id: string
  label: string
  endpoint: string
  defaultModel: string
  hint: string
  requiresKey: boolean
}

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    endpoint: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    hint: 'GPT-4o / GPT-4.1 / o4-mini',
    requiresKey: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3-flash-preview',
    hint: 'Gemini 3 / 4 (OpenAI-compat)',
    requiresKey: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    endpoint: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-3-flash-preview',
    hint: 'Nhiều model qua 1 key',
    requiresKey: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    hint: 'DeepSeek V3 / Reasoner',
    requiresKey: true,
  },
  {
    id: 'groq',
    label: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    hint: 'Tốc độ rất nhanh',
    requiresKey: true,
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    endpoint: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:7b',
    hint: 'Chạy cục bộ, không cần API key',
    requiresKey: false,
  },
]

export const AI_LANGUAGES = [
  'Tiếng Việt',
  'English',
  '日本語',
  '中文 (简体)',
  '한국어',
  'Français',
  'Deutsch',
  'Español',
] as const

export const MAX_AI_TOKENS = 65536

export const DEFAULT_AI_CONFIG: AiConfig = {
  endpoint: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  targetLang: 'Tiếng Việt',
  temperature: 0.95,
  topP: 0.96,
  maxTokens: MAX_AI_TOKENS,
}

const STORAGE_KEY = 'lumen.ai.config'
const CHANGE_EVENT = 'lumen:ai-config-changed'
const CONFIG_VERSION = 2

interface StoredAiConfig extends Partial<AiConfig> {
  v?: number
}

/**
 * Normalises a user-supplied OpenAI-compatible base URL.
 * Accepts base URLs with or without trailing slash, or full paths like
 * `/v1/chat/completions` or `/v1/models` pasted from API docs.
 */
export function normalizeEndpoint(raw: string): string {
  let trimmed = raw.trim()
  if (!trimmed) return ''
  if (!/^https?:\/\//i.test(trimmed)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed)
    trimmed = `${isLocal ? 'http' : 'https'}://${trimmed}`
  }
  trimmed = trimmed.replace(/\/+$/, '')
  trimmed = trimmed.replace(/\/chat\/completions$/i, '')
  trimmed = trimmed.replace(/\/completions$/i, '')
  trimmed = trimmed.replace(/\/models$/i, '')
  return trimmed.replace(/\/+$/, '')
}

export function isLocalEndpoint(endpoint: string): boolean {
  try {
    const { hostname } = new URL(normalizeEndpoint(endpoint))
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.endsWith('.local')
    ) {
      return true
    }
    if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(hostname)) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export function isAiConfigured(config: AiConfig): boolean {
  const endpoint = normalizeEndpoint(config.endpoint)
  const model = config.model.trim()
  if (!endpoint || !model) return false
  if (isLocalEndpoint(endpoint)) return true
  return config.apiKey.trim().length > 0
}

function clampTemp(value: number) {
  return Math.round(Math.min(1.5, Math.max(0, value)) * 100) / 100
}

function clampTopP(value: number) {
  return Math.round(Math.min(1, Math.max(0.1, value)) * 100) / 100
}

function clampMaxTokens(value: number) {
  return Math.min(MAX_AI_TOKENS, Math.max(256, Math.round(value)))
}

let cachedRaw: string | null | undefined = undefined
let cachedConfig: AiConfig = DEFAULT_AI_CONFIG

function readStoredConfig(): AiConfig {
  if (typeof window === 'undefined') return DEFAULT_AI_CONFIG
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === cachedRaw) return cachedConfig
    cachedRaw = raw
    if (!raw) {
      cachedConfig = DEFAULT_AI_CONFIG
      return cachedConfig
    }
    const parsed = JSON.parse(raw) as StoredAiConfig
    const isLegacyV1 = !parsed.v || parsed.v < CONFIG_VERSION

    const temperature =
      !isLegacyV1 && typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
        ? clampTemp(parsed.temperature)
        : DEFAULT_AI_CONFIG.temperature

    const topP =
      !isLegacyV1 && typeof parsed.topP === 'number' && Number.isFinite(parsed.topP)
        ? clampTopP(parsed.topP)
        : DEFAULT_AI_CONFIG.topP

    const maxTokens =
      !isLegacyV1 && typeof parsed.maxTokens === 'number' && Number.isFinite(parsed.maxTokens)
        ? clampMaxTokens(parsed.maxTokens)
        : DEFAULT_AI_CONFIG.maxTokens

    cachedConfig = {
      endpoint:
        typeof parsed.endpoint === 'string' && parsed.endpoint.trim()
          ? parsed.endpoint.trim()
          : DEFAULT_AI_CONFIG.endpoint,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model:
        typeof parsed.model === 'string' && parsed.model.trim()
          ? parsed.model.trim()
          : DEFAULT_AI_CONFIG.model,
      targetLang:
        typeof parsed.targetLang === 'string' && parsed.targetLang.trim()
          ? parsed.targetLang.trim()
          : DEFAULT_AI_CONFIG.targetLang,
      temperature,
      topP,
      maxTokens,
    }
    return cachedConfig
  } catch {
    cachedRaw = null
    cachedConfig = DEFAULT_AI_CONFIG
    return cachedConfig
  }
}

export function getAiConfig(): AiConfig {
  return readStoredConfig()
}

export function saveAiConfig(patch: Partial<AiConfig>): AiConfig {
  const current = readStoredConfig()
  const next: AiConfig = {
    endpoint:
      patch.endpoint !== undefined ? normalizeEndpoint(patch.endpoint) : current.endpoint,
    apiKey: patch.apiKey !== undefined ? patch.apiKey.trim() : current.apiKey,
    model: patch.model !== undefined ? patch.model.trim() : current.model,
    targetLang: patch.targetLang !== undefined ? patch.targetLang.trim() || 'Tiếng Việt' : current.targetLang,
    temperature:
      patch.temperature !== undefined && Number.isFinite(patch.temperature)
        ? clampTemp(patch.temperature)
        : current.temperature,
    topP:
      patch.topP !== undefined && Number.isFinite(patch.topP)
        ? clampTopP(patch.topP)
        : current.topP,
    maxTokens:
      patch.maxTokens !== undefined && Number.isFinite(patch.maxTokens)
        ? clampMaxTokens(patch.maxTokens)
        : current.maxTokens,
  }
  const serialized = JSON.stringify({ ...next, v: CONFIG_VERSION })
  cachedRaw = serialized
  cachedConfig = next
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEY, serialized)
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }
  return next
}

export function clearAiConfig() {
  cachedRaw = null
  cachedConfig = DEFAULT_AI_CONFIG
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(STORAGE_KEY)
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }
}

function subscribe(callback: () => void) {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === STORAGE_KEY) callback()
  }
  window.addEventListener(CHANGE_EVENT, callback)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback)
    window.removeEventListener('storage', onStorage)
  }
}

export function useAiConfig() {
  const config = useSyncExternalStore(subscribe, readStoredConfig, () => DEFAULT_AI_CONFIG)
  return {
    config,
    configured: isAiConfigured(config),
    save: saveAiConfig,
    clear: clearAiConfig,
  }
}

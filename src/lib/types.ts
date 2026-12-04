export type BookStatus = 'unread' | 'reading' | 'finished'

export type CloudStatus = 'local' | 'uploading' | 'synced' | 'cloud-only' | 'error'

export interface ReadingProgress {
  page: number
  percent: number
  scrollRatio: number
  updatedAt: number
}

/** How the document carries its words — drives search, text mode and hints. */
export type DocumentKind = 'text' | 'scanned' | 'mixed' | 'empty'

export interface ContentBox {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Result of the import-time inspection pass. It is a heuristic, not a promise:
 * every consumer must degrade gracefully when a document turns out to differ.
 */
export interface DocumentInsight {
  kind: DocumentKind
  /** Share of sampled pages that expose a usable text layer (0..1). */
  textCoverage: number
  confidence: number
  charsPerPage: number
  wordCount: number
  /** Sampled pages without a text layer, used to explain missing search hits. */
  scannedPages: number[]
  secondsPerPage: number
  /** Conservative normalised crop box shared by the whole document. */
  trim: ContentBox | null
  analyzedAt: number
}

export interface Book {
  id: string
  /** `'local'` for offline guest library, or Firebase user UID when signed in. */
  ownerId?: string
  title: string
  author: string
  fileName: string
  size: number
  pageCount: number
  cover: string
  accent: string
  tags: string[]
  favorite: number
  status: BookStatus
  progress: ReadingProgress
  addedAt: number
  lastOpenedAt: number
  finishedAt: number | null
  language: string | null
  subject: string | null
  insight?: DocumentInsight | null
  /** Cloud storage & sharing metadata. */
  cloudStatus?: CloudStatus
  storagePath?: string | null
  cloudUrl?: string | null
  shareCode?: string | null
  sharedAt?: number | null
  /** SHA-256 hex digest of the PDF file for local-first dedupe & integrity cross-checks. */
  contentHash?: string | null
  syncedContentHash?: string | null
  syncedMetaHash?: string | null
  shareSyncedHash?: string | null
  updatedAt?: number
}

export interface BookFile {
  id: string
  blob: Blob
}

export interface Bookmark {
  id: string
  bookId: string
  page: number
  label: string
  createdAt: number
}

export type HighlightColor = 'amber' | 'emerald' | 'sky' | 'rose'

export interface HighlightRect {
  x: number
  y: number
  w: number
  h: number
}

export interface Highlight {
  id: string
  bookId: string
  page: number
  color: HighlightColor
  text: string
  note: string
  rects: HighlightRect[]
  createdAt: number
}

export interface ReadingSession {
  id: string
  bookId: string
  date: string
  seconds: number
  updatedAt: number
}

export interface ImportResult {
  book: Book
  duplicate: boolean
}

export interface PageSize {
  width: number
  height: number
}

export interface TocItem {
  id: string
  title: string
  page: number | null
  depth: number
  children: TocItem[]
  /** True when the entry was rebuilt from the page layout instead of the PDF outline. */
  inferred?: boolean
}

export interface SearchHit {
  page: number
  index: number
  snippet: string
  start: number
  length: number
}

export interface SharedBookRecord {
  code: string
  bookId: string
  ownerId: string
  ownerName: string
  title: string
  author: string
  fileName: string
  size: number
  pageCount: number
  cover: string
  accent: string
  tags: string[]
  downloadUrl: string
  storagePath: string
  contentHash?: string | null
  views: number
  createdAt: number
  allowDownload: boolean
}

export interface SharedCacheRecord {
  code: string
  bookId: string
  contentHash?: string | null
  record: SharedBookRecord
  cachedAt: number
}

export interface SyncStateRecord {
  key: string
  value: string
  updatedAt: number
}

export interface LocalAuditReport {
  checkedBooks: number
  persisted: boolean
  intactLocalFiles: number
  restoredFromLocal: number
  hashesComputed: number
  statusesHealed: number
  orphanBlobsCleaned: number
  missingLocalFiles: number
}

export type TranslatedBlockType =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'quote'
  | 'verse'
  | 'caption'
  | 'table'
  | 'figure'

export interface TranslatedBlock {
  type: TranslatedBlockType
  text: string
  level?: number
}

export interface TranslatedPage {
  /** Composite key `${bookId}:${lang}:${page}`. */
  id: string
  bookId: string
  lang: string
  page: number
  blocks: TranslatedBlock[]
  mode?: 'translate' | 'transform'
  model: string
  updatedAt: number
}

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  selection?: { page: number; text: string }
  toolNotes?: string[]
  model?: string
  createdAt: number
}

export interface AiChatThread {
  bookId: string
  messages: AiChatMessage[]
  updatedAt: number
}

export interface AiConversation {
  id: string
  bookId: string
  title: string
  messages: AiChatMessage[]
  createdAt: number
  updatedAt: number
}

export interface AiModelProfile {
  id: string
  ownerId: string
  name: string
  endpoint: string
  apiKey: string
  model: string
  targetLang: string
  temperature: number
  topP: number
  maxTokens: number
  /** 1 when currently selected as active model for this account. */
  isDefault: number
  updatedAt: number
}

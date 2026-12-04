import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { getFirestore, type Firestore } from 'firebase/firestore'
import { getStorage, type FirebaseStorage } from 'firebase/storage'

export interface FirebaseWebConfig {
  apiKey: string
  authDomain: string
  projectId: string
  storageBucket: string
  messagingSenderId: string
  appId: string
}

const STORAGE_KEY = 'lumen.firebase.config'

function cleanField(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function isValidConfig(config: Partial<FirebaseWebConfig> | null | undefined): config is FirebaseWebConfig {
  return Boolean(
    config &&
      config.apiKey &&
      config.authDomain &&
      config.projectId &&
      config.storageBucket &&
      config.appId,
  )
}

/**
 * Optional static Firebase Web App config (can be filled directly here or via
 * `.env` variables `VITE_FIREBASE_*`). Environment variables take precedence.
 */
const STATIC_FIREBASE_CONFIG: Partial<FirebaseWebConfig> = {}

function readEnvConfig(): FirebaseWebConfig | null {
  const env = import.meta.env as Record<string, string | undefined>
  const candidate: Partial<FirebaseWebConfig> = {
    apiKey: cleanField(env.VITE_FIREBASE_API_KEY) || cleanField(STATIC_FIREBASE_CONFIG.apiKey),
    authDomain:
      cleanField(env.VITE_FIREBASE_AUTH_DOMAIN) || cleanField(STATIC_FIREBASE_CONFIG.authDomain),
    projectId:
      cleanField(env.VITE_FIREBASE_PROJECT_ID) || cleanField(STATIC_FIREBASE_CONFIG.projectId),
    storageBucket:
      cleanField(env.VITE_FIREBASE_STORAGE_BUCKET) ||
      cleanField(STATIC_FIREBASE_CONFIG.storageBucket),
    messagingSenderId:
      cleanField(env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
      cleanField(STATIC_FIREBASE_CONFIG.messagingSenderId),
    appId: cleanField(env.VITE_FIREBASE_APP_ID) || cleanField(STATIC_FIREBASE_CONFIG.appId),
  }
  return isValidConfig(candidate) ? candidate : null
}

function readStoredConfig(): FirebaseWebConfig | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<FirebaseWebConfig>
    return isValidConfig(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function getFirebaseConfigSource(): 'env' | 'local' | 'none' {
  if (readStoredConfig()) return 'local'
  if (readEnvConfig()) return 'env'
  return 'none'
}

export function getFirebaseConfig(): FirebaseWebConfig | null {
  return readStoredConfig() ?? readEnvConfig()
}

export function isFirebaseConfigured() {
  return getFirebaseConfig() !== null
}

/**
 * Parses either raw JSON or a JS snippet pasted directly from Firebase Console
 * (e.g. `const firebaseConfig = { apiKey: "...", projectId: "..." };`).
 */
export function parseFirebaseConfigInput(raw: string): FirebaseWebConfig | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const tryParse = (input: string) => {
    try {
      const parsed = JSON.parse(input) as Partial<FirebaseWebConfig>
      const normalized: Partial<FirebaseWebConfig> = {
        apiKey: cleanField(parsed.apiKey),
        authDomain: cleanField(parsed.authDomain),
        projectId: cleanField(parsed.projectId),
        storageBucket: cleanField(parsed.storageBucket),
        messagingSenderId: cleanField(parsed.messagingSenderId),
        appId: cleanField(parsed.appId),
      }
      return isValidConfig(normalized) ? normalized : null
    } catch {
      return null
    }
  }

  const direct = tryParse(trimmed)
  if (direct) return direct

  // Extract `{ ... }` block and convert JS object literal keys/quotes to JSON.
  const braceStart = trimmed.indexOf('{')
  const braceEnd = trimmed.lastIndexOf('}')
  if (braceStart !== -1 && braceEnd > braceStart) {
    const body = trimmed
      .slice(braceStart, braceEnd + 1)
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/'([^']*)'/g, '"$1"')
      .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
      .replace(/,\s*([}\]])/g, '$1')
    const parsed = tryParse(body)
    if (parsed) return parsed
  }

  return null
}

export interface FirebaseServices {
  app: FirebaseApp
  auth: Auth
  firestore: Firestore
  storage: FirebaseStorage
  config: FirebaseWebConfig
}

let cachedServices: FirebaseServices | null = null
let cachedKey = ''

export function getFirebaseServices(): FirebaseServices | null {
  const config = getFirebaseConfig()
  if (!config) return null
  const fingerprint = `${config.projectId}:${config.apiKey}:${config.storageBucket}`
  if (cachedServices && cachedKey === fingerprint) return cachedServices

  const existing = getApps().find((app) => app.name === 'lumen-cloud')
  const app = existing ?? initializeApp(config, 'lumen-cloud')
  cachedServices = {
    app,
    auth: getAuth(app),
    firestore: getFirestore(app),
    storage: getStorage(app),
    config,
  }
  cachedKey = fingerprint
  return cachedServices
}

export async function resetFirebaseServices() {
  cachedServices = null
  cachedKey = ''
  const existing = getApps().find((app) => app.name === 'lumen-cloud')
  if (existing) {
    await deleteApp(existing).catch(() => undefined)
  }
}

export async function saveFirebaseConfig(config: FirebaseWebConfig) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  await resetFirebaseServices()
}

export async function clearFirebaseConfig() {
  window.localStorage.removeItem(STORAGE_KEY)
  await resetFirebaseServices()
}

export function firebaseErrorMessage(error: unknown): string {
  const code = (error as { code?: string } | null)?.code ?? ''
  switch (code) {
    case 'auth/invalid-email':
      return 'Địa chỉ email không hợp lệ.'
    case 'auth/user-disabled':
      return 'Tài khoản này đã bị vô hiệu hoá.'
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Email hoặc mật khẩu không chính xác.'
    case 'auth/email-already-in-use':
      return 'Email này đã được đăng ký. Hãy chuyển sang đăng nhập.'
    case 'auth/weak-password':
      return 'Mật khẩu quá yếu — cần tối thiểu 6 ký tự.'
    case 'auth/too-many-requests':
      return 'Thử quá nhiều lần. Vui lòng đợi một lát rồi thử lại.'
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Cửa sổ đăng nhập đã bị đóng.'
    case 'auth/popup-blocked':
      return 'Trình duyệt đã chặn cửa sổ bật lên. Hãy cho phép popup và thử lại.'
    case 'auth/account-exists-with-different-credential':
      return 'Email này đã liên kết với phương thức đăng nhập khác.'
    case 'auth/operation-not-allowed':
      return 'Phương thức đăng nhập này chưa được bật trong Firebase Console.'
    case 'auth/unauthorized-domain':
      return 'Tên miền hiện tại chưa được thêm vào Authorized Domains trong Firebase Authentication.'
    case 'auth/network-request-failed':
      return 'Không thể kết nối mạng. Vui lòng kiểm tra đường truyền.'
    case 'storage/unauthorized':
    case 'permission-denied':
      return 'Chưa có quyền truy cập Firebase Firestore/Storage. Hãy kiểm tra lại Rules.'
    case 'storage/quota-exceeded':
      return 'Bộ nhớ Firebase Storage đã đầy.'
    case 'storage/canceled':
      return 'Đã huỷ tải tệp lên đám mây.'
    default:
      return error instanceof Error && error.message
        ? error.message
        : 'Đã xảy ra lỗi kết nối Firebase.'
  }
}

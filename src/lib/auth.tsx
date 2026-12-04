import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  createUserWithEmailAndPassword,
  GithubAuthProvider,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth'
import { toast } from 'sonner'
import { AuthContext, type AuthContextValue } from '@/lib/authContext'
import { pullCloudLibrary } from '@/lib/cloudSync'
import { LOCAL_OWNER, reconcileLocalLibrary } from '@/lib/db'
import { firebaseErrorMessage, getFirebaseServices, isFirebaseConfigured } from '@/lib/firebase'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [configEpoch, setConfigEpoch] = useState(0)
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(() => isFirebaseConfigured())
  const [syncing, setSyncing] = useState(false)
  const [authOpen, setAuthOpen] = useState(false)

  const configured = useMemo(() => {
    void configEpoch
    return isFirebaseConfigured()
  }, [configEpoch])

  const syncUserLibrary = useCallback(async (uid: string, quiet = true, force = false) => {
    setSyncing(true)
    try {
      await reconcileLocalLibrary(uid).catch(() => undefined)
      const added = await pullCloudLibrary(uid, { force })
      if (added > 0 && !quiet) {
        toast.success(`Đã đồng bộ ${added} sách từ đám mây`)
      } else if (force && !quiet && added === 0) {
        toast.success('Thư viện cục bộ và đám mây đã khớp dữ liệu')
      }
      window.dispatchEvent(new Event('lumen:library-changed'))
    } catch (error) {
      if (!quiet) {
        toast.error('Không thể đồng bộ thư viện đám mây', {
          description: firebaseErrorMessage(error),
        })
      }
    } finally {
      setSyncing(false)
    }
  }, [])

  useEffect(() => {
    const services = getFirebaseServices()
    if (!services) return

    const unsubscribe = onAuthStateChanged(services.auth, (nextUser) => {
      setUser(nextUser)
      setLoading(false)
      if (nextUser) {
        void syncUserLibrary(nextUser.uid, true)
      }
    })
    return () => unsubscribe()
  }, [configEpoch, syncUserLibrary])

  useEffect(() => {
    if (!user) return
    const onOnline = () => void syncUserLibrary(user.uid, true)
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [user, syncUserLibrary])

  const requireAuth = () => {
    const services = getFirebaseServices()
    if (!services) {
      throw new Error('Hệ thống đám mây Firebase chưa được kích hoạt trong cấu hình của ứng dụng.')
    }
    return services.auth
  }

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    const auth = requireAuth()
    await signInWithEmailAndPassword(auth, email.trim(), password)
    setAuthOpen(false)
    toast.success('Đăng nhập thành công')
  }, [])

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      const auth = requireAuth()
      const credential = await createUserWithEmailAndPassword(auth, email.trim(), password)
      const trimmedName = displayName.trim()
      if (trimmedName) {
        await updateProfile(credential.user, { displayName: trimmedName }).catch(() => undefined)
      }
      setAuthOpen(false)
      toast.success('Tạo tài khoản thành công')
    },
    [],
  )

  const sendPasswordReset = useCallback(async (email: string) => {
    const auth = requireAuth()
    await sendPasswordResetEmail(auth, email.trim())
    toast.success('Đã gửi email đặt lại mật khẩu', {
      description: 'Kiểm tra hộp thư đến hoặc thư rác của bạn.',
    })
  }, [])

  const signInWithGoogle = useCallback(async () => {
    const auth = requireAuth()
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' })
    await signInWithPopup(auth, provider)
    setAuthOpen(false)
    toast.success('Đã đăng nhập bằng Google')
  }, [])

  const signInWithGithub = useCallback(async () => {
    const auth = requireAuth()
    const provider = new GithubAuthProvider()
    await signInWithPopup(auth, provider)
    setAuthOpen(false)
    toast.success('Đã đăng nhập bằng GitHub')
  }, [])

  const signInAsCloudGuest = useCallback(async () => {
    const auth = requireAuth()
    await signInAnonymously(auth)
    setAuthOpen(false)
    toast.success('Đã tạo phiên đám mây nhanh')
  }, [])

  const signOutAccount = useCallback(async () => {
    const services = getFirebaseServices()
    if (!services) return
    await signOut(services.auth)
    toast.info('Đã đăng xuất — chuyển về thư viện cục bộ')
  }, [])

  const syncNow = useCallback(async () => {
    if (!user) return
    await syncUserLibrary(user.uid, false, true)
  }, [syncUserLibrary, user])

  const reloadFirebase = useCallback(() => {
    const ready = isFirebaseConfigured()
    if (!ready) setUser(null)
    setLoading(ready)
    setConfigEpoch((value) => value + 1)
  }, [])

  const effectiveUser = configured ? user : null
  const effectiveLoading = configured ? loading : false
  const ownerId = effectiveUser?.uid ?? LOCAL_OWNER

  const value = useMemo<AuthContextValue>(
    () => ({
      user: effectiveUser,
      ownerId,
      loading: effectiveLoading,
      configured,
      syncing,
      authOpen,
      openAuth: () => setAuthOpen(true),
      closeAuth: () => setAuthOpen(false),
      signInWithEmail,
      signUpWithEmail,
      sendPasswordReset,
      signInWithGoogle,
      signInWithGithub,
      signInAsCloudGuest,
      signOutAccount,
      syncNow,
      reloadFirebase,
    }),
    [
      authOpen,
      configured,
      effectiveLoading,
      effectiveUser,
      ownerId,
      reloadFirebase,
      signInAsCloudGuest,
      signInWithEmail,
      signInWithGithub,
      signInWithGoogle,
      signOutAccount,
      signUpWithEmail,
      sendPasswordReset,
      syncNow,
      syncing,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

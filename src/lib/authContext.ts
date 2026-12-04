import { createContext, useContext } from 'react'
import type { User } from 'firebase/auth'

export interface AuthContextValue {
  user: User | null
  /** `'local'` when using offline guest mode, or Firebase `user.uid` when signed in. */
  ownerId: string
  loading: boolean
  configured: boolean
  syncing: boolean
  authOpen: boolean
  openAuth: () => void
  closeAuth: () => void
  signInWithEmail: (email: string, password: string) => Promise<void>
  signUpWithEmail: (email: string, password: string, displayName: string) => Promise<void>
  sendPasswordReset: (email: string) => Promise<void>
  signInWithGoogle: () => Promise<void>
  signInWithGithub: () => Promise<void>
  signInAsCloudGuest: () => Promise<void>
  signOutAccount: () => Promise<void>
  syncNow: () => Promise<void>
  reloadFirebase: () => void
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}

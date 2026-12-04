import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  DEFAULT_AI_CONFIG,
  getAiConfig,
  isAiConfigured,
  normalizeEndpoint,
  saveAiConfig,
  type AiConfig,
} from '@/lib/aiConfig'
import { useAuth } from '@/lib/authContext'
import { syncAiProfilesToCloud } from '@/lib/cloudSync'
import {
  deleteAiProfile,
  getAiProfilesForOwner,
  LOCAL_OWNER,
  saveAiProfile,
  setActiveAiProfile,
} from '@/lib/db'
import type { AiModelProfile } from '@/lib/types'
import { uid } from '@/lib/utils'

export interface AiProfileDraft {
  id?: string
  name: string
  endpoint: string
  apiKey: string
  model: string
  targetLang: string
  temperature: number
  topP: number
  maxTokens: number
}

export function profileToConfig(profile: AiModelProfile): AiConfig {
  return {
    endpoint: profile.endpoint,
    apiKey: profile.apiKey,
    model: profile.model,
    targetLang: profile.targetLang,
    temperature: profile.temperature,
    topP: profile.topP,
    maxTokens: profile.maxTokens,
  }
}

export function deriveProfileName(model: string, endpoint: string): string {
  const cleanModel = model.trim().replace(/^models\//i, '')
  if (cleanModel) {
    try {
      const host = new URL(normalizeEndpoint(endpoint)).hostname
      if (host === 'localhost' || host === '127.0.0.1') {
        return `${cleanModel} (Local)`
      }
    } catch {
      // ignore
    }
    return cleanModel
  }
  return 'Model AI'
}

export function useAiProfiles() {
  const { user, ownerId } = useAuth()
  const migratedRef = useRef<string | null>(null)

  const profiles = useLiveQuery(
    () => getAiProfilesForOwner(ownerId),
    [ownerId],
  )

  // One-time seamless import of legacy single-config localStorage entry into Dexie aiProfiles.
  useEffect(() => {
    if (profiles === undefined) return
    if (profiles.length > 0) return
    if (migratedRef.current === ownerId) return
    migratedRef.current = ownerId

    const legacy = getAiConfig()
    if (!isAiConfigured(legacy)) return

    const migrated: AiModelProfile = {
      id: uid(),
      ownerId,
      name: deriveProfileName(legacy.model, legacy.endpoint),
      endpoint: normalizeEndpoint(legacy.endpoint),
      apiKey: legacy.apiKey,
      model: legacy.model,
      targetLang: legacy.targetLang,
      temperature: legacy.temperature,
      topP: legacy.topP,
      maxTokens: legacy.maxTokens,
      isDefault: 1,
      updatedAt: Date.now(),
    }
    void saveAiProfile(migrated).then(() => {
      if (user && ownerId !== LOCAL_OWNER) {
        void syncAiProfilesToCloud(user.uid).catch(() => undefined)
      }
    })
  }, [ownerId, profiles, user])

  const activeProfile = useMemo(() => {
    if (!profiles || profiles.length === 0) return null
    return profiles.find((p) => p.isDefault === 1) ?? profiles[0]
  }, [profiles])

  const activeConfig = useMemo<AiConfig>(() => {
    if (activeProfile) return profileToConfig(activeProfile)
    return getAiConfig()
  }, [activeProfile])

  // Mirror the active profile to localStorage so sync consumers stay aligned.
  useEffect(() => {
    if (!activeProfile) return
    const next = profileToConfig(activeProfile)
    const current = getAiConfig()
    if (
      current.endpoint !== next.endpoint ||
      current.apiKey !== next.apiKey ||
      current.model !== next.model ||
      current.targetLang !== next.targetLang ||
      current.temperature !== next.temperature ||
      current.topP !== next.topP ||
      current.maxTokens !== next.maxTokens
    ) {
      saveAiConfig(next)
    }
  }, [activeProfile])

  const syncIfSignedIn = useCallback(() => {
    if (user && ownerId !== LOCAL_OWNER) {
      void syncAiProfilesToCloud(user.uid).catch(() => undefined)
    }
  }, [ownerId, user])

  const upsertProfile = useCallback(
    async (draft: AiProfileDraft, makeActive = true): Promise<AiModelProfile> => {
      const normalizedEndpoint = normalizeEndpoint(draft.endpoint)
      const cleanModel = draft.model.trim()
      const cleanName = draft.name.trim() || deriveProfileName(cleanModel, normalizedEndpoint)
      const profile: AiModelProfile = {
        id: draft.id || uid(),
        ownerId,
        name: cleanName,
        endpoint: normalizedEndpoint,
        apiKey: draft.apiKey.trim(),
        model: cleanModel,
        targetLang: draft.targetLang.trim() || DEFAULT_AI_CONFIG.targetLang,
        temperature: Math.round(Math.min(1.5, Math.max(0, draft.temperature)) * 100) / 100,
        topP: Math.round(Math.min(1, Math.max(0.1, draft.topP)) * 100) / 100,
        maxTokens: Math.min(65536, Math.max(256, Math.round(draft.maxTokens))),
        isDefault: makeActive ? 1 : 0,
        updatedAt: Date.now(),
      }
      await saveAiProfile(profile)
      if (makeActive) {
        saveAiConfig(profileToConfig(profile))
      }
      syncIfSignedIn()
      return profile
    },
    [ownerId, syncIfSignedIn],
  )

  const selectProfile = useCallback(
    async (profileId: string) => {
      const target = (profiles ?? []).find((item) => item.id === profileId)
      if (!target) return
      await setActiveAiProfile(ownerId, profileId)
      saveAiConfig(profileToConfig(target))
      syncIfSignedIn()
    },
    [ownerId, profiles, syncIfSignedIn],
  )

  const removeProfile = useCallback(
    async (profileId: string) => {
      await deleteAiProfile(ownerId, profileId)
      syncIfSignedIn()
    },
    [ownerId, syncIfSignedIn],
  )

  const updateActiveLang = useCallback(
    async (targetLang: string) => {
      saveAiConfig({ targetLang })
      if (!activeProfile) return
      await saveAiProfile({
        ...activeProfile,
        targetLang,
        updatedAt: Date.now(),
      })
      syncIfSignedIn()
    },
    [activeProfile, syncIfSignedIn],
  )

  return {
    profiles: profiles ?? [],
    ready: profiles !== undefined,
    activeProfile,
    activeConfig,
    configured: isAiConfigured(activeConfig),
    upsertProfile,
    selectProfile,
    removeProfile,
    updateActiveLang,
  }
}

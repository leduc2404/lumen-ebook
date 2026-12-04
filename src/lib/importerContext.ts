import { createContext, useContext } from 'react'

export type ImportStatus = 'queued' | 'processing' | 'done' | 'duplicate' | 'error'

export interface ImportItem {
  id: string
  name: string
  status: ImportStatus
  error?: string
  title?: string
}

export interface ImporterContextValue {
  items: ImportItem[]
  busy: boolean
  importFiles: (files: File[] | FileList) => void
  dismiss: () => void
}

export const ImporterContext = createContext<ImporterContextValue | null>(null)

export function useImporter() {
  const context = useContext(ImporterContext)
  if (!context) throw new Error('useImporter must be used inside ImportProvider')
  return context
}

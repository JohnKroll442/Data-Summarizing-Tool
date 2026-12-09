import { useContext } from 'react'
import { HarDataContext } from './HarDataContext'

export function useHarData() {
  const ctx = useContext(HarDataContext)
  if (!ctx) throw new Error('useHarData must be used within a HarDataProvider')
  return ctx
}

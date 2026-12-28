import { createContext, type RefObject } from 'react'

export const RecoveryRoute = createContext<RefObject<string[]>>({ current: [] })

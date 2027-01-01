/** The node whose title should open for renaming: one that was just made. */
import { create } from 'zustand'

export const useNaming = create<{ nodeId: string | null }>(() => ({ nodeId: null }))

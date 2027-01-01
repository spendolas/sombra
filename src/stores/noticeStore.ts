/** A short line over the canvas that explains why something did not happen. Goes away by itself. */
import { create } from 'zustand'

export const useNotice = create<{ text: string | null }>(() => ({ text: null }))

let timer: ReturnType<typeof setTimeout> | undefined
export function say(text: string): void {
  useNotice.setState({ text })
  clearTimeout(timer)
  timer = setTimeout(() => useNotice.setState({ text: null }), 3500)
}

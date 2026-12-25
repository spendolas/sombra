/**
 * Arrow keys in a number field: Up / Down change the value by one step, with
 * Shift by ten. Returns the signed number of steps, or 0 for any other key
 * (including Cmd / Ctrl / Alt + arrow, which keep their text-editing meaning).
 */
export function arrowSteps(e: {
  key: string
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
}): number {
  if (e.metaKey || e.ctrlKey || e.altKey) return 0
  const size = e.shiftKey ? 10 : 1
  if (e.key === 'ArrowUp') return size
  if (e.key === 'ArrowDown') return -size
  return 0
}

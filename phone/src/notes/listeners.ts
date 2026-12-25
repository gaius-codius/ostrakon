// Who to tell about a change. One that throws is reported and skipped, so what a screen does while
// drawing never looks like a failed save and never stops the sync.
export const openListeners = () => {
  const all = new Set<() => void>()
  return {
    // Returns the way to stop.
    add: (listener: () => void) => {
      all.add(listener)
      return () => {
        all.delete(listener)
      }
    },
    tell: () => {
      for (const listener of all) {
        try {
          listener()
        } catch (error) {
          console.error('ostrakon: drawing a change failed', error)
        }
      }
    },
    clear: () => all.clear(),
  }
}

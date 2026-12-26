import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Alert, Pressable, StyleSheet, View } from 'react-native'

import type { Done } from '../notes/actions'
import { RADIUS, SIZE, SPACE } from '../theme'
import { Txt } from './text'
import { useTheme } from './use-theme'

type Said = { text: string; about: string; undo: (() => string | null) | null }
type Toasts = { said: Said | null; say: (text: string, about?: string) => void; done: (done: Done, about?: string) => boolean; undo: () => void }

const Shown = createContext<Toasts | null>(null)

// The web app's five seconds; longer with a screen reader, which has to get to Undo first.
const STAYS_MS = 5000
const STAYS_READ_MS = 20_000

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [said, setSaid] = useState<Said | null>(null)
  const isRead = useRef(false)
  useEffect(() => {
    const set = (isOn: boolean) => {
      isRead.current = isOn
    }
    AccessibilityInfo.isScreenReaderEnabled().then(set, () => {})
    const follow = AccessibilityInfo.addEventListener('screenReaderChanged', set)
    return () => follow.remove()
  }, [])
  useEffect(() => {
    if (!said) return
    // Above what the screen reader says of a page or a sheet going away.
    AccessibilityInfo.announceForAccessibilityWithOptions(said.undo ? `${said.text}. Undo is at the bottom of the screen.` : said.text, {
      priority: 'high',
    })
    const timer = setTimeout(() => setSaid(null), isRead.current ? STAYS_READ_MS : STAYS_MS)
    return () => clearTimeout(timer)
  }, [said])
  const say = useCallback((text: string, about = '') => setSaid({ text, about, undo: null }), [])
  // Says what an action did, with Undo, or why it didn't. Whether it did.
  const done = useCallback((result: Done, about = '') => {
    if (result.ok) setSaid({ text: result.said, about, undo: result.undo })
    else Alert.alert('Not saved', result.reason)
    return result.ok
  }, [])
  // The one already undone: a second tap would say it couldn't be.
  const undone = useRef<Said | null>(null)
  const undo = useCallback(() => {
    if (!said?.undo || undone.current === said) return
    undone.current = said
    const reason = said.undo()
    setSaid(reason === null ? null : { text: reason, about: '', undo: null })
    if (reason === null) AccessibilityInfo.announceForAccessibility('Undone')
  }, [said])
  const value = useMemo(() => ({ said, say, done, undo }), [said, say, done, undo])
  return <Shown.Provider value={value}>{children}</Shown.Provider>
}

export const useToast = () => {
  const toasts = useContext(Shown)
  if (!toasts) throw new Error('no toasts above this screen')
  return toasts
}

// What just happened, with Undo, floating over the bottom of the view it's in. That view has to be the
// screen above the bar at the bottom: outside its parent's edges, TalkBack can't reach it.
export const Toast = () => {
  const { colour } = useTheme()
  const { said, undo } = useToast()
  if (!said) return null
  return (
    <View style={[styles.toast, { backgroundColor: colour.raised, borderColor: colour.line }]}>
      <View style={styles.words}>
        <Txt type='heading' numberOfLines={2}>
          {said.text}
          {said.about !== '' && <Txt type='heading' colour='dim'>{` · ${said.about.split('\n')[0]}`}</Txt>}
        </Txt>
      </View>
      {said.undo && (
        <Pressable accessibilityRole='button' onPress={undo} style={({ pressed }) => [styles.undo, { opacity: pressed ? 0.7 : 1 }]}>
          <Txt type='label' colour='accentText'>
            Undo
          </Txt>
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    bottom: SPACE.s,
    left: SPACE.gutter,
    right: SPACE.gutter,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: SIZE.button,
    borderRadius: RADIUS.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: SPACE.l,
  },
  words: { flex: 1, paddingVertical: SPACE.m },
  undo: { minWidth: SIZE.target, minHeight: SIZE.target, alignItems: 'center', justifyContent: 'center', paddingHorizontal: SPACE.l },
})

import { Stack, useRouter } from 'expo-router'
import { type ComponentRef, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, type FlatList, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { type Group, listOf } from '../list'
import { matching, wordsOf } from '../search'
import { SPACE } from '../theme'
import { HeaderButton } from '../ui/button'
import { type Item, NoteList, NothingOpen } from '../ui/note-list'
import { SearchField } from '../ui/search-field'
import { Txt } from '../ui/text'
import { Toast } from '../ui/toast'
import { countOf } from '../ui/use-connect'
import { useKeyboardCover } from '../ui/use-keyboard'
import { useHub, useNotes } from '../ui/use-phone'

const foundIn = (groups: readonly Group[]) => {
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0)
  return count === 0 ? '' : `${countOf(count)} in ${groups.length} project${groups.length === 1 ? '' : 's'}`
}

// The open notes that match what's typed. Back on this page from a note, the search is still there.
export default function Search() {
  const router = useRouter()
  const { top, bottom } = useSafeAreaInsets()
  const { notes } = useNotes()
  const { link, hasAll } = useHub()
  const page = useRef<ComponentRef<typeof View>>(null)
  const { cover, measure } = useKeyboardCover(page)
  const [typed, setTyped] = useState('')
  // The list may fall behind the typing, and then skips to the latest.
  const asked = useDeferredValue(typed).trim()
  const words = wordsOf(asked)
  const { groups } = useMemo(() => listOf(notes), [notes])
  const found = useMemo(() => matching(groups, words), [groups, words])

  const rows = useRef<FlatList<Item>>(null)
  // Another search starts at the top.
  useEffect(() => rows.current?.scrollToOffset({ offset: 0, animated: false }), [words])

  // With none, there may be nothing open at all, or a match among notes that haven't come yet.
  const isNone = found.length === 0 && words !== '' && (link.kind === 'none' || hasAll)
  const none = `No open notes match “${asked}”`
  const result = isNone ? none : foundIn(found)
  // Read out once the typing rests.
  useEffect(() => {
    if (words === '' || result === '') return
    const timer = setTimeout(() => AccessibilityInfo.announceForAccessibility(result), 1000)
    return () => clearTimeout(timer)
  }, [words, result])

  return (
    <View ref={page} onLayout={measure} style={[styles.screen, { paddingTop: top, paddingBottom: Math.max(bottom, cover) }]}>
      <Stack.Screen options={{ headerShown: false, animation: 'fade' }} />
      <View style={styles.bar}>
        <View style={styles.field}>
          <SearchField label='Search notes' autoFocus returnKeyType='search' value={typed} onChangeText={setTyped} />
        </View>
        <HeaderButton label='Cancel' onPress={() => router.back()} />
      </View>
      <View style={styles.screen}>
        <NoteList
          list={rows}
          groups={found}
          words={words}
          header={
            found.length === 0 ? undefined : (
              <View style={styles.count}>
                <Txt type='meta' colour='dim'>
                  {result}
                </Txt>
              </View>
            )
          }
          empty={
            isNone ? (
              <View style={styles.none} accessible>
                <Txt type='label'>{none}</Txt>
                <Txt colour='dim'>Archived and sent notes aren't searched.</Txt>
              </View>
            ) : (
              <NothingOpen />
            )
          }
        />
        <Toast />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.xs },
  field: { flex: 1 },
  count: { paddingHorizontal: SPACE.xs },
  none: { alignItems: 'center', gap: SPACE.xs, paddingVertical: SPACE.xl * 2 },
})

import { useRouter } from 'expo-router'
import { memo, type ReactElement, type RefObject, useCallback, useMemo } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'

import { ageOf } from '../../../plugin/src/model'
import type { Group } from '../list'
import { archive } from '../notes/actions'
import type { Shown } from '../notes/store'
import { SPACE } from '../theme'
import { CardPiece, GroupHead, NoteRow } from './notes'
import { SwipeRow } from './swipe-row'
import { Txt } from './text'
import { useToast } from './toast'
import { useNow } from './use-now'
import { useHub, usePhone } from './use-phone'

export type Item = { id: string; group: Group; row: Shown | null; isFirst: boolean; isLast: boolean }

// One line of the list each: a project's heading, or a note. A long list draws only what's in sight.
const itemsOf = (groups: readonly Group[]): Item[] =>
  groups.flatMap((group, at) => [
    { id: `head ${group.key}`, group, row: null, isFirst: at === 0, isLast: false },
    ...group.rows.map((row, i) => ({ id: row.note.id, group, row, isFirst: i === 0, isLast: i === group.rows.length - 1 })),
  ])

type RowProps = {
  row: Shown
  isFirst: boolean
  isLast: boolean
  age: string
  words: string
  onOpen: (id: string) => void
  onArchive: (id: string) => boolean
}

const Row = memo(({ row: { note, isQueued }, isFirst, isLast, age, words, onOpen, onArchive }: RowProps) => (
  <CardPiece isFirst={isFirst} isLast={isLast}>
    <SwipeRow onArchive={() => onArchive(note.id)}>
      <NoteRow
        isFirst={isFirst}
        text={note.text}
        age={age}
        by={note.by}
        isQueued={isQueued}
        words={words}
        onPress={() => onOpen(note.id)}
        onArchive={() => onArchive(note.id)}
      />
    </SwipeRow>
  </CardPiece>
))

export const NothingOpen = () => {
  const { link, hasAll, state } = useHub()
  // There may be notes at the hub that haven't come yet.
  const isMissing = link.kind !== 'none' && !hasAll
  return (
    <View style={styles.empty} accessible accessibilityLiveRegion='polite'>
      <Txt type='label'>{!isMissing ? 'Nothing open' : state.isWrong ? "Your notes haven't arrived yet" : 'Getting your notes…'}</Txt>
      {!isMissing && <Txt colour='dim'>Your notes land here, sorted by project.</Txt>}
    </View>
  )
}

type Props = {
  groups: readonly Group[]
  // What a search looks for, to mark in the notes.
  words?: string
  header?: ReactElement
  empty: ReactElement
  list?: RefObject<FlatList<Item> | null>
}

// Notes by project. A tap opens one, and a swipe left archives it.
export const NoteList = ({ groups, words = '', header, empty, list }: Props) => {
  const router = useRouter()
  const { store } = usePhone()
  const { done } = useToast()
  const now = useNow()
  const items = useMemo(() => itemsOf(groups), [groups])
  const putAway = useCallback((id: string) => done(archive(store, id), store.snapshot().notes.get(id)?.note.text), [store, done])
  const open = useCallback((id: string) => router.navigate({ pathname: '/note', params: { id } }), [router])
  const draw = useCallback(
    ({ item: { group, row, isFirst, isLast } }: { item: Item }) =>
      row ? (
        <Row row={row} isFirst={isFirst} isLast={isLast} age={ageOf(row.note.updated, now)} words={words} onOpen={open} onArchive={putAway} />
      ) : (
        <View style={isFirst ? styles.headFirst : styles.head}>
          <GroupHead project={group.key} name={group.name} />
        </View>
      ),
    [now, words, open, putAway],
  )
  return (
    <FlatList
      ref={list}
      data={items}
      keyExtractor={item => item.id}
      renderItem={draw}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      keyboardShouldPersistTaps='handled'
      keyboardDismissMode='on-drag'
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={styles.page}
      style={styles.screen}
    />
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.s, paddingBottom: SPACE.xl },
  head: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.xl, paddingBottom: SPACE.s },
  headFirst: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.l, paddingBottom: SPACE.s },
  empty: { alignItems: 'center', gap: SPACE.xs, paddingVertical: SPACE.xl * 2 },
})

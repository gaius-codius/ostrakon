import { Stack, useRouter } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { ageOf } from '../../../plugin/src/model'
import { type Group, listOf } from '../list'
import { archive } from '../notes/actions'
import { CANT_SAVE, type Shown } from '../notes/store'
import { SIZE, SPACE } from '../theme'
import { Button } from '../ui/button'
import { Connect } from '../ui/connect'
import { Icon } from '../ui/icon'
import { CardPiece, GroupHead, NoteRow, StatusLine } from '../ui/notes'
import { Refusals } from '../ui/refusals'
import { SwipeRow } from '../ui/swipe-row'
import { Txt } from '../ui/text'
import { Toast, useToast } from '../ui/toast'
import { countOf, useAnnounced } from '../ui/use-connect'
import { useDraft } from '../ui/use-draft'
import { useNow } from '../ui/use-now'
import { useHub, useNotes, usePhone } from '../ui/use-phone'
import { useTheme } from '../ui/use-theme'
import { type Saved, WritingBar } from '../ui/writing-bar'

type Item = { id: string; group: Group; row: Shown | null; isFirst: boolean; isLast: boolean }

// One line of the list each: a project's heading, or a note. A long list draws only what's in sight.
const itemsOf = (groups: readonly Group[]): Item[] =>
  groups.flatMap((group, at) => [
    { id: `head ${group.key}`, group, row: null, isFirst: at === 0, isLast: false },
    ...group.rows.map((row, i) => ({ id: row.note.id, group, row, isFirst: i === 0, isLast: i === group.rows.length - 1 })),
  ])

type RowProps = { row: Shown; isFirst: boolean; isLast: boolean; age: string; onOpen: (id: string) => void; onArchive: (id: string) => boolean }

const Row = memo(({ row: { note, isQueued }, isFirst, isLast, age, onOpen, onArchive }: RowProps) => (
  <CardPiece isFirst={isFirst} isLast={isLast}>
    <SwipeRow onArchive={() => onArchive(note.id)}>
      <NoteRow
        isFirst={isFirst}
        text={note.text}
        age={age}
        by={note.by}
        isQueued={isQueued}
        onPress={() => onOpen(note.id)}
        onArchive={() => onArchive(note.id)}
      />
    </SwipeRow>
  </CardPiece>
))

// What the person should know before the notes: that they were damaged, aren't syncing, or were refused.
const Above = () => {
  const router = useRouter()
  const { store } = usePhone()
  const { status, state } = useHub()
  const [damage, setDamage] = useState(() => store.damage())
  const seen = () => {
    try {
      store.forgetDamage()
      setDamage(null)
    } catch {
      Alert.alert('Not saved', CANT_SAVE)
    }
  }
  useAnnounced(state.isWrong ? state.text : '')
  return (
    <View style={styles.above}>
      {damage && (
        <View style={styles.notice}>
          <StatusLine icon='problem' text='The notes on this phone were damaged' />
          <Txt type='meta' colour='textSoft'>
            {`${countOf(damage.kept)} that hadn't reached the hub ${damage.kept === 1 ? 'was' : 'were'} kept.${damage.isWhole ? '' : ' Some may be lost.'}`}
          </Txt>
          <Button label='OK' onPress={seen} />
        </View>
      )}
      {state.isWrong && (
        <View style={styles.notice}>
          <StatusLine icon={status.isOnline === false ? 'offline' : 'problem'} text={state.text} />
          {state.needsPairing && <Button label='Connect this phone' onPress={() => router.push('/hub')} />}
        </View>
      )}
      <Refusals />
    </View>
  )
}

const Empty = () => {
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

const NotesList = () => {
  const router = useRouter()
  const { store } = usePhone()
  const { notes, refused } = useNotes()
  const { link, status } = useHub()
  const now = useNow()
  const list = useMemo(() => listOf(notes), [notes])
  const items = useMemo(() => itemsOf(list.groups), [list])
  const { keep, drop, isKept } = useDraft(store.setDraft)
  const [draft] = useState(() => store.draft())
  const [savedId, setSavedId] = useState<string | null>(null)

  const save = (text: string, key: string | null) => {
    const kept = store.write(text, key === null ? null : (list.projects.get(key) ?? null))
    if (!kept.ok) return kept.reason
    drop()
    setSavedId(kept.note.id)
    return null
  }
  const savedTo = (id: string): Saved => {
    if (refused.some(item => item.note.id === id)) return 'refused'
    if (link.kind !== 'paired') return 'here'
    return notes.get(id)?.isQueued ? 'waiting' : 'synced'
  }
  // An edit that was open when the app was killed comes back, as the writing bar's draft does.
  useEffect(() => {
    if (store.edit()) router.navigate('/edit')
  }, [store, router])
  const { done } = useToast()
  const putAway = useCallback((id: string) => done(archive(store, id), store.snapshot().notes.get(id)?.note.text), [store, done])
  const open = useCallback((id: string) => router.navigate({ pathname: '/note', params: { id } }), [router])
  const draw = useCallback(
    ({ item: { group, row, isFirst, isLast } }: { item: Item }) =>
      row ? (
        <Row row={row} isFirst={isFirst} isLast={isLast} age={ageOf(row.note.updated, now)} onOpen={open} onArchive={putAway} />
      ) : (
        <View style={isFirst ? styles.headFirst : styles.head}>
          <GroupHead project={group.key} name={group.name} />
        </View>
      ),
    [now, open, putAway],
  )
  return (
    <View style={styles.screen}>
      <View style={styles.screen}>
        <FlatList
          data={items}
          keyExtractor={item => item.id}
          renderItem={draw}
          ListHeaderComponent={Above}
          ListEmptyComponent={Empty}
          contentInsetAdjustmentBehavior='automatic'
          contentContainerStyle={styles.page}
          style={styles.screen}
        />
        <Toast />
      </View>
      <WritingBar
        places={list.places}
        last={list.last}
        draft={draft}
        onDraft={keep}
        warning={isKept ? '' : CANT_SAVE}
        isOffline={status.isOnline === false}
        saved={savedId === null ? null : savedTo(savedId)}
        onSave={save}
      />
    </View>
  )
}

export default function Home() {
  const router = useRouter()
  const { colour } = useTheme()
  const { store } = usePhone()
  const { notes, refused } = useNotes()
  const { link } = useHub()
  // Until there's a hub there's nothing else to do here, unless notes are left from before, or lost.
  const [wasDamaged] = useState(() => store.damage() !== null)
  const isNew = link.kind === 'none' && notes.size === 0 && refused.length === 0 && !wasDamaged
  return (
    <>
      <Stack.Screen
        options={{
          title: isNew ? '' : 'Notes',
          headerRight: isNew
            ? undefined
            : () => (
                <Pressable accessibilityRole='button' accessibilityLabel='Hub' hitSlop={SPACE.xs} onPress={() => router.push('/hub')} style={styles.action}>
                  <Icon name='hub' />
                </Pressable>
              ),
        }}
      />
      {isNew ? (
        <ScrollView contentInsetAdjustmentBehavior='automatic' style={{ backgroundColor: colour.bg }} contentContainerStyle={styles.connect}>
          <Connect />
        </ScrollView>
      ) : (
        <NotesList />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.s, paddingBottom: SPACE.xl },
  connect: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.xl },
  above: { gap: SPACE.l },
  notice: { gap: SPACE.s, paddingBottom: SPACE.s },
  head: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.xl, paddingBottom: SPACE.s },
  headFirst: { paddingHorizontal: SPACE.xs, paddingTop: SPACE.l, paddingBottom: SPACE.s },
  empty: { alignItems: 'center', gap: SPACE.xs, paddingVertical: SPACE.xl * 2 },
  action: { width: SIZE.target, height: SIZE.target, alignItems: 'center', justifyContent: 'center' },
})

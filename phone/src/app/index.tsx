import { Stack, useRouter } from 'expo-router'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, AppState, FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { ageOf } from '../../../plugin/src/model'
import { type Group, listOf } from '../list'
import { CANT_SAVE, type Refused, type Shown } from '../notes/store'
import { SIZE, SPACE } from '../theme'
import { Button } from '../ui/button'
import { Connect } from '../ui/connect'
import { Icon } from '../ui/icon'
import { CardPiece, GroupHead, NoteRow, RefusedNote, StatusLine } from '../ui/notes'
import { Txt } from '../ui/text'
import { countOf, useAnnounced } from '../ui/use-connect'
import { useDraft } from '../ui/use-draft'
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

const Row = memo(({ row: { note, isQueued }, isFirst, isLast, age }: { row: Shown; isFirst: boolean; isLast: boolean; age: string }) => (
  <CardPiece isFirst={isFirst} isLast={isLast}>
    <NoteRow isFirst={isFirst} text={note.text} age={age} by={note.by} isQueued={isQueued} />
  </CardPiece>
))

// The time the ages are counted from: again each minute, and when the app comes back.
const useNow = () => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, 60_000)
    const back = AppState.addEventListener('change', state => {
      if (state === 'active') tick()
    })
    return () => {
      clearInterval(timer)
      back.remove()
    }
  }, [])
  return now
}

// What the person should know before the notes: that they were damaged, aren't syncing, or were refused.
const Above = () => {
  const router = useRouter()
  const { store } = usePhone()
  const { refused } = useNotes()
  const { status, state } = useHub()
  const [damage, setDamage] = useState(() => store.damage())
  const fail = (reason: string) => Alert.alert('Not saved', reason)
  const seen = () => {
    try {
      store.forgetDamage()
      setDamage(null)
    } catch {
      fail(CANT_SAVE)
    }
  }
  const retry = ({ key }: Refused) => {
    const kept = store.retry(key)
    if (!kept.ok) fail(kept.reason)
  }
  // It may have gone already, with an earlier tap.
  const drop = (key: Refused['key']) => {
    if (store.discard(key) === null && store.snapshot().refused.some(item => item.key === key)) fail(CANT_SAVE)
  }
  const discard = ({ key }: Refused) =>
    Alert.alert('Discard this note?', 'Only this phone has it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => drop(key) },
    ])
  useAnnounced(state.isWrong ? state.text : '')
  return (
    <View style={styles.above}>
      {damage && (
        <View style={styles.notice}>
          <StatusLine icon='problem' text='The notes on this phone were damaged' />
          <Txt type='meta' colour='textSoft'>
            {damage.isWhole
              ? `${countOf(damage.kept)} that hadn't reached the hub were kept.`
              : `${countOf(damage.kept)} that hadn't reached the hub were kept. Some may be lost.`}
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
      {refused.length > 0 && (
        <View style={styles.notice}>
          <Txt type='heading' accessibilityRole='header'>
            {`The hub wouldn't take ${countOf(refused.length)}`}
          </Txt>
          {refused.map(item => (
            <RefusedNote key={item.key} text={item.note.text} reason={item.reason} onRetry={() => retry(item)} onDiscard={() => discard(item)} />
          ))}
        </View>
      )}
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
  const { store } = usePhone()
  const { notes, refused } = useNotes()
  const { link, status } = useHub()
  const now = useNow()
  const list = useMemo(() => listOf(notes), [notes])
  const items = useMemo(() => itemsOf(list.groups), [list])
  const { keep, drop, isKept } = useDraft(store)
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
  const draw = useCallback(
    ({ item: { group, row, isFirst, isLast } }: { item: Item }) =>
      row ? (
        <Row row={row} isFirst={isFirst} isLast={isLast} age={ageOf(row.note.updated, now)} />
      ) : (
        <View style={isFirst ? styles.headFirst : styles.head}>
          <GroupHead project={group.key} name={group.name} />
        </View>
      ),
    [now],
  )
  return (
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
  head: { paddingTop: SPACE.xl, paddingBottom: SPACE.s },
  headFirst: { paddingTop: SPACE.l, paddingBottom: SPACE.s },
  empty: { alignItems: 'center', gap: SPACE.xs, paddingVertical: SPACE.xl * 2 },
  action: { width: SIZE.target, height: SIZE.target, alignItems: 'center', justifyContent: 'center' },
})

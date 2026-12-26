import { Stack, useRouter } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native'

import { listOf } from '../list'
import { CANT_SAVE } from '../notes/store'
import { SIZE, SPACE } from '../theme'
import { Button, HEADER_GROWTH } from '../ui/button'
import { Connect } from '../ui/connect'
import { Icon } from '../ui/icon'
import { NoteList, NothingOpen } from '../ui/note-list'
import { StatusLine } from '../ui/notes'
import { Refusals } from '../ui/refusals'
import { Txt } from '../ui/text'
import { countOf, useAnnounced } from '../ui/use-connect'
import { useDraft } from '../ui/use-draft'
import { useHub, useNotes, usePhone } from '../ui/use-phone'
import { useTheme } from '../ui/use-theme'
import { type Saved, WritingBar } from '../ui/writing-bar'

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

const NotesList = () => {
  const router = useRouter()
  const { store } = usePhone()
  const { notes, refused } = useNotes()
  const { link, status } = useHub()
  const list = useMemo(() => listOf(notes), [notes])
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
  return (
    <WritingBar
      places={list.places}
      last={list.last}
      draft={draft}
      onDraft={keep}
      warning={isKept ? '' : CANT_SAVE}
      isOffline={status.isOnline === false}
      saved={savedId === null ? null : savedTo(savedId)}
      onSave={save}
    >
      <NoteList groups={list.groups} header={<Above />} empty={<NothingOpen />} />
    </WritingBar>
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
                <View style={styles.actions}>
                  <Pressable accessibilityRole='button' accessibilityLabel='Hub' onPress={() => router.navigate('/hub')} style={styles.action}>
                    <Icon name='hub' most={HEADER_GROWTH} />
                  </Pressable>
                  <Pressable accessibilityRole='button' accessibilityLabel='Search' onPress={() => router.navigate('/search')} style={styles.action}>
                    <Icon name='search' most={HEADER_GROWTH} />
                  </Pressable>
                </View>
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
  connect: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.xl },
  above: { gap: SPACE.l },
  notice: { gap: SPACE.s, paddingBottom: SPACE.s },
  actions: { flexDirection: 'row' },
  action: { width: SIZE.target, height: SIZE.target, alignItems: 'center', justifyContent: 'center' },
})

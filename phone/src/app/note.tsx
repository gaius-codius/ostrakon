import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { type ComponentRef, useCallback, useMemo, useRef, useState } from 'react'
import { Platform, ScrollView, StyleSheet, View } from 'react-native'

import { listOf } from '../list'
import { archive, type Done, markSent, move } from '../notes/actions'
import { SPACE } from '../theme'
import { type Action, ActionBar } from '../ui/action-bar'
import { HeaderButton } from '../ui/button'
import { GroupHead, NoteFrom } from '../ui/notes'
import { PlacePicker } from '../ui/place-picker'
import { Refusals } from '../ui/refusals'
import { Txt } from '../ui/text'
import { Toast, useToast } from '../ui/toast'
import { useKeyboardCover } from '../ui/use-keyboard'
import { useNotes, usePhone } from '../ui/use-phone'
import { useNow } from '../ui/use-now'
import { whenOf } from '../when'

// Android shows what was copied by itself since 13.
const SAYS_COPIED = Platform.OS === 'android' && Platform.Version >= 33

// One note, whole. It follows the note: a change from elsewhere shows as it arrives.
export default function NoteScreen() {
  const router = useRouter()
  const { id = '' } = useLocalSearchParams<{ id: string }>()
  const { notes, refused } = useNotes()
  const now = useNow()
  const { places, projects } = useMemo(() => listOf(notes), [notes])
  const { store } = usePhone()
  const { say, done } = useToast()
  const page = useRef<ComponentRef<typeof View>>(null)
  const { cover, measure } = useKeyboardCover(page)
  const [isMoving, setIsMoving] = useState(false)
  // Another tap while the page goes away, or the editor comes, would act on the wrong page.
  const isLeaving = useRef(false)
  useFocusEffect(
    useCallback(() => {
      isLeaving.current = false
    }, []),
  )
  const shown = notes.get(id)
  if (!shown || shown.note.deleted)
    return (
      <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
        <Stack.Screen options={{ title: '', headerRight: undefined }} />
        <Refusals id={id} />
        {/* A new one the hub refused is only among those. */}
        {!refused.some(item => item.note.id === id) && (
          <Txt colour='dim' accessibilityLiveRegion='polite'>
            This note is gone.
          </Txt>
        )}
      </ScrollView>
    )
  const { note, isQueued } = shown
  const project = note.project?.key ?? null
  const nameOf = (key: string | null) => places.find(place => place.key === key)?.name ?? 'unfiled'
  // Out of the open notes, so back to them.
  const putAway = (result: Done) => {
    isLeaving.current = done(result, note.text)
    if (isLeaving.current) router.back()
  }
  const moveTo = (key: string | null) => {
    setIsMoving(false)
    if (key !== project) done(move(store, id, key === null ? null : (projects.get(key) ?? null), nameOf(key)))
  }
  const copy = () =>
    Clipboard.setStringAsync(note.text).then(
      isCopied => {
        if (!isCopied) say("Couldn't copy")
        else if (!SAYS_COPIED) say('Copied')
      },
      () => say("Couldn't copy"),
    )
  const once = (act: () => void) => () => {
    if (!isLeaving.current) act()
  }
  const edit = once(() => {
    isLeaving.current = true
    // On Android the header is in reach over Move to.
    setIsMoving(false)
    router.navigate({ pathname: '/edit', params: { id } })
  })
  const isOpen = note.status === 'open'
  const actions: Action[] = [
    ...(isOpen ? [{ icon: 'archive', label: 'Archive', onPress: once(() => putAway(archive(store, id))) } as const] : []),
    { icon: 'move', label: 'Move', hint: 'To another project', onPress: once(() => setIsMoving(true)) },
    ...(isOpen
      ? [{ icon: 'sent', label: 'Mark sent', hint: 'used elsewhere; leaves open notes', onPress: once(() => putAway(markSent(store, id))) } as const]
      : []),
    { icon: 'copy', label: 'Copy', onPress: copy },
  ]
  return (
    <View ref={page} onLayout={measure} style={styles.screen}>
      <Stack.Screen
        options={{
          title: '',
          headerRight: () => <HeaderButton label='Edit' onPress={edit} />,
        }}
      />
      <View style={styles.screen}>
        <ScrollView contentInsetAdjustmentBehavior='automatic' style={styles.screen} contentContainerStyle={styles.page}>
          <Refusals id={id} />
          <GroupHead project={project} name={nameOf(project)} />
          <Txt type='reading' selectable>
            {note.text}
          </Txt>
          <NoteFrom by={note.by} when={whenOf(note.updated, now)} status={note.status} isQueued={isQueued} />
        </ScrollView>
        <Toast />
      </View>
      <ActionBar actions={actions} />
      <PlacePicker
        title='Move to'
        cover={Platform.OS === 'android' ? cover : 0}
        isOpen={isMoving}
        places={places}
        chosen={project}
        onPick={moveTo}
        onClose={() => setIsMoving(false)}
        onGone={() => {}}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.l, paddingBottom: SPACE.xl * 2, gap: SPACE.l },
})

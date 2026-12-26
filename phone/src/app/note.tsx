import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useMemo } from 'react'
import { ScrollView, StyleSheet } from 'react-native'

import { listOf } from '../list'
import { SPACE } from '../theme'
import { HeaderButton } from '../ui/button'
import { GroupHead, NoteFrom } from '../ui/notes'
import { Refusals } from '../ui/refusals'
import { Txt } from '../ui/text'
import { useNotes } from '../ui/use-phone'
import { useNow } from '../ui/use-now'
import { whenOf } from '../when'

// One note, whole. It follows the note: a change from elsewhere shows as it arrives.
export default function NoteScreen() {
  const router = useRouter()
  const { id = '' } = useLocalSearchParams<{ id: string }>()
  const { notes, refused } = useNotes()
  const now = useNow()
  const places = useMemo(() => listOf(notes).places, [notes])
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
  return (
    <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
      <Stack.Screen
        options={{
          title: '',
          headerRight: () => <HeaderButton label='Edit' onPress={() => router.navigate({ pathname: '/edit', params: { id } })} />,
        }}
      />
      <Refusals id={id} />
      <GroupHead project={project} name={places.find(place => place.key === project)?.name ?? 'unfiled'} />
      <Txt type='reading' selectable>
        {note.text}
      </Txt>
      <NoteFrom by={note.by} when={whenOf(note.updated, now)} status={note.status} isQueued={isQueued} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.l, paddingBottom: SPACE.xl * 2, gap: SPACE.l },
})

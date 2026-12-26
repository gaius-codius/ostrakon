import { useRouter } from 'expo-router'
import { Alert, StyleSheet, View } from 'react-native'

import { CANT_SAVE, type Refused } from '../notes/store'
import { SPACE } from '../theme'
import { RefusedNote } from './notes'
import { Txt } from './text'
import { countOf, useAnnounced } from './use-connect'
import { useNotes, usePhone } from './use-phone'

const fail = (reason: string) => Alert.alert('Not saved', reason)

// What the hub wouldn't take, with the ways on. `id`: only what was refused of that note.
export const Refusals = ({ id }: { id?: string }) => {
  const router = useRouter()
  const { store } = usePhone()
  const { refused } = useNotes()
  const items = id === undefined ? refused : refused.filter(item => item.note.id === id)
  const title = `The hub wouldn't take ${id === undefined ? countOf(items.length) : 'your change'}`
  useAnnounced(id !== undefined && items.length > 0 ? title : '')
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
  if (items.length === 0) return null
  return (
    <View style={styles.items}>
      <Txt type='heading' accessibilityRole='header'>
        {title}
      </Txt>
      {items.map(item => (
        <RefusedNote
          key={item.key}
          text={item.note.text}
          reason={item.reason}
          onEdit={() => router.navigate({ pathname: '/edit', params: { refused: item.key } })}
          onRetry={() => retry(item)}
          onDiscard={() => discard(item)}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({ items: { gap: SPACE.s, paddingBottom: SPACE.s } })

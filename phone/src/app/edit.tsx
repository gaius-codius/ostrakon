import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Alert, BackHandler, StyleSheet, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { isChanged, saveEdit, startEdit } from '../notes/editing'
import { CANT_SAVE, type Edit } from '../notes/store'
import { SPACE, TYPE } from '../theme'
import { HeaderButton } from '../ui/button'
import { Txt } from '../ui/text'
import { useDraft } from '../ui/use-draft'
import { useKeyboardCover } from '../ui/use-keyboard'
import { usePhone } from '../ui/use-phone'
import { useTheme } from '../ui/use-theme'

const Editor = ({ edit }: { edit: Edit }) => {
  const router = useRouter()
  const { colour } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const { store } = usePhone()
  const page = useRef<ComponentRef<typeof View>>(null)
  const { cover, measure } = useKeyboardCover(page)
  const { keep, drop, isKept } = useDraft(store.setEdit)
  const [text, setText] = useState(edit.text)
  const [failed, setFailed] = useState('')
  const problem = failed !== '' ? failed : isKept ? '' : CANT_SAVE
  useEffect(() => {
    if (problem !== '') AccessibilityInfo.announceForAccessibility(problem)
  }, [problem])

  // A second tap while the page goes away would leave the one under it too.
  const isDone = useRef(false)
  const type = (value: string) => {
    setText(value)
    setFailed('')
    keep({ ...edit, text: value })
  }
  const leave = useCallback(() => {
    if (isDone.current) return
    isDone.current = true
    drop()
    store.setEdit(null)
    router.back()
  }, [drop, store, router])
  const cancel = useCallback(() => {
    if (!isChanged(edit, text)) return leave()
    Alert.alert('Discard your changes?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: leave },
    ])
  }, [edit, text, leave])
  const save = () => {
    if (isDone.current) return
    const saved = saveEdit(store, edit, text)
    if (!saved.ok) return setFailed(saved.reason)
    isDone.current = true
    drop()
    if (!saved.isOwn) return router.back()
    router.dismissTo('/')
    Alert.alert('Edit kept as a new note', 'The note was changed or deleted in the meantime.')
  }
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel()
      return true
    })
    return () => back.remove()
  }, [cancel])

  return (
    <View ref={page} onLayout={measure} style={[styles.page, { paddingBottom: cover > 0 ? cover : bottom }]}>
      <Stack.Screen
        options={{
          title: '',
          // Both ways out are in the header: a swipe back would drop what was typed without asking.
          gestureEnabled: false,
          headerBackVisible: false,
          headerLeft: () => <HeaderButton label='Cancel' onPress={cancel} />,
          headerRight: () => <HeaderButton label='Save' isStrong isDisabled={text.trim() === ''} onPress={save} />,
        }}
      />
      {problem !== '' && (
        <View style={styles.problem}>
          <Txt type='meta' colour='errorText'>
            {problem}
          </Txt>
        </View>
      )}
      <TextInput
        accessibilityLabel='Note'
        autoFocus
        multiline
        textAlignVertical='top'
        selectionColor={colour.accent}
        value={text}
        onChangeText={type}
        style={[styles.field, { color: colour.text }]}
      />
    </View>
  )
}

// Changes a note's text, or that of one the hub refused. Opened with neither, it goes on with the
// edit that was open when the app was killed.
export default function EditScreen() {
  const { id, refused } = useLocalSearchParams<{ id?: string; refused?: string }>()
  const { store } = usePhone()
  const [edit] = useState(() => startEdit(store, { id, refused: refused === undefined ? undefined : Number(refused) }))
  if (edit) return <Editor edit={edit} />
  return (
    <View style={styles.gone}>
      <Stack.Screen options={{ title: '' }} />
      <Txt colour='dim'>This note is gone.</Txt>
    </View>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  problem: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.s },
  field: {
    flex: 1,
    paddingHorizontal: SPACE.gutter,
    paddingTop: SPACE.l,
    paddingBottom: SPACE.l,
    fontSize: TYPE.reading.fontSize,
    lineHeight: TYPE.reading.lineHeight,
  },
  gone: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.l },
})

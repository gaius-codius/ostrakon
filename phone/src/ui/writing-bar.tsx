import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { chipPlaces, type Place } from '../places'
import { RADIUS, SIZE, SPACE, TYPE } from '../theme'
import { Button } from './button'
import { Icon } from './icon'
import { Dot } from './notes'
import { PlacePicker } from './place-picker'
import { Txt } from './text'
import { useKeyboardCover } from './use-keyboard'
import { useTheme } from './use-theme'

// The field's height while writing, in lines; past the most, it scrolls.
const LINES = { least: 2, most: 6 }

type ChipProps = { project: string | null; name: string; isOn: boolean; onPress: () => void }

const Chip = ({ project, name, isOn, onPress }: ChipProps) => {
  const { colour } = useTheme()
  const { width } = useWindowDimensions()
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ selected: isOn }}
      accessibilityLabel={`File under ${name}`}
      onPress={onPress}
      style={[styles.chip, { maxWidth: width / 2, borderColor: isOn ? colour.dim : colour.line, backgroundColor: isOn ? colour.raised : colour.surface }]}
    >
      <Dot project={project} />
      <View style={styles.name}>
        <Txt type='heading' numberOfLines={1}>
          {name}
        </Txt>
      </View>
    </Pressable>
  )
}

type Props = {
  places: readonly Place[]
  // The project last filed under, offered first.
  last: string | null
  // True once the note is kept on the phone. False leaves it in the field.
  onSave: (text: string, project: string | null) => boolean
}

// Writing a note, from the bottom of the list: a field and where the note goes, always in sight. A
// tap on the field opens it above the keyboard with the projects and Save. It stays open after a
// save, for the next note, and closes with the keyboard; what was typed is kept. Put it last in a
// screen that fills the window, after the list: its scrim covers what comes before it.
export const WritingBar = ({ places, last, onSave }: Props) => {
  const { colour } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const { height, fontScale } = useWindowDimensions()
  const bar = useRef<ComponentRef<typeof View>>(null)
  const { cover, measure } = useKeyboardCover(bar)
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  const [text, setText] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [isWriting, setIsWriting] = useState(false)
  const [isPicking, setIsPicking] = useState(false)
  const [isSaved, setIsSaved] = useState(false)
  // Whether the field takes the keyboard back once the picker has gone.
  const willWrite = useRef(false)

  // Android's back button hides the keyboard and leaves the field focused.
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      if (field.current?.isFocused()) field.current.blur()
    })
    return () => hidden.remove()
  }, [])

  const isEmpty = text.trim() === ''
  const chips = chipPlaces(places, chosen, last)
  const rest = places.length - chips.length
  const name = places.find(place => place.key === chosen)?.name ?? 'unfiled'

  const onBlur = () => {
    setIsWriting(false)
    setIsSaved(false)
    // The next note starts unfiled, unless this one is still being written.
    if (isEmpty && !willWrite.current) setChosen(null)
  }
  const write = useCallback(() => {
    if (willWrite.current) field.current?.focus()
    willWrite.current = false
  }, [])
  const openPicker = () => {
    willWrite.current = isWriting
    // A field that keeps its focus under iPhone's sheet gets no keyboard when it's focused again.
    if (Platform.OS === 'ios') field.current?.blur()
    setIsPicking(true)
  }
  const closePicker = useCallback(() => {
    // Straight from the picker's search to the note, so the keyboard stays up.
    if (Platform.OS === 'android') write()
    setIsPicking(false)
  }, [write])
  const pick = (key: string | null) => {
    setChosen(key)
    willWrite.current = true
    closePicker()
  }
  const save = () => {
    if (isEmpty || !onSave(text.trim(), chosen)) return
    setText('')
    setIsSaved(true)
    AccessibilityInfo.announceForAccessibility('saved')
  }

  const line = TYPE.body.lineHeight * fontScale
  // Never so tall that the projects and Save are pushed off a short or large-text screen.
  const most = line * Math.max(1, Math.min(LINES.most, Math.floor((height - cover) / 4 / line)))
  const fieldHeight = isWriting
    ? { minHeight: Math.min(LINES.least * line, most) + SPACE.m * 2, maxHeight: most + SPACE.m * 2 }
    : { height: Math.max(SIZE.target, line + SPACE.m * 2) }

  return (
    <>
      {isWriting && (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Close, keeping the draft'
          onPress={() => field.current?.blur()}
          style={[StyleSheet.absoluteFill, styles.scrim, { backgroundColor: colour.bg }]}
        />
      )}
      <View
        ref={bar}
        onLayout={measure}
        style={[
          styles.bar,
          {
            backgroundColor: colour.bg,
            borderTopColor: isWriting ? colour.bg : colour.line,
            paddingBottom: cover > 0 ? cover + SPACE.s : Math.max(bottom, SPACE.m),
          },
        ]}
      >
        <View style={[styles.card, { backgroundColor: colour.surface, borderColor: isWriting ? colour.accent : colour.line }]}>
          <View style={styles.top}>
            <TextInput
              ref={field}
              accessibilityLabel='Note'
              placeholder='A note…'
              placeholderTextColor={colour.dim}
              selectionColor={colour.accent}
              multiline
              scrollEnabled={isWriting}
              textAlignVertical='top'
              value={text}
              onChangeText={value => {
                setText(value)
                setIsSaved(false)
              }}
              onFocus={() => setIsWriting(true)}
              onBlur={onBlur}
              style={[styles.field, fieldHeight, { color: colour.text }]}
            />
            {!isWriting && (
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={`Project: ${name}`}
                onPress={openPicker}
                style={[styles.pill, { backgroundColor: colour.raised }]}
              >
                <Dot project={chosen} />
                <View style={styles.name}>
                  <Txt type='heading' numberOfLines={1}>
                    {name}
                  </Txt>
                </View>
                <Icon name='down' colour='dim' isSmall />
              </Pressable>
            )}
          </View>
          {isWriting && (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps='always' contentContainerStyle={styles.chips}>
                {chips.map(place => (
                  <Chip
                    key={place.key}
                    project={place.key}
                    name={place.name}
                    isOn={place.key === chosen}
                    onPress={() => setChosen(place.key === chosen ? null : place.key)}
                  />
                ))}
                {rest > 0 && (
                  <Pressable
                    accessibilityRole='button'
                    accessibilityLabel={`More projects, ${rest} others`}
                    onPress={openPicker}
                    style={[styles.chip, { borderColor: colour.line }]}
                  >
                    <Icon name='search' colour='dim' isSmall />
                    <Txt type='heading'>{`${rest} more`}</Txt>
                  </Pressable>
                )}
              </ScrollView>
              <View style={styles.foot}>
                <View style={styles.hint}>
                  <Txt type='meta' colour={isSaved ? 'successText' : 'dim'}>
                    {isSaved ? '✓ saved' : chosen === null ? 'unfiled · tap a project to file' : `${name} · tap again for unfiled`}
                  </Txt>
                </View>
                <Button kind='primary' label='Save' isDisabled={isEmpty} onPress={save} />
              </View>
            </>
          )}
        </View>
      </View>
      <PlacePicker
        cover={Platform.OS === 'android' ? cover : 0}
        isOpen={isPicking}
        places={places}
        chosen={chosen}
        onPick={pick}
        onClose={closePicker}
        onGone={write}
      />
    </>
  )
}

const styles = StyleSheet.create({
  scrim: { opacity: 0.65 },
  bar: { paddingHorizontal: SPACE.s, paddingTop: SPACE.s, borderTopWidth: StyleSheet.hairlineWidth },
  card: { borderRadius: RADIUS.card, borderWidth: 1 },
  top: { flexDirection: 'row', alignItems: 'center', paddingRight: SPACE.xs },
  field: {
    flex: 1,
    paddingTop: SPACE.m,
    paddingBottom: SPACE.m,
    paddingHorizontal: SPACE.l,
    fontSize: TYPE.body.fontSize,
    lineHeight: TYPE.body.lineHeight,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.s,
    maxWidth: '50%',
    minHeight: SIZE.target,
    paddingHorizontal: SPACE.m,
    borderRadius: RADIUS.pill,
  },
  name: { flexShrink: 1 },
  chips: { gap: SPACE.s, paddingHorizontal: SPACE.m },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.s,
    minHeight: SIZE.target,
    paddingHorizontal: SPACE.m,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  foot: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, padding: SPACE.m },
  hint: { flex: 1, paddingLeft: SPACE.xs },
})

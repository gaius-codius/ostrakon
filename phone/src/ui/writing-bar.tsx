import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { Draft } from '../notes/store'
import { chipPlaces, type Place } from '../places'
import { RADIUS, SIZE, SPACE, TYPE } from '../theme'
import { Button } from './button'
import { Icon } from './icon'
import { Dot } from './notes'
import { PlacePicker } from './place-picker'
import { Txt } from './text'
import { Toast } from './toast'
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
  // What was typed before the app was last closed.
  draft?: Draft | null
  onDraft?: (draft: Draft) => void
  isOffline?: boolean
  // Why what's typed isn't being kept, or ''.
  warning?: string
  // Where the note just saved has got to: only here (no hub yet), waiting, at the hub, or refused.
  saved: Saved | null
  // Out of the way while the list is searched, with its draft kept. The list still ends above the keyboard.
  isAside?: boolean
  // Null once the note is kept on the phone. Otherwise why not, and it stays in the field.
  onSave: (text: string, project: string | null) => string | null
  children: ReactNode
}

export type Saved = 'here' | 'waiting' | 'synced' | 'refused'
// The web app's words (docs/DESIGN.md §6).
const SAVED = {
  here: '✓ saved',
  waiting: '✓ saved · waiting to sync',
  synced: '✓ saved · synced',
  refused: "✓ saved · the hub wouldn't take it",
} satisfies Record<Saved, string>

// Writing a note, from the bottom of the list: a field and where the note goes, always in sight. A
// tap on the field opens it above the keyboard with the projects and Save. It stays open after a
// save, for the next note, and closes with the keyboard; what was typed is kept. The list goes
// inside it, to be dimmed meanwhile, and toasts show over both.
export const WritingBar = ({ places, last, draft = null, onDraft, isOffline = false, warning = '', saved, isAside = false, onSave, children }: Props) => {
  const { colour } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const { height, fontScale } = useWindowDimensions()
  const bar = useRef<ComponentRef<typeof View>>(null)
  const { cover, measure } = useKeyboardCover(bar)
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  const [text, setText] = useState(draft?.text ?? '')
  const [picked, setChosen] = useState<string | null>(draft?.project ?? null)
  // A draft can outlive its project's last note.
  const chosen = places.some(place => place.key === picked) ? picked : null
  const [isWriting, setIsWriting] = useState(false)
  const [isPicking, setIsPicking] = useState(false)
  const [isSaved, setIsSaved] = useState(false)
  const [failed, setProblem] = useState('')
  const problem = failed === '' ? warning : failed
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

  // How the note just saved gets on, for a screen reader.
  useEffect(() => {
    if (isSaved && saved !== null && saved !== 'waiting') AccessibilityInfo.announceForAccessibility(SAVED[saved])
  }, [isSaved, saved])
  useEffect(() => {
    if (warning !== '') AccessibilityInfo.announceForAccessibility(warning)
  }, [warning])

  const type = (value: string) => {
    setText(value)
    setIsSaved(false)
    setProblem('')
    onDraft?.({ text: value, project: chosen })
  }
  const choose = (key: string | null) => {
    setChosen(key)
    onDraft?.({ text, project: key })
  }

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
    choose(key)
    willWrite.current = true
    closePicker()
  }
  const save = () => {
    if (isEmpty) return
    const reason = onSave(text.trim(), chosen)
    if (reason !== null) {
      setProblem(reason)
      AccessibilityInfo.announceForAccessibility(reason)
      return
    }
    setText('')
    setProblem('')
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
    <View style={styles.screen}>
      <View style={styles.screen}>
        {children}
        {isWriting && !isAside && (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Close, keeping the draft'
            onPress={() => field.current?.blur()}
            style={[StyleSheet.absoluteFill, styles.scrim, { backgroundColor: colour.bg }]}
          />
        )}
        <Toast />
      </View>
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
          isAside && [styles.aside, { paddingBottom: Math.max(bottom, cover) }],
        ]}
      >
        {!isAside && !isWriting && warning !== '' && (
          <View style={styles.warning}>
            <Txt type='meta' colour='errorText'>
              {warning}
            </Txt>
          </View>
        )}
        <View style={[styles.card, { backgroundColor: colour.surface, borderColor: isWriting ? colour.accent : colour.line }, isAside && styles.gone]}>
          <View style={styles.top}>
            <TextInput
              ref={field}
              accessibilityLabel='Note'
              placeholder={isSaved ? 'Another…' : isOffline && isWriting ? 'A note… will sync when back online' : 'A note…'}
              placeholderTextColor={colour.dim}
              selectionColor={colour.accent}
              multiline
              scrollEnabled={isWriting}
              textAlignVertical='top'
              value={text}
              onChangeText={type}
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
                    onPress={() => choose(place.key === chosen ? null : place.key)}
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
                  <Txt type='meta' colour={problem !== '' || (isSaved && saved === 'refused') ? 'errorText' : isSaved ? 'successText' : 'dim'}>
                    {problem !== ''
                      ? problem
                      : isSaved
                        ? SAVED[saved ?? 'here']
                        : chosen === null
                          ? 'unfiled · tap a project to file'
                          : `${name} · tap again for unfiled`}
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
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scrim: { opacity: 0.65 },
  bar: { paddingHorizontal: SPACE.s, paddingTop: SPACE.s, borderTopWidth: StyleSheet.hairlineWidth },
  aside: { paddingTop: 0, borderTopWidth: 0 },
  gone: { display: 'none' },
  warning: { paddingHorizontal: SPACE.s, paddingBottom: SPACE.s },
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

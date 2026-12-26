import { type ComponentRef, type RefObject, useEffect, useRef, useState } from 'react'
import { BackHandler, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { matchPlaces, type Place } from '../places'
import { RADIUS, SIZE, SPACE, TYPE } from '../theme'
import { Button } from './button'
import { Icon } from './icon'
import { Dot } from './notes'
import { Txt } from './text'
import { useTheme } from './use-theme'

type RowProps = { place: Place | null; isChosen: boolean; onPress: () => void }

const PlaceRow = ({ place, isChosen, onPress }: RowProps) => {
  const { colour } = useTheme()
  const name = place?.name ?? 'unfiled'
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ selected: isChosen }}
      accessibilityLabel={place ? `${name}, ${place.open} open` : name}
      onPress={onPress}
      style={({ pressed }) => [styles.row, (pressed || isChosen) && { backgroundColor: colour.raised }]}
    >
      <Dot project={place?.key ?? null} />
      <View style={styles.name}>
        <Txt>{name}</Txt>
      </View>
      {place && (
        <Txt type='meta' colour='dim'>
          {String(place.open)}
        </Txt>
      )}
    </Pressable>
  )
}

type PlacesProps = {
  title?: string
  places: readonly Place[]
  chosen: string | null
  // How much of the screen the keyboard covers (Android only: iPhone's sheet makes its own room).
  cover: number
  onPick: (key: string | null) => void
  onClose: () => void
}

// Every project, with a search, and unfiled. The search has the keyboard as it opens.
const Places = ({
  title = 'File under',
  search,
  places,
  chosen,
  cover,
  onPick,
  onClose,
}: PlacesProps & { search: RefObject<ComponentRef<typeof TextInput> | null> }) => {
  const { colour } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const [query, setQuery] = useState('')
  const found = matchPlaces(places, query)
  const pickFirst = () => {
    if (query.trim() !== '' && found[0]) onPick(found[0].key)
  }
  return (
    <View style={[styles.sheet, { backgroundColor: colour.bg, paddingTop: Platform.OS === 'android' ? SPACE.s : SPACE.l }]}>
      <View style={styles.bar}>
        <View style={styles.name}>
          <Txt type='title' accessibilityRole='header'>
            {title}
          </Txt>
        </View>
        <Button label='Done' onPress={onClose} />
      </View>
      <View style={[styles.search, { backgroundColor: colour.raised }]}>
        <Icon name='search' colour='dim' isSmall />
        <TextInput
          ref={search}
          accessibilityLabel='Search projects'
          placeholder='Search projects'
          placeholderTextColor={colour.dim}
          selectionColor={colour.accent}
          autoCapitalize='none'
          autoCorrect={false}
          returnKeyType='go'
          submitBehavior='submit'
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={pickFirst}
          style={[styles.input, { color: colour.text }]}
        />
      </View>
      <ScrollView
        keyboardShouldPersistTaps='always'
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: Math.max(bottom, cover) + SPACE.xl }}
      >
        {found.map(place => (
          <PlaceRow key={place.key} place={place} isChosen={place.key === chosen} onPress={() => onPick(place.key)} />
        ))}
        {found.length === 0 && (
          <View style={styles.none}>
            <Txt colour='dim'>No project matches</Txt>
          </View>
        )}
        <PlaceRow place={null} isChosen={chosen === null} onPress={() => onPick(null)} />
      </ScrollView>
    </View>
  )
}

// `onGone` comes once iPhone's sheet has left the screen: nothing under it can have the keyboard sooner.
type Props = PlacesProps & { isOpen: boolean; onGone: () => void }

// A sheet on iPhone. On Android it covers the list in the same window: a Modal there is a window of
// its own, and the keyboard often doesn't follow a field into or out of one.
export const PlacePicker = ({ isOpen, onGone, ...rest }: Props) => {
  const search = useRef<ComponentRef<typeof TextInput>>(null)
  const { onClose } = rest
  useEffect(() => {
    if (!isOpen || Platform.OS !== 'android') return
    search.current?.focus()
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose()
      return true
    })
    return () => back.remove()
  }, [isOpen, onClose])
  if (Platform.OS === 'android')
    return (
      isOpen && (
        <View style={StyleSheet.absoluteFill}>
          <Places search={search} {...rest} />
        </View>
      )
    )
  return (
    <Modal
      visible={isOpen}
      animationType='slide'
      presentationStyle='pageSheet'
      onRequestClose={onClose}
      onShow={() => search.current?.focus()}
      onDismiss={onGone}
    >
      <Places search={search} {...rest} />
    </Modal>
  )
}

const styles = StyleSheet.create({
  sheet: { flex: 1, gap: SPACE.m },
  bar: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.gutter },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.s,
    marginHorizontal: SPACE.gutter,
    paddingHorizontal: SPACE.m,
    borderRadius: RADIUS.control,
  },
  input: { flex: 1, minHeight: SIZE.target, fontSize: TYPE.body.fontSize },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.m, minHeight: SIZE.target, paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.m },
  name: { flex: 1 },
  none: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.m },
})

import { Stack } from 'expo-router'
import { Platform, Pressable, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { RADIUS, SIZE, SPACE } from '../theme'
import { ICON, Icon } from './icon'
import { Txt } from './text'
import { useTheme } from './use-theme'

type Props = { onPress: () => void }

// The list's one accent button. On iPhone it's in the bottom bar, beside the search field on
// iOS 26 and later. On Android it floats at the bottom right, as Android's own apps have it: put it
// after the list, so it's drawn on top.
export const NewNote = ({ onPress }: Props) => {
  const { colour } = useTheme()
  const { bottom } = useSafeAreaInsets()
  if (Platform.OS === 'ios')
    return (
      <Stack.Toolbar>
        <Stack.Toolbar.SearchBarSlot />
        <Stack.Toolbar.Button icon={ICON.newNote.ios} variant='prominent' tintColor={colour.accent} accessibilityLabel='New note' onPress={onPress} />
      </Stack.Toolbar>
    )
  return (
    <Pressable
      accessibilityRole='button'
      onPress={onPress}
      style={({ pressed }) => [styles.floating, { bottom: bottom + SPACE.l, backgroundColor: colour.accent, opacity: pressed ? 0.85 : 1 }]}
    >
      <Icon name='newNote' colour='onAccent' />
      <Txt type='label' colour='onAccent'>
        New note
      </Txt>
    </Pressable>
  )
}

// Room to leave under a list, so its last row scrolls clear of the floating button.
export const NEW_NOTE_ROOM = Platform.OS === 'android' ? SIZE.floating + SPACE.xl * 2 : SPACE.l

const styles = StyleSheet.create({
  floating: {
    position: 'absolute',
    right: SPACE.gutter,
    minHeight: SIZE.floating,
    paddingHorizontal: SPACE.l,
    borderRadius: RADIUS.cardAndroid,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.m,
    elevation: 3,
  },
})

import type { ComponentRef, RefObject } from 'react'
import { Pressable, StyleSheet, TextInput, type TextInputProps, View } from 'react-native'

import { RADIUS, SIZE, SPACE, TYPE } from '../theme'
import { Icon } from './icon'
import { useTheme } from './use-theme'

type Props = Pick<TextInputProps, 'onSubmitEditing' | 'returnKeyType' | 'submitBehavior' | 'autoFocus'> & {
  label: string
  value: string
  onChangeText: (text: string) => void
  field?: RefObject<ComponentRef<typeof TextInput> | null>
}

// A field that narrows a list as it's typed in. iPhone's own can't be used in the header: it doesn't
// tell the app when it's closed.
export const SearchField = ({ label, value, onChangeText, field, ...props }: Props) => {
  const { colour } = useTheme()
  return (
    <View style={[styles.box, { backgroundColor: colour.raised }]}>
      <Icon name='search' colour='dim' isSmall />
      <TextInput
        ref={field}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colour.dim}
        selectionColor={colour.accent}
        autoCapitalize='none'
        autoCorrect={false}
        value={value}
        onChangeText={onChangeText}
        {...props}
        style={[styles.input, { color: colour.text }]}
      />
      {value !== '' && (
        <Pressable accessibilityRole='button' accessibilityLabel='Clear' onPress={() => onChangeText('')} style={styles.clear}>
          <Icon name='clear' colour='dim' isSmall />
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.m, borderRadius: RADIUS.control },
  clear: { minWidth: SIZE.target, minHeight: SIZE.target, marginRight: -SPACE.m, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minHeight: SIZE.target, fontSize: TYPE.body.fontSize },
})

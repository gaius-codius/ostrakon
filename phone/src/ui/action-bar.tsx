import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { RADIUS, SIZE, SPACE } from '../theme'
import { Icon, type IconName } from './icon'
import { Txt } from './text'
import { useTheme } from './use-theme'

export type Action = { icon: IconName; label: string; hint?: string; onPress: () => void }

// Past this text size four words don't fit side by side, so they take two rows.
const ONE_ROW = 1.3

// What can be done with the note on the page, at its bottom.
export const ActionBar = ({ actions }: { actions: readonly Action[] }) => {
  const { colour } = useTheme()
  const { fontScale } = useWindowDimensions()
  const { bottom } = useSafeAreaInsets()
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(bottom, SPACE.m) }]}>
      <View style={[styles.actions, { backgroundColor: colour.raised }]}>
        {actions.map(({ icon, label, hint, onPress }) => (
          <Pressable
            key={label}
            accessibilityRole='button'
            accessibilityLabel={label}
            accessibilityHint={hint}
            onPress={onPress}
            style={({ pressed }) => [styles.action, { flexBasis: fontScale > ONE_ROW ? '50%' : 0, opacity: pressed ? 0.7 : 1 }]}
          >
            <Icon name={icon} />
            <Txt type='meta'>{label}</Txt>
          </Pressable>
        ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.s },
  actions: { flexDirection: 'row', flexWrap: 'wrap', borderRadius: RADIUS.card, paddingHorizontal: SPACE.s },
  action: { flexGrow: 1, minHeight: SIZE.target, alignItems: 'center', justifyContent: 'center', gap: SPACE.xs, paddingVertical: SPACE.s },
})

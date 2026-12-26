import { Pressable, StyleSheet, View } from 'react-native'

import { RADIUS, SIZE, SPACE } from '../theme'
import { Icon, type IconName } from './icon'
import { Txt } from './text'
import { useTheme } from './use-theme'

// The header doesn't grow with the text, so past this its words would be cut.
export const HEADER_GROWTH = 1.5

type Props = { label: string; onPress: () => void; kind?: 'primary' | 'quiet'; icon?: IconName; isDisabled?: boolean }

// `primary` is the one thing the screen is for, at most one at a time; everything else is `quiet`.
export const Button = ({ label, onPress, kind = 'quiet', icon, isDisabled = false }: Props) => {
  const { colour } = useTheme()
  const isPrimary = kind === 'primary' && !isDisabled
  const ink = isDisabled ? 'dim' : isPrimary ? 'onAccent' : 'text'
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === 'primary' ? styles.primary : styles.quiet,
        { backgroundColor: isPrimary ? colour.accent : colour.raised, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      {icon && <Icon name={icon} colour={ink} isSmall />}
      <View style={styles.label}>
        <Txt type={kind === 'primary' ? 'label' : 'heading'} colour={ink}>
          {label}
        </Txt>
      </View>
    </Pressable>
  )
}

type HeaderProps = { label: string; onPress: () => void; isStrong?: boolean; isDisabled?: boolean }

// A word in the header. `isStrong` is the one that finishes what the screen is for.
export const HeaderButton = ({ label, onPress, isStrong = false, isDisabled = false }: HeaderProps) => (
  <Pressable
    accessibilityRole='button'
    accessibilityState={{ disabled: isDisabled }}
    disabled={isDisabled}
    hitSlop={SPACE.xs}
    onPress={onPress}
    style={({ pressed }) => [styles.header, { opacity: pressed ? 0.7 : 1 }]}
  >
    <Txt type={isStrong ? 'label' : 'body'} colour={isDisabled ? 'dim' : 'text'} numberOfLines={1} maxFontSizeMultiplier={HEADER_GROWTH}>
      {label}
    </Txt>
  </Pressable>
)

const styles = StyleSheet.create({
  // Heights are least heights, so large text grows the button instead of being cut.
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: SPACE.s, paddingHorizontal: SPACE.l, paddingVertical: SPACE.s },
  primary: { minHeight: SIZE.button, borderRadius: RADIUS.pill },
  quiet: { minHeight: SIZE.target, borderRadius: RADIUS.control },
  label: { flexShrink: 1 },
  header: { minWidth: SIZE.target, minHeight: SIZE.target, alignItems: 'center', justifyContent: 'center', paddingHorizontal: SPACE.s },
})

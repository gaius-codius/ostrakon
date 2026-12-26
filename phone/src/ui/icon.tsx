import { SymbolView, type SymbolViewProps } from 'expo-symbols'
import { Platform, useWindowDimensions } from 'react-native'

import { type ColourName, SIZE } from '../theme'
import { useTheme } from './use-theme'

// Apple's symbol on iPhone, Google's on Android. Each icon the app uses is named once, here.
export const ICON = {
  archive: { ios: 'archivebox', android: 'archive' },
  clear: { ios: 'xmark.circle.fill', android: 'cancel' },
  copy: { ios: 'doc.on.doc', android: 'content_copy' },
  down: { ios: 'chevron.down', android: 'keyboard_arrow_down' },
  edit: { ios: 'pencil', android: 'edit' },
  hub: { ios: 'server.rack', android: 'dns' },
  move: { ios: 'folder', android: 'folder' },
  offline: { ios: 'icloud.slash', android: 'cloud_off' },
  open: { ios: 'chevron.right', android: 'chevron_right' },
  search: { ios: 'magnifyingglass', android: 'search' },
  problem: { ios: 'exclamationmark.triangle', android: 'warning' },
  sent: { ios: 'arrow.up.right', android: 'north_east' },
} as const satisfies Record<string, SymbolViewProps['name']>

export type IconName = keyof typeof ICON

type Props = {
  name: IconName
  colour?: ColourName
  isSmall?: boolean
  // How many times its size it grows at most, where there's no room for more.
  most?: number
}

// Decoration beside words, so screen readers skip it: the control it sits in carries the name. It
// grows with the phone's text size, as the words do. On Android the symbol is text and grows by
// itself, so only its box is ours to grow, or it's drawn cut off.
export const Icon = ({ name, colour = 'text', isSmall = false, most = Number.POSITIVE_INFINITY }: Props) => {
  const theme = useTheme()
  const { fontScale } = useWindowDimensions()
  const size = isSmall ? SIZE.iconSmall : SIZE.icon
  const growth = Math.min(fontScale, most)
  const grown = size * growth
  return (
    <SymbolView
      name={ICON[name]}
      size={Platform.OS === 'android' ? grown / fontScale : grown}
      style={{ width: grown, height: grown, alignItems: 'center', justifyContent: 'center' }}
      tintColor={theme.colour[colour]}
      accessibilityElementsHidden
      importantForAccessibility='no-hide-descendants'
    />
  )
}

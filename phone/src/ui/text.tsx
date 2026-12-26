import { Text, type TextProps } from 'react-native'

import { type ColourName, TYPE, type TypeName } from '../theme'
import { useTheme } from './use-theme'

type Props = Omit<TextProps, 'style'> & { type?: TypeName; colour?: ColourName }

// All text in the app: one of the theme's styles, in one of its colours.
export const Txt = ({ type = 'body', colour = 'text', ...props }: Props) => {
  const theme = useTheme()
  return <Text {...props} style={[TYPE[type], { color: theme.colour[colour] }]} />
}

// Words a search matched, inside a Txt. Underlined too, so it doesn't rest on colour.
export const Hit = ({ children }: { children: string }) => {
  const { colour } = useTheme()
  return <Text style={{ backgroundColor: colour.fresh, textDecorationLine: 'underline', textDecorationColor: colour.successText }}>{children}</Text>
}

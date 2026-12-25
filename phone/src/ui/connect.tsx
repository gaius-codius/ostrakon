import { useRouter } from 'expo-router'
import { StyleSheet, View } from 'react-native'

import { RADIUS, SPACE } from '../theme'
import { Button } from './button'
import { Txt } from './text'
import { useTheme } from './use-theme'

const Step = ({ number, text, code }: { number: number; text: string; code?: string }) => {
  const { colour } = useTheme()
  return (
    <View style={styles.step} accessible accessibilityLabel={`${number}. ${text}${code ? ` ${code}` : ''}`}>
      <Txt type='label' colour='dim'>
        {String(number)}
      </Txt>
      <View style={styles.words}>
        <Txt>{text}</Txt>
        {code && (
          <View style={[styles.code, { backgroundColor: colour.raised }]}>
            <Txt type='label'>{code}</Txt>
          </View>
        )}
      </View>
    </View>
  )
}

// How to connect the phone to a hub: scan its code, or type its address.
export const Connect = () => {
  const router = useRouter()
  const { colour } = useTheme()
  return (
    <View style={styles.page}>
      <View style={styles.head}>
        <Txt type='title' accessibilityRole='header'>
          Connect this phone
        </Txt>
        <Txt colour='textSoft'>Notes sync through your ostrakon hub.</Txt>
      </View>
      <View style={[styles.card, { backgroundColor: colour.surface }]}>
        <Step number={1} text='On your computer, run' code='ostrakon pair' />
        <Step number={2} text='Scan the code it shows' />
      </View>
      <Button kind='primary' label='Scan code' onPress={() => router.push('/scan')} />
      <Button label='Enter address and token' onPress={() => router.push('/address')} />
    </View>
  )
}

const styles = StyleSheet.create({
  page: { gap: SPACE.l },
  head: { gap: SPACE.xs },
  card: { borderRadius: RADIUS.cardAndroid, padding: SPACE.l, gap: SPACE.l },
  step: { flexDirection: 'row', gap: SPACE.m },
  words: { flex: 1, gap: SPACE.s, alignItems: 'flex-start' },
  code: { borderRadius: SPACE.s, paddingHorizontal: SPACE.m, paddingVertical: SPACE.s },
})

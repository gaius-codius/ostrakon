import { Stack } from 'expo-router'
import { ScrollView, StyleSheet, View } from 'react-native'

import { SPACE } from '../theme'
import { Button } from '../ui/button'
import { Connect } from '../ui/connect'
import { Txt } from '../ui/text'
import { hostOf, useDisconnect } from '../ui/use-connect'
import { useHub, usePhone } from '../ui/use-phone'

// The hub the phone is connected to, and the way to connect to one.
export default function HubScreen() {
  const { hub } = usePhone()
  const { link, state } = useHub()
  const disconnect = useDisconnect()
  return (
    <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: 'Hub' }} />
      {link.kind !== 'none' && (
        <View style={styles.now}>
          <Txt type='label' selectable>
            {hostOf(link.address)}
          </Txt>
          <Txt colour='textSoft'>{state.text}</Txt>
          {state.detail !== '' && (
            <Txt type='meta' colour='dim'>
              {state.detail}
            </Txt>
          )}
        </View>
      )}
      {link.kind === 'locked' && <Button label='Try again' onPress={hub.wake} />}
      {state.needsPairing && <Connect />}
      {link.kind !== 'none' && <Button label='Disconnect' onPress={disconnect} />}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.xl },
  now: { gap: SPACE.xs },
})

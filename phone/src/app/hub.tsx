import { Stack } from 'expo-router'
import { ScrollView, StyleSheet, View } from 'react-native'

import { SPACE } from '../theme'
import { Button } from '../ui/button'
import { Connect } from '../ui/connect'
import { Txt } from '../ui/text'
import { useDisconnect } from '../ui/use-connect'
import { useHub, useNotes } from '../ui/use-phone'

// The hub the phone is connected to, and the way to connect to one.
export default function HubScreen() {
  const { queued } = useNotes()
  const { link, status } = useHub()
  const disconnect = useDisconnect()
  const isWorking = (link.kind === 'paired' && !status.needsToken) || link.kind === 'locked'
  const state = status.isOnline === false ? 'hub offline' : queued > 0 ? 'syncing' : status.isOnline ? 'synced' : 'connecting'
  return (
    <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: 'Hub' }} />
      {link.kind !== 'none' && (
        <View style={styles.now}>
          <Txt type='label' selectable>
            {link.address.replace(/^https:\/\//, '')}
          </Txt>
          <Txt colour='textSoft'>
            {`${isWorking ? state : status.needsToken ? 'hub refused the token' : 'needs pairing again'}${queued > 0 ? ` · ${queued} queued` : ''}`}
          </Txt>
          {status.isOnline === false && status.problem !== '' && (
            <Txt type='meta' colour='dim'>
              {status.problem}
            </Txt>
          )}
        </View>
      )}
      {!isWorking && <Connect />}
      {link.kind !== 'none' && <Button label='Disconnect' onPress={disconnect} />}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.xl },
  now: { gap: SPACE.xs },
})

import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import { openPhone, type Phone } from '../notes/phone'
import { NewerDatabase } from '../notes/store'
import { SPACE } from '../theme'
import { Button } from '../ui/button'
import { Txt } from '../ui/text'
import { ToastProvider } from '../ui/toast'
import { PhoneProvider } from '../ui/use-phone'
import { useTheme } from '../ui/use-theme'

type Opened = { phone: Phone } | { error: unknown }

const open = (): Opened => {
  try {
    return { phone: openPhone() }
  } catch (error) {
    console.error('ostrakon: the notes could not be opened', error)
    return { error }
  }
}

// The notes couldn't be opened. They're still on the phone.
const NotOpen = ({ error, onRetry }: { error: unknown; onRetry: () => void }) => {
  const { colour } = useTheme()
  const isNewer = error instanceof NewerDatabase
  return (
    <View style={[styles.problem, { backgroundColor: colour.bg }]}>
      <Txt type='title' accessibilityRole='header'>
        Can't open your notes
      </Txt>
      <Txt colour='textSoft'>
        {isNewer
          ? 'They were saved by a newer version of the app. Update it to open them.'
          : 'The phone may be out of storage. Free some space, then try again.'}
      </Txt>
      {!isNewer && <Button kind='primary' label='Try again' onPress={onRetry} />}
    </View>
  )
}

export default function Layout() {
  const { tone, colour } = useTheme()
  const [opened, setOpened] = useState(open)
  if ('error' in opened) return <NotOpen error={opened.error} onRetry={() => setOpened(open())} />
  return (
    <GestureHandlerRootView style={styles.app}>
      <PhoneProvider phone={opened.phone}>
        <ToastProvider>
          <StatusBar style='auto' />
          {/* No large titles: on iOS 27 the app hangs when a list under one scrolls after an accessibility
          tool has read the screen. */}
          <Stack
            screenOptions={{
              contentStyle: { backgroundColor: colour.bg },
              headerStyle: { backgroundColor: colour.bg },
              headerTintColor: colour.text,
              // The search field and its keyboard; the router takes light without it.
              headerUserInterfaceStyle: tone,
              headerShadowVisible: false,
              headerBackButtonDisplayMode: 'minimal',
            }}
          />
        </ToastProvider>
      </PhoneProvider>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  problem: { flex: 1, justifyContent: 'center', padding: SPACE.xl, gap: SPACE.l },
})

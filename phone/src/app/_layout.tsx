import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'

import { useTheme } from '../ui/use-theme'

export default function Layout() {
  const { tone, colour } = useTheme()
  return (
    <>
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
        }}
      />
    </>
  )
}

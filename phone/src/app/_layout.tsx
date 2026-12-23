import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'

import { useTheme } from '../ui/use-theme'

export default function Layout() {
  const { colour } = useTheme()
  return (
    <>
      <StatusBar style='auto' />
      <Stack
        screenOptions={{
          contentStyle: { backgroundColor: colour.bg },
          headerStyle: { backgroundColor: colour.bg },
          headerTintColor: colour.text,
          headerShadowVisible: false,
        }}
      />
    </>
  )
}

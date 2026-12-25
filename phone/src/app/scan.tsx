import { CameraView, useCameraPermissions } from 'expo-camera'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { Linking, ScrollView, StyleSheet, View } from 'react-native'

import { NOT_A_CODE } from '../notes/pairing'
import { RADIUS, SPACE } from '../theme'
import { Button } from '../ui/button'
import { Txt } from '../ui/text'
import { useConnect } from '../ui/use-connect'
import { usePhone } from '../ui/use-phone'

const AGAIN_MS = 3000

export default function ScanScreen() {
  const router = useRouter()
  const { pairing } = usePhone()
  const { run, isBusy, problem, setProblem } = useConnect()
  const [permission, ask] = useCameraPermissions()
  // The camera sees the same code many times a second. One that failed is tried again after a while.
  const last = useRef('')
  const canAsk = permission?.canAskAgain ?? true
  const isWaiting = permission !== null && !permission.granted && permission.status === 'undetermined'
  useEffect(() => {
    if (isWaiting) ask()
  }, [isWaiting, ask])

  const scanned = async (text: string) => {
    if (isBusy || text === last.current) return
    last.current = text
    const found = pairing.read(text)
    if (found && (await run(() => pairing.scanned(found)))) return router.dismissTo('/')
    if (!found) setProblem(NOT_A_CODE)
    setTimeout(() => {
      last.current = ''
    }, AGAIN_MS)
  }
  return (
    <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: 'Scan code' }} />
      {permission?.granted ? (
        <CameraView
          accessibilityLabel='Camera, looking for the code'
          facing='back'
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => scanned(data)}
          style={styles.camera}
        />
      ) : (
        permission !== null &&
        !isWaiting && (
          <View style={styles.off}>
            <Txt>The camera is off for this app.</Txt>
            <Button label={canAsk ? 'Allow the camera' : 'Open Settings'} onPress={() => (canAsk ? ask() : Linking.openSettings())} />
          </View>
        )
      )}
      {permission?.granted && (
        <View accessible accessibilityLiveRegion='polite'>
          <Txt colour={problem === '' ? 'textSoft' : 'errorText'}>
            {isBusy ? 'Connecting…' : problem !== '' ? problem : 'Point the camera at the code ostrakon pair shows.'}
          </Txt>
        </View>
      )}
      <Button label='Enter address and token' onPress={() => router.replace('/address')} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.l },
  camera: { width: '100%', aspectRatio: 1, borderRadius: RADIUS.card, overflow: 'hidden' },
  off: { gap: SPACE.m, paddingVertical: SPACE.xl },
})

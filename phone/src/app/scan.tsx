import { CameraView, useCameraPermissions } from 'expo-camera'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { AppState, Linking, ScrollView, StyleSheet, View } from 'react-native'

import { CODE_USED, NOT_A_CODE } from '../notes/pairing'
import { RADIUS, SPACE } from '../theme'
import { Button } from '../ui/button'
import { Txt } from '../ui/text'
import { useConnect } from '../ui/use-connect'
import { usePhone } from '../ui/use-phone'

const AGAIN_MS = 3000

export default function ScanScreen() {
  const router = useRouter()
  const { read } = usePhone()
  const { run, isBusy, problem, setProblem } = useConnect()
  const [permission, ask, look] = useCameraPermissions()
  // The camera sees the same code many times a second. One that failed is tried again after a while.
  const last = useRef('')
  const canAsk = permission?.canAskAgain ?? true
  const isWaiting = permission !== null && !permission.granted && permission.status === 'undetermined'
  useEffect(() => {
    if (isWaiting) ask()
  }, [isWaiting, ask])
  // It may have been allowed in Settings meanwhile.
  useEffect(() => {
    const back = AppState.addEventListener('change', state => {
      if (state === 'active') look()
    })
    return () => back.remove()
  }, [look])

  const scanned = async (text: string) => {
    if (isBusy || text === last.current) return
    last.current = text
    const found = read.scan(text)
    if (!found) return setProblem(NOT_A_CODE)
    const outcome = await run(found)
    if (outcome?.kind === 'connected') router.dismissTo('/')
    else if (outcome?.kind === 'declined') router.back()
    // A used code stays used.
    else if (outcome?.kind === 'failed' && outcome.reason !== CODE_USED)
      setTimeout(() => {
        if (last.current === text) last.current = ''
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

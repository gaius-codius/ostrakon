import { CameraView, useCameraPermissions } from 'expo-camera'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { AppState, Linking, ScrollView, StyleSheet, View } from 'react-native'

import { NOT_A_CODE } from '../notes/pairing'
import { RADIUS, SPACE } from '../theme'
import { Button } from '../ui/button'
import { Txt } from '../ui/text'
import { useConnect } from '../ui/use-connect'
import { usePhone } from '../ui/use-phone'

export default function ScanScreen() {
  const router = useRouter()
  const { read } = usePhone()
  const { run, isBusy, problem, setProblem } = useConnect()
  const [permission, ask, look] = useCameraPermissions()
  // The camera sees the same code many times a second.
  const last = useRef('')
  // After a try, nothing is scanned until the person asks: the question or the reason stays put.
  const isPaused = useRef(false)
  const [hasFailed, setHasFailed] = useState(false)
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
    if (isBusy || isPaused.current || text === last.current) return
    last.current = text
    const found = read.scan(text)
    if (!found) return setProblem(NOT_A_CODE)
    isPaused.current = true
    const outcome = await run(found)
    if (outcome?.kind === 'connected') router.dismissTo('/')
    else if (outcome?.kind === 'declined') router.back()
    else setHasFailed(true)
  }
  const again = () => {
    last.current = ''
    isPaused.current = false
    setHasFailed(false)
    setProblem('')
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
      {hasFailed && <Button label='Scan again' onPress={again} />}
      <Button label='Enter address and token' onPress={() => router.replace('/address')} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.l },
  camera: { width: '100%', aspectRatio: 1, borderRadius: RADIUS.card, overflow: 'hidden' },
  off: { gap: SPACE.m, paddingVertical: SPACE.xl },
})

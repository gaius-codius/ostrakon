import { Stack, useRouter } from 'expo-router'
import { type ComponentRef, useRef, useState } from 'react'
import { Platform, ScrollView, StyleSheet, TextInput, type TextInputProps, View } from 'react-native'

import { RADIUS, SIZE, SPACE, TYPE } from '../theme'
import { Button } from '../ui/button'
import { Txt } from '../ui/text'
import { useConnect } from '../ui/use-connect'
import { usePhone } from '../ui/use-phone'
import { useTheme } from '../ui/use-theme'

type FieldProps = Omit<TextInputProps, 'style'> & { label: string; field?: React.RefObject<ComponentRef<typeof TextInput> | null> }

const Field = ({ label, field, ...props }: FieldProps) => {
  const { colour } = useTheme()
  return (
    <View style={styles.field}>
      <Txt type='heading'>{label}</Txt>
      <TextInput
        ref={field}
        accessibilityLabel={label}
        placeholderTextColor={colour.dim}
        selectionColor={colour.accent}
        autoCapitalize='none'
        autoCorrect={false}
        style={[styles.input, { color: colour.text, backgroundColor: colour.surface, borderColor: colour.line }]}
        {...props}
      />
    </View>
  )
}

export default function AddressScreen() {
  const router = useRouter()
  const { read } = usePhone()
  const { run, isBusy, problem, setProblem } = useConnect()
  const [address, setAddress] = useState('')
  const [token, setToken] = useState('')
  const second = useRef<ComponentRef<typeof TextInput>>(null)
  const connect = async () => {
    const typed = read.typed({ address, token })
    if ('reason' in typed) {
      // Cleared first, so the same mistake twice is said twice.
      setProblem('')
      setTimeout(() => setProblem(typed.reason))
    } else if ((await run(typed.found))?.kind === 'connected') router.dismissTo('/')
  }
  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps='handled'
      contentContainerStyle={styles.page}
    >
      <Stack.Screen options={{ title: 'Enter address' }} />
      <Field
        label='Hub address'
        placeholder='https://'
        keyboardType='url'
        textContentType='URL'
        returnKeyType='next'
        submitBehavior='submit'
        value={address}
        onChangeText={setAddress}
        onSubmitEditing={() => second.current?.focus()}
      />
      {/* Shown as typed: iOS offers to save whatever is in a hidden field as a password, which would
          put the token in iCloud. As a password you can see, Android's keyboard doesn't learn it. */}
      <Field
        label='Token'
        field={second}
        spellCheck={false}
        keyboardType={Platform.OS === 'android' ? 'visible-password' : 'ascii-capable'}
        importantForAutofill='no'
        returnKeyType='go'
        value={token}
        onChangeText={setToken}
        onSubmitEditing={connect}
      />
      {problem !== '' && (
        <View accessible accessibilityLiveRegion='assertive'>
          <Txt colour='errorText'>{problem}</Txt>
        </View>
      )}
      <Button kind='primary' label={isBusy ? 'Connecting…' : 'Connect'} isDisabled={isBusy || address.trim() === ''} onPress={connect} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.l },
  field: { gap: SPACE.s },
  input: { minHeight: SIZE.button, borderRadius: RADIUS.control, borderWidth: 1, paddingHorizontal: SPACE.l, fontSize: TYPE.body.fontSize },
})

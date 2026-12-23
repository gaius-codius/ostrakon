import { Stack } from 'expo-router'
import type { ReactNode } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'

import { type ColourName, SPACE, TYPE, type TypeName } from '../theme'
import { Button } from '../ui/button'
import { ICON, Icon, type IconName } from '../ui/icon'
import { NEW_NOTE_ROOM, NewNote } from '../ui/new-note'
import { Dot, Group, NoteRow, OfflineLine, RefusedNote } from '../ui/notes'
import { Txt } from '../ui/text'
import { PALETTE, useTheme } from '../ui/use-theme'

// The style page (docs/DESIGN.md §10): every value and component the app is built from, drawn by
// the app itself, so a change shows on a real screen in light, dark and large text. It is the first
// screen until the notes list replaces it.

const nothing = () => {}

const Section = ({ name, children }: { name: string; children: ReactNode }) => (
  <View style={styles.section}>
    <Txt type='title' accessibilityRole='header'>
      {name}
    </Txt>
    {children}
  </View>
)

const Swatch = ({ name, value, border }: { name: string; value: string; border: string }) => (
  <View style={styles.swatch}>
    <View style={[styles.chip, { backgroundColor: value, borderColor: border }]} />
    <Txt type='meta'>{name}</Txt>
  </View>
)

export default function StylePage() {
  const { tone, colour } = useTheme()
  return (
    <>
      <Stack.Screen options={{ title: 'Style', headerLargeTitleEnabled: true }} />
      <Stack.SearchBar
        placeholder='Search'
        allowToolbarIntegration
        headerIconColor={colour.text}
        hintTextColor={colour.dim}
        textColor={colour.text}
        onChangeText={nothing}
      />
      <ScrollView contentInsetAdjustmentBehavior='automatic' contentContainerStyle={styles.page}>
        <Section name='Notes'>
          <OfflineLine queued={2} />
          <RefusedNote
            text='Full log from the failed deploy, to go through on Monday: step 1 of 48, pulling the base image'
            reason='too long: a note holds at most 64 KB'
            onEdit={nothing}
            onRetry={nothing}
            onDiscard={nothing}
          />
          <Group project='github.com/example/cc' name='cc'>
            <NoteRow isFirst text='check why the cache test is flaky on CI' age='12m' by='you' isQueued onPress={nothing} />
            <NoteRow text='rename register.tsx helpers once the API settles' age='3h' by='you' onPress={nothing} />
            <NoteRow
              text='Login handler swallows the 401 from refresh, worth a look after this task. The retry wrapper catches it, logs nothing and returns the old session, so the page looks signed in until the next click.'
              age='1d'
              by='claude'
              onPress={nothing}
            />
          </Group>
          <Group project={null} name='unfiled'>
            <NoteRow isFirst text='the pairing page needs a clearer error' age='4d' by='phone' onPress={nothing} />
          </Group>
        </Section>
        <Section name='Buttons'>
          <Button kind='primary' label='Scan code' onPress={nothing} />
          <Button kind='primary' label='Save' isDisabled onPress={nothing} />
          <View style={styles.wrap}>
            <Button label='Edit' icon='edit' onPress={nothing} />
            <Button label='Retry' onPress={nothing} />
            <Button label='Retry' isDisabled onPress={nothing} />
          </View>
        </Section>
        <Section name='Text'>
          {(Object.keys(TYPE) as TypeName[]).map(name => (
            <Txt key={name} type={name}>{`${name} ${TYPE[name].fontSize}`}</Txt>
          ))}
        </Section>
        <Section name={`Colours, ${tone}`}>
          <View style={styles.wrap}>
            {(Object.keys(colour) as ColourName[]).map(name => (
              <Swatch key={name} name={name} value={colour[name]} border={colour.line} />
            ))}
          </View>
        </Section>
        <Section name='Projects'>
          <View style={styles.wrap}>
            {PALETTE.map(item => (
              <Swatch key={item.name} name={item.name} value={item[tone]} border={colour.line} />
            ))}
            <View style={styles.swatch}>
              <Dot project={null} />
              <Txt type='meta'>unfiled</Txt>
            </View>
          </View>
        </Section>
        <Section name='Icons'>
          <View style={styles.wrap}>
            {(Object.keys(ICON) as IconName[]).map(name => (
              <View key={name} style={styles.swatch}>
                <Icon name={name} />
                <Txt type='meta'>{name}</Txt>
              </View>
            ))}
          </View>
        </Section>
      </ScrollView>
      <NewNote onPress={nothing} />
    </>
  )
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SPACE.gutter, paddingTop: SPACE.l, paddingBottom: NEW_NOTE_ROOM, gap: SPACE.xl * 2 },
  section: { gap: SPACE.l },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.m },
  swatch: { width: 96, gap: SPACE.xs, alignItems: 'flex-start' },
  chip: { width: 96, height: 44, borderRadius: SPACE.s, borderWidth: StyleSheet.hairlineWidth },
})

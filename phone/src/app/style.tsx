import { Stack } from 'expo-router'
import { type ReactNode, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'

import type { Place } from '../places'
import { type ColourName, SPACE, TYPE, type TypeName } from '../theme'
import { ActionBar } from '../ui/action-bar'
import { Button, HeaderButton } from '../ui/button'
import { ICON, Icon, type IconName } from '../ui/icon'
import { Dot, Group, NoteRow, RefusedNote, StatusLine } from '../ui/notes'
import { SwipeRow } from '../ui/swipe-row'
import { Txt } from '../ui/text'
import { useToast } from '../ui/toast'
import { PALETTE, useTheme } from '../ui/use-theme'
import { WritingBar } from '../ui/writing-bar'

// The style page (docs/DESIGN.md §10): every value and component the app is built from, drawn by
// the app itself, so a change shows on a real screen in light, dark and large text. No screen leads
// to it: `phone/dev.sh app style` opens it.

const nothing = () => {}

const PLACES: Place[] = [
  { key: 'github.com/example/cc', name: 'cc', open: 3 },
  { key: 'github.com/example/nota', name: 'nota', open: 1 },
  { key: 'github.com/example/infra', name: 'infra', open: 2 },
  { key: 'github.com/example/docs', name: 'docs', open: 0 },
  { key: 'github.com/example/a-project-with-a-long-name', name: 'a-project-with-a-long-name', open: 12 },
]

type Written = { id: number; text: string; project: string | null }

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
  const { say } = useToast()
  // What the writing bar saves here lasts until the app reloads.
  const [written, setWritten] = useState<Written[]>([])
  const last = written.find(note => note.project !== null)?.project ?? null
  const onSave = (text: string, project: string | null) => {
    setWritten(notes => [{ id: notes.length, text, project }, ...notes])
    return null
  }
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: 'Style' }} />
      <Stack.SearchBar
        placeholder='Search'
        placement='integratedButton'
        allowToolbarIntegration={false}
        headerIconColor={colour.text}
        hintTextColor={colour.dim}
        textColor={colour.text}
        onChangeText={nothing}
      />
      <WritingBar places={PLACES} last={last} saved='here' onSave={onSave}>
        <ScrollView contentInsetAdjustmentBehavior='automatic' style={styles.screen} contentContainerStyle={styles.page}>
          {written.length > 0 && (
            <Section name='Written here'>
              {[...new Set(written.map(note => note.project))].map(project => (
                <Group key={project} project={project} name={PLACES.find(place => place.key === project)?.name ?? 'unfiled'}>
                  {written
                    .filter(note => note.project === project)
                    .map((note, i) => (
                      <NoteRow key={note.id} isFirst={i === 0} text={note.text} age='now' by='you' onPress={nothing} />
                    ))}
                </Group>
              ))}
            </Section>
          )}
          <Section name='Notes'>
            <StatusLine text='hub offline · 2 queued' />
            <RefusedNote
              text='Full log from the failed deploy, to go through on Monday: step 1 of 48, pulling the base image'
              reason='too long: a note holds at most 64 KB'
              onEdit={nothing}
              onRetry={nothing}
              onDiscard={nothing}
            />
            <Group project='github.com/example/cc' name='cc'>
              <SwipeRow onArchive={() => false}>
                <NoteRow isFirst text='check why the cache test is flaky on CI' age='12m' by='you' isQueued onPress={nothing} />
              </SwipeRow>
              <NoteRow text='rename register.tsx helpers once the API settles' age='3h' by='you' onPress={nothing} />
              <NoteRow text='a search for “cache” marks it in the cache note' words='cache' age='5h' by='you' onPress={nothing} />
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
            <View style={styles.wrap}>
              <HeaderButton label='Cancel' onPress={nothing} />
              <HeaderButton label='Save' isStrong onPress={nothing} />
              <HeaderButton label='Save' isStrong isDisabled onPress={nothing} />
            </View>
          </Section>
          <Section name='Actions'>
            <ActionBar
              actions={[
                { icon: 'archive', label: 'Archive', onPress: nothing },
                { icon: 'move', label: 'Move', onPress: nothing },
                { icon: 'sent', label: 'Mark sent', onPress: nothing },
                { icon: 'copy', label: 'Copy', onPress: () => say('Copied') },
              ]}
            />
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
      </WritingBar>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: SPACE.gutter, paddingVertical: SPACE.l, gap: SPACE.xl * 2 },
  section: { gap: SPACE.l },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.m },
  swatch: { width: 96, gap: SPACE.xs, alignItems: 'flex-start' },
  chip: { width: 96, height: 44, borderRadius: SPACE.s, borderWidth: StyleSheet.hairlineWidth },
})

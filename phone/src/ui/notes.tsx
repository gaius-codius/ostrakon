import type { ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'

import type { NoteBy } from '../../../plugin/types'
import { RADIUS, SIZE, SPACE } from '../theme'
import { Button } from './button'
import { Icon } from './icon'
import { Txt } from './text'
import { useTheme } from './use-theme'

// A project's dot; a ring for unfiled. Always beside its name, never on its own.
export const Dot = ({ project }: { project: string | null }) => {
  const { projectColour } = useTheme()
  const colour = projectColour(project)
  return <View style={[styles.dot, project === null ? { borderWidth: 2, borderColor: colour } : { backgroundColor: colour }]} />
}

// A project's notes: its heading, then one card holding every row.
export const Group = ({ project, name, children }: { project: string | null; name: string; children: ReactNode }) => {
  const { colour } = useTheme()
  return (
    <View style={styles.group}>
      <View style={styles.heading} accessible accessibilityRole='header' accessibilityLabel={name}>
        <Dot project={project} />
        <Txt type='heading'>{name}</Txt>
      </View>
      <View style={[styles.card, { backgroundColor: colour.surface }]}>{children}</View>
    </View>
  )
}

type RowProps = { text: string; age: string; by: NoteBy; isQueued?: boolean; isFirst?: boolean; onPress: () => void }

// One note in the list: its text, at most three lines, then where it came from and its age.
export const NoteRow = ({ text, age, by, isQueued = false, isFirst = false, onPress }: RowProps) => {
  const { colour } = useTheme()
  const from = by === 'claude' ? 'From Claude' : by === 'phone' ? 'From the phone' : ''
  const when = isQueued ? 'queued' : age
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={[text, from, when].filter(part => part !== '').join(', ')}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colour.raised }]}
    >
      <View style={[styles.rowInner, !isFirst && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colour.line }]}>
        <Txt numberOfLines={3}>{text}</Txt>
        <Txt type='meta' colour='dim'>
          {by === 'claude' && (
            <Txt type='meta' colour='accent'>
              {'◆ '}
            </Txt>
          )}
          {from !== '' && `${from} · `}
          {isQueued ? (
            <Txt type='meta' colour='warn'>
              ↑ queued
            </Txt>
          ) : (
            age
          )}
        </Txt>
      </View>
    </Pressable>
  )
}

// What the hub's state is, only when there is something to say.
export const OfflineLine = ({ queued }: { queued: number }) => (
  <View style={styles.offline} accessible accessibilityLiveRegion='polite'>
    <Icon name='offline' colour='warn' isSmall />
    <Txt type='heading' colour='warn'>
      {queued === 0 ? 'hub offline' : `hub offline · ${queued} queued`}
    </Txt>
  </View>
)

type RefusedProps = { text: string; reason: string; onEdit: () => void; onRetry: () => void; onDiscard: () => void }

// A note the hub wouldn't take. The one place the error colours are used.
export const RefusedNote = ({ text, reason, onEdit, onRetry, onDiscard }: RefusedProps) => {
  const { colour } = useTheme()
  return (
    <View style={[styles.refused, { backgroundColor: colour.errorWash }]}>
      <Txt numberOfLines={2}>{text}</Txt>
      <Txt type='meta' colour='errorText'>
        {reason}
      </Txt>
      <Txt type='meta' colour='textSoft'>
        Only this phone has it.
      </Txt>
      <View style={styles.actions}>
        <Button label='Edit' onPress={onEdit} />
        <Button label='Retry' onPress={onRetry} />
        <Button label='Discard' onPress={onDiscard} />
      </View>
    </View>
  )
}

const cardRadius = Platform.OS === 'android' ? RADIUS.cardAndroid : RADIUS.card

const styles = StyleSheet.create({
  dot: { width: SIZE.dot, height: SIZE.dot, borderRadius: RADIUS.pill },
  group: { gap: SPACE.s },
  heading: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.xs },
  card: { borderRadius: cardRadius, overflow: 'hidden' },
  row: { paddingHorizontal: SPACE.l },
  rowInner: { minHeight: SIZE.target, paddingVertical: SPACE.m, gap: SPACE.xs },
  offline: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.xs },
  refused: { borderRadius: cardRadius, padding: SPACE.l, gap: SPACE.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.s, paddingTop: SPACE.s },
})

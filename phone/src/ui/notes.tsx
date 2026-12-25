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

export const GroupHead = ({ project, name }: { project: string | null; name: string }) => (
  <View style={styles.heading} accessible accessibilityRole='header' accessibilityLabel={name}>
    <Dot project={project} />
    <View style={styles.name}>
      <Txt type='heading'>{name}</Txt>
    </View>
  </View>
)

// One row's piece of a project's card, for a long list that draws its rows one by one.
export const CardPiece = ({ isFirst, isLast, children }: { isFirst: boolean; isLast: boolean; children: ReactNode }) => {
  const { colour } = useTheme()
  return <View style={[styles.piece, { backgroundColor: colour.surface }, isFirst && styles.pieceTop, isLast && styles.pieceEnd]}>{children}</View>
}

// A project's notes: its heading, then one card holding every row.
export const Group = ({ project, name, children }: { project: string | null; name: string; children: ReactNode }) => {
  const { colour } = useTheme()
  return (
    <View style={styles.group}>
      <GroupHead project={project} name={name} />
      <View style={[styles.card, { backgroundColor: colour.surface }]}>{children}</View>
    </View>
  )
}

type RowProps = { text: string; age: string; by: NoteBy; isQueued?: boolean; isFirst?: boolean; onPress?: () => void }

// One note in the list: its text, at most three lines, then where it came from and its age.
export const NoteRow = ({ text, age, by, isQueued = false, isFirst = false, onPress }: RowProps) => {
  const { colour } = useTheme()
  const from = by === 'claude' ? 'From Claude' : by === 'phone' ? 'From the phone' : ''
  const when = isQueued ? 'queued' : age
  const label = [text, from, when].filter(part => part !== '').join(', ')
  const inside = (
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
  )
  // One that opens nothing is text, not a button that's off.
  if (!onPress)
    return (
      <View accessible accessibilityLabel={label} style={styles.row}>
        {inside}
      </View>
    )
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colour.raised }]}
    >
      {inside}
    </Pressable>
  )
}

// What's wrong with syncing or saving, only when there is something to say.
export const StatusLine = ({ text, icon = 'offline' }: { text: string; icon?: 'offline' | 'problem' }) => (
  <View style={styles.offline} accessible accessibilityLiveRegion='polite'>
    <Icon name={icon} colour='warn' isSmall />
    <View style={styles.name}>
      <Txt type='heading' colour='warn'>
        {text}
      </Txt>
    </View>
  </View>
)

type RefusedProps = { text: string; reason: string; onEdit?: () => void; onRetry: () => void; onDiscard: () => void }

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
        {onEdit && <Button label='Edit' onPress={onEdit} />}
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
  name: { flexShrink: 1 },
  card: { borderRadius: cardRadius, overflow: 'hidden' },
  piece: { overflow: 'hidden' },
  pieceTop: { borderTopLeftRadius: cardRadius, borderTopRightRadius: cardRadius },
  pieceEnd: { borderBottomLeftRadius: cardRadius, borderBottomRightRadius: cardRadius },
  row: { paddingHorizontal: SPACE.l },
  rowInner: { minHeight: SIZE.target, paddingVertical: SPACE.m, gap: SPACE.xs },
  offline: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.xs },
  refused: { borderRadius: cardRadius, padding: SPACE.l, gap: SPACE.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.s, paddingTop: SPACE.s },
})

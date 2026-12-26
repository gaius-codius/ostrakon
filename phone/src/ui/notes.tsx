import { type ReactNode, useRef } from 'react'
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'

import type { NoteBy, NoteStatus } from '../../../plugin/types'
import { piecesOf } from '../search'
import { START_PX } from '../swipe'
import { RADIUS, SIZE, SPACE } from '../theme'
import { Button } from './button'
import { Icon } from './icon'
import { Hit, Txt } from './text'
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
      <View style={styles.above}>
        <GroupHead project={project} name={name} />
      </View>
      <View style={[styles.card, { backgroundColor: colour.surface }]}>{children}</View>
    </View>
  )
}

type FromProps = { by: NoteBy; when: string; status?: NoteStatus; isQueued?: boolean }

const fromOf = ({ by, when, status = 'open', isQueued = false }: FromProps) =>
  [by === 'claude' ? 'From Claude' : by === 'phone' ? 'From the phone' : '', when, status === 'open' ? '' : status, isQueued ? 'queued' : ''].filter(
    part => part !== '',
  )

// Where a note came from, when, and what became of it.
export const NoteFrom = (props: FromProps) => {
  const parts = fromOf(props)
  return (
    <Txt type='meta' colour='dim' accessibilityLabel={parts.join(', ')}>
      {props.by === 'claude' && (
        <Txt type='meta' colour='accent'>
          {'◆ '}
        </Txt>
      )}
      {(props.isQueued ? parts.slice(0, -1) : parts).join(' · ')}
      {props.isQueued && (
        <Txt type='meta' colour='warn'>
          {parts.length > 1 ? ' · ↑ queued' : '↑ queued'}
        </Txt>
      )}
    </Txt>
  )
}

// About what three lines hold. The rest is read on the note's own page.
const READ_MOST = 200

type RowProps = {
  text: string
  age: string
  by: NoteBy
  isQueued?: boolean
  isFirst?: boolean
  // What a search looks for, to mark in the text.
  words?: string
  onPress?: () => void
  onArchive?: () => void
}

// One note in the list: its text, at most three lines, then where it came from and its age.
export const NoteRow = ({ text, age, by, isQueued = false, isFirst = false, words = '', onPress, onArchive }: RowProps) => {
  const { colour } = useTheme()
  // Where the finger went down. A swipe that wasn't taken for one still ends as a press on a row this wide.
  const down = useRef<{ x: number; y: number } | null>(null)
  // In a list, that it's queued says more than how old it is.
  const when = isQueued ? '' : age
  const { fontScale } = useWindowDimensions()
  const pieces = words === '' ? null : piecesOf(text, words, fontScale)
  const drawn = pieces ? pieces.map(piece => piece.text).join('') : text
  const said = drawn.length > READ_MOST ? `${drawn.slice(0, READ_MOST).replace(/\s+\S*$/, '')}…` : drawn
  const label = [said, ...fromOf({ by, when, isQueued })].join(', ')
  const inside = (
    <View style={[styles.rowInner, !isFirst && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colour.line }]}>
      <Txt numberOfLines={3}>{pieces ? pieces.map((piece, i) => (piece.isHit ? <Hit key={i}>{piece.text}</Hit> : piece.text)) : text}</Txt>
      <NoteFrom by={by} when={when} isQueued={isQueued} />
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
      accessibilityActions={onArchive && [{ name: 'archive', label: 'Archive' }]}
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === 'archive') onArchive?.()
      }}
      onPressIn={({ nativeEvent: { pageX, pageY } }) => {
        down.current = { x: pageX, y: pageY }
      }}
      onPress={({ nativeEvent: { pageX, pageY } }) => {
        const from = down.current
        down.current = null
        // A screen reader's press has no finger.
        const hasMoved = from !== null && Math.hypot(pageX - from.x, pageY - from.y) > START_PX
        if (!hasMoved) onPress()
      }}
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
  above: { paddingHorizontal: SPACE.xs },
  heading: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s },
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

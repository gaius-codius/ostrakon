import * as Haptics from 'expo-haptics'
import { type ReactNode, useEffect, useRef } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { follow, isArchiving, isPast } from '../swipe'
import { type ColourName, MOTION, SPACE } from '../theme'
import { Icon } from './icon'
import { Txt } from './text'
import { useTheme } from './use-theme'

const Strip = ({ ink }: { ink: ColourName }) => (
  <View style={styles.word}>
    <Icon name='archive' colour={ink} isSmall />
    <Txt type='heading' colour={ink}>
      Archive
    </Txt>
  </View>
)

// `onArchive` returns whether it was archived; if not, the row comes back.
type Props = { onArchive: () => boolean; children: ReactNode }

// A row that archives when swiped left, over a strip that says so and turns solid while letting go
// would do it. The row slides out, then its height closes up, then it's archived. With the phone's
// Reduce Motion on, Reanimated goes straight to the end.
export const SwipeRow = ({ onArchive, children }: Props) => {
  const { colour } = useTheme()
  const { width } = useWindowDimensions()
  const x = useSharedValue(0)
  const finger = useSharedValue({ heading: 0, turn: 0 })
  const height = useSharedValue(0)
  // 1 while there, 0 once closed up.
  const open = useSharedValue(1)
  const isLeaving = useSharedValue(false)
  // Let go to archive, and not archived yet.
  const isDue = useRef(false)
  const archive = useRef(onArchive)
  archive.current = onArchive

  const finish = () => {
    if (!isDue.current) return
    isDue.current = false
    if (archive.current()) return
    isLeaving.value = false
    open.value = withTiming(1, { duration: MOTION.closeMs })
    x.value = withTiming(0, { duration: MOTION.closeMs })
  }
  const start = () => {
    isDue.current = true
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
  }
  // The list may drop the row before it has closed up.
  useEffect(
    () => () => {
      if (isDue.current) archive.current()
      isDue.current = false
    },
    [],
  )

  const pan = usePanGesture({
    // Left only. Mostly up or down is the list's scroll.
    activeOffsetX: -10,
    failOffsetX: 10,
    failOffsetY: [-10, 10],
    onActivate: () => {
      'worklet'
      finger.value = { heading: -1, turn: 0 }
    },
    onUpdate: event => {
      'worklet'
      if (isLeaving.value) return
      finger.value = follow(finger.value, event.translationX)
      x.value = Math.min(0, event.translationX)
    },
    onDeactivate: event => {
      'worklet'
      if (isLeaving.value) return
      if (event.canceled || !isArchiving(x.value, finger.value.heading, event.velocityX)) {
        x.value = withSpring(0, { velocity: event.velocityX, overshootClamping: true })
        return
      }
      isLeaving.value = true
      scheduleOnRN(start)
      x.value = withTiming(-width, { duration: MOTION.closeMs }, () => {
        open.value = withTiming(0, { duration: MOTION.closeMs }, () => {
          scheduleOnRN(finish)
        })
      })
    },
  })

  const outer = useAnimatedStyle(() => (open.value === 1 ? { height: undefined } : { height: height.value * open.value }))
  const face = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }))
  const armed = useAnimatedStyle(() => ({ opacity: isLeaving.value || isPast(x.value, finger.value.heading) ? 1 : 0 }))
  // Out of sight at rest, so nothing shows through at a card's round corners.
  const behind = useAnimatedStyle(() => ({ opacity: x.value === 0 ? 0 : 1 }))
  return (
    <Animated.View style={[styles.row, outer]}>
      <Animated.View
        style={[styles.strip, { backgroundColor: colour.raised }, behind]}
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
      >
        <Strip ink='textSoft' />
        <Animated.View style={[styles.strip, { backgroundColor: colour.accent }, armed]}>
          <Strip ink='onAccent' />
        </Animated.View>
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View
          onLayout={event => {
            height.value = event.nativeEvent.layout.height
          }}
          style={[{ backgroundColor: colour.surface }, face]}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  row: { overflow: 'hidden' },
  strip: { ...StyleSheet.absoluteFill, justifyContent: 'center', alignItems: 'flex-end' },
  word: { flexDirection: 'row', alignItems: 'center', gap: SPACE.s, paddingHorizontal: SPACE.l },
})

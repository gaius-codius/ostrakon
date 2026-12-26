import * as Haptics from 'expo-haptics'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { follow, isArchiving, isPast, START_PX } from '../swipe'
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
  // Where the row was when the finger took it.
  const from = useSharedValue(0)
  const height = useSharedValue(0)
  // 1 while there, 0 once closed up.
  const open = useSharedValue(1)
  const isLeaving = useSharedValue(false)
  // Let go to archive, and not archived yet.
  const isDue = useRef(false)
  const isGone = useRef(false)
  // A tap on a row sliding out mustn't open it.
  const [isOut, setIsOut] = useState(false)
  const archive = useRef(onArchive)
  archive.current = onArchive

  const finish = () => {
    if (!isDue.current) return
    isDue.current = false
    if (archive.current()) return
    setIsOut(false)
    isLeaving.value = false
    open.value = withTiming(1, { duration: MOTION.closeMs })
    x.value = withTiming(0, { duration: MOTION.closeMs })
  }
  const start = () => {
    isDue.current = true
    // Let go in the moment the list dropped it: there's nothing to wait for.
    if (isGone.current) return finish()
    setIsOut(true)
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
  }
  // The list may drop the row before it has closed up.
  useEffect(() => {
    isGone.current = false
    return () => {
      isGone.current = true
      if (isDue.current) archive.current()
      isDue.current = false
    }
  }, [])

  const pan = usePanGesture({
    // To the right too, though the row only goes left: otherwise that ends as a tap. Mostly up or
    // down is the list's scroll.
    activeOffsetX: [-START_PX, START_PX],
    failOffsetY: [-START_PX, START_PX],
    onActivate: event => {
      'worklet'
      if (isLeaving.value) return
      // The gesture counts from here, and the web app from where the finger went down.
      const heading = Math.sign(event.velocityX)
      from.value = x.value + heading * START_PX
      finger.value = { heading, turn: from.value }
    },
    onUpdate: event => {
      'worklet'
      if (isLeaving.value) return
      const at = from.value + event.translationX
      finger.value = follow(finger.value, at)
      x.value = Math.min(0, at)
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

  // 'auto', not undefined: Reanimated leaves an undefined value as it last was.
  const outer = useAnimatedStyle(() => (open.value === 1 ? { height: 'auto' as const } : { height: height.value * open.value }))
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
          pointerEvents={isOut ? 'none' : 'auto'}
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

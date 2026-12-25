import { type ComponentRef, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { Dimensions, Keyboard, Platform, type View } from 'react-native'

// How much of a view at the bottom of the screen the keyboard covers, from the view's bottom edge up.
// It's measured, not taken from the keyboard's height: Android sometimes shrinks the window for the
// keyboard and sometimes doesn't, and its height leaves out the navigation bar. Pass `measure` as the
// view's onLayout. On iPhone the change moves with the keyboard; Android only says once it's there.
export const useKeyboardCover = (view: RefObject<ComponentRef<typeof View> | null>) => {
  const [cover, setCover] = useState(0)
  // The keyboard's top edge, or null while it's away.
  const edge = useRef<number | null>(null)
  // Android measures a view from under the status bar and the keyboard from the top of the screen.
  // At rest the view ends where the screen does, so what's missing then is the difference.
  const missing = useRef(0)
  const measure = useCallback(() => {
    if (edge.current === null) setCover(0)
    view.current?.measureInWindow((_x, y, _width, height) => {
      const end = y + height
      if (edge.current === null) missing.current = Dimensions.get('screen').height - end
      else setCover(Math.max(0, Math.round(end + missing.current - edge.current)))
    })
  }, [view])
  useEffect(() => {
    const isIos = Platform.OS === 'ios'
    const shown = Keyboard.addListener(isIos ? 'keyboardWillShow' : 'keyboardDidShow', event => {
      if (isIos) Keyboard.scheduleLayoutAnimation(event)
      edge.current = event.endCoordinates.screenY
      measure()
    })
    const hidden = Keyboard.addListener(isIos ? 'keyboardWillHide' : 'keyboardDidHide', event => {
      if (isIos) Keyboard.scheduleLayoutAnimation(event)
      edge.current = null
      measure()
    })
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [measure])
  return { cover, measure }
}

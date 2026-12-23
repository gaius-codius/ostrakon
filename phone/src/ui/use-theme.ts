import { useColorScheme } from 'react-native'

import { COLOUR as PANE, colourOf } from '../../../plugin/src/ui/look'
import { COLOUR, type Tone } from '../theme'

// The colours for the phone's light or dark setting, and a project's colour: the pane's own hash
// and palette. null is unfiled, which has no colour of its own.
export const useTheme = () => {
  const tone: Tone = useColorScheme() === 'light' ? 'light' : 'dark'
  const colour = COLOUR[tone]
  // The pane draws its current project in the accent; the phone has no current project.
  const projectColour = (key: string | null) => (key === null ? colour.dim : colourOf(key, '', tone))
  return { tone, colour, projectColour }
}

export const PALETTE = PANE.palette

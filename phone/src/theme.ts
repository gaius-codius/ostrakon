// The phone app's design values (docs/DESIGN.md §10, which tools/check-design.ts holds this file to).
// Screens and components take every colour, size and gap from here: a value that's missing is added
// here and to the doc, never written into a screen. Nothing here imports React Native, so the
// checker and the tests can read it in Bun.

// The web app's tokens by the same names (`--text-soft` is `textSoft`), with the same values.
export const COLOUR = {
  light: {
    bg: '#f6f5f2',
    surface: '#ffffff',
    raised: '#efede8',
    line: '#e2e0da',
    text: '#1d1d1f',
    textSoft: '#3c3c40',
    dim: '#64646a',
    accent: '#b5532f',
    accentText: '#a84a28',
    onAccent: '#ffffff',
    successText: '#276e33',
    warn: '#a15c00',
    error: '#c0362c',
    errorText: '#a32a20',
    errorWash: 'rgba(192, 54, 44, 0.08)',
    fresh: 'rgba(44, 122, 57, 0.1)',
  },
  dark: {
    bg: '#141416',
    surface: '#1d1d21',
    raised: '#2a2a30',
    line: '#2c2c33',
    text: '#ececf0',
    textSoft: '#c4c4cc',
    dim: '#9a9aa4',
    accent: '#d97757',
    accentText: '#e8957a',
    onAccent: '#141416',
    successText: '#4eba65',
    warn: '#e0a243',
    error: '#ef6b5f',
    errorText: '#f3a097',
    errorWash: 'rgba(239, 107, 95, 0.12)',
    fresh: 'rgba(78, 186, 101, 0.1)',
  },
} as const

export type Tone = keyof typeof COLOUR
export type ColourName = keyof typeof COLOUR.light

// The phone's own font, in these styles only. Sizes grow with the phone's text size setting.
export const TYPE = {
  title: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  reading: { fontSize: 20, lineHeight: 29, fontWeight: '400' },
  body: { fontSize: 17, lineHeight: 22, fontWeight: '400' },
  label: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  heading: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  meta: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
} as const

export type TypeName = keyof typeof TYPE

// Gaps and padding. `gutter` is the space between content and the screen's edge, on every screen.
export const SPACE = { xs: 4, s: 8, m: 12, l: 16, xl: 24, gutter: 16 } as const

export const RADIUS = { card: 22, cardAndroid: 16, control: 12, pill: 999 } as const

// Heights and widths of things that are tapped or drawn at one size.
export const SIZE = { target: 44, button: 48, icon: 22, iconSmall: 18, dot: 10 } as const

// The swipe's numbers are the web app's (DESIGN.md §7). `restPxPerS`: a finger moving back slower than
// this is still. `closeMs`: how long a row takes to slide out, and then to close up.
export const MOTION = { archivePx: 80, flickPxPerS: 500, flickMinPx: 24, turnPx: 4, restPxPerS: 50, closeMs: 160 } as const

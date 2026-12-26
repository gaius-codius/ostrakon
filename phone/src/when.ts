// When a note was last changed, in words, by this phone's clock and language.
const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
const DAY_MS = 24 * 60 * 60 * 1000

export const whenOf = (stamp: string, now: number, locale?: string) => {
  const at = new Date(stamp)
  const time = at.toLocaleTimeString(locale, { timeStyle: 'short' })
  // Rounded: a day the clocks change on is an hour longer or shorter.
  const days = Math.round((midnight(new Date(now)) - midnight(at)) / DAY_MS)
  if (days <= 0) return `today at ${time}`
  if (days === 1) return `yesterday at ${time}`
  const isThisYear = at.getFullYear() === new Date(now).getFullYear()
  return `${at.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: isThisYear ? undefined : 'numeric' })} at ${time}`
}

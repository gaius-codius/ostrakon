// Where a note can go: a project, or null for unfiled. The order and the count are the web app's
// (SPEC §9.3), so both offer the same projects.
export type Place = { key: string; name: string; open: number }

export const CHIPS = 3

// The projects offered while writing: the last one filed under, then the most recently active (the
// order `places` comes in). One picked from the full list takes the last place if it isn't there.
export const chipPlaces = (places: readonly Place[], chosen: string | null, last: string | null): Place[] => {
  const first = places.find(place => place.key === last)
  const shown = (first ? [first, ...places.filter(place => place !== first)] : [...places]).slice(0, CHIPS)
  const picked = places.find(place => place.key === chosen)
  if (picked && !shown.includes(picked)) shown.splice(CHIPS - 1, 1, picked)
  return shown
}

export const matchPlaces = (places: readonly Place[], query: string): Place[] => {
  const wanted = query.trim().toLowerCase()
  return places.filter(place => place.name.toLowerCase().includes(wanted))
}

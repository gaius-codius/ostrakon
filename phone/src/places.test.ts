import { expect, test } from 'bun:test'

import { chipPlaces, matchPlaces, type Place } from './places'

const PLACES: Place[] = ['cc', 'nota', 'infra', 'docs', 'site'].map(name => ({ key: `github.com/example/${name}`, name, open: 1 }))
const keyOf = (name: string) => `github.com/example/${name}`
const names = (places: Place[]) => places.map(place => place.name)

test('offers the three most recently active projects', () => {
  expect(names(chipPlaces(PLACES, null, null))).toEqual(['cc', 'nota', 'infra'])
})

test('offers the last project filed under first', () => {
  expect(names(chipPlaces(PLACES, null, keyOf('docs')))).toEqual(['docs', 'cc', 'nota'])
})

test('a project picked from the full list takes the last place', () => {
  expect(names(chipPlaces(PLACES, keyOf('site'), keyOf('nota')))).toEqual(['nota', 'cc', 'site'])
})

test('choosing a project already offered moves nothing', () => {
  expect(names(chipPlaces(PLACES, keyOf('nota'), null))).toEqual(['cc', 'nota', 'infra'])
})

test('a last or chosen project that is gone is left out', () => {
  expect(names(chipPlaces(PLACES, keyOf('gone'), keyOf('gone')))).toEqual(['cc', 'nota', 'infra'])
})

test('with one project or none, offers what there is', () => {
  expect(names(chipPlaces(PLACES.slice(0, 1), keyOf('cc'), null))).toEqual(['cc'])
  expect(chipPlaces([], null, null)).toEqual([])
})

test('the search ignores case and outer spaces', () => {
  expect(names(matchPlaces(PLACES, ' NO '))).toEqual(['nota'])
  expect(matchPlaces(PLACES, '')).toHaveLength(5)
  expect(matchPlaces(PLACES, 'zzz')).toEqual([])
})

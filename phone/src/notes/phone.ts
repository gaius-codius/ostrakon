// The phone's own parts under the notes: its database, its secure storage, its network and whether
// the app is in front. Everything with a decision in it is in the files beside this one, which run
// in the tests without a phone.

import Constants from 'expo-constants'
import { Directory, Paths } from 'expo-file-system'
import { uuid } from 'expo-modules-core'
import * as SecureStore from 'expo-secure-store'
import { openDatabaseSync } from 'expo-sqlite'
import { AppState, Platform } from 'react-native'

import { type HubLink, openConnection, type Secrets } from './connection'
import type { Db } from './db'
import type { Fetch } from './hub'
import { type Files, type Opened, openNotes } from './open'

// A folder of its own, so a damaged database and its -wal and -shm files move aside in one rename.
// In the app's documents: in SQLite's usual place, Expo Go on Android won't let the app rename it.
const folder = () => new Directory(Paths.document, 'ostrakon')

const openDb = (): Db => {
  // A connection of its own: a shared one stays with the old file after that's been moved aside.
  const db = openDatabaseSync('notes.db', { useNewConnection: true }, folder().uri)
  return {
    exec: sql => db.execSync(sql),
    run: (sql, ...values) => db.runSync(sql, values).changes,
    all: <Row>(sql: string, ...values: (string | number | null)[]) => db.getAllSync<Row>(sql, values),
    close: () => db.closeSync(),
  }
}

const files: Files = {
  open: openDb,
  setAside: () => folder().rename(`ostrakon-damaged-${Date.now()}`),
}

const KEY = 'hub'
const secrets: Secrets = {
  get: () => SecureStore.getItem(KEY),
  // Never in a backup or on another device, and readable only while the phone is unlocked.
  set: value => SecureStore.setItem(KEY, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  // Emptied rather than deleted, which can only be done later, when it might take the next token.
  clear: () => {
    if (SecureStore.getItem(KEY)) SecureStore.setItem(KEY, '')
  },
}

// Random bytes for note ids: React Native has no `crypto`. A UUID has two fixed parts, in its bytes
// 6 and 8, so those are left out.
const random = (n: number) => {
  const bytes: number[] = []
  while (bytes.length < n) {
    const hex = uuid.v4().replaceAll('-', '')
    for (let at = 0; at < 16; at++) if (at !== 6 && at !== 8) bytes.push(Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16))
  }
  return Uint8Array.from(bytes.slice(0, n))
}

export type Phone = Opened & { hub: HubLink }

let phone: Phone | undefined

// The notes and their hub, opened once for as long as the app runs. Throws when the database can't
// be opened (a full disk, or one from a newer app); nothing has been changed then, so it can be asked again.
export const openPhone = (): Phone => {
  if (phone) return phone
  const opened = openNotes(files, {
    origin: Platform.OS === 'ios' ? 'iphone' : 'android',
    app: Constants.expoConfig?.version ?? 'unknown',
    random,
  })
  const hub = openConnection(opened.store, secrets, fetch as unknown as Fetch, { isHttpAllowed: __DEV__ })
  const follow = (state: string | null | undefined) => {
    if (state === 'active') hub.wake()
    // `inactive` is iOS passing through (a call, the app switcher), often back to active.
    else if (state === 'background') hub.rest()
  }
  AppState.addEventListener('change', follow)
  follow(AppState.currentState)
  phone = { ...opened, hub }
  return phone
}

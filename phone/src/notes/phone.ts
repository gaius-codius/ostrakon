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
import { type Connecting, openConnecting } from './connecting'
import type { Value } from './db'
import type { Connection, Fetch } from './hub'
import { type Files, openNotes } from './open'
import { pair, readScan, readTyped, type Scanned } from './pairing'
import type { Store } from './store'

// Folders in the app's documents, each with a database and its -wal and -shm files, so they move in
// one rename. In SQLite's usual place, Expo Go on Android won't let the app rename them.
const folder = (name: string) => new Directory(Paths.document, name)

const files: Files = {
  exists: name => folder(name).exists,
  open: name => {
    // A connection of its own: a shared one stays with the old file after that's been moved.
    const db = openDatabaseSync('notes.db', { useNewConnection: true }, folder(name).uri)
    return {
      exec: sql => db.execSync(sql),
      run: (sql, ...values) => db.runSync(sql, values).changes,
      all: <Row>(sql: string, ...values: Value[]) => db.getAllSync<Row>(sql, values),
      close: () => db.closeSync(),
    }
  },
  rename: (from, to) => {
    folder(from).rename(to)
    // Before Android 8, a folder with something in it stays where it was, and nothing says so.
    if (folder(from).exists) throw new Error(`couldn't move ${from}`)
  },
  remove: name => folder(name).delete(),
}

const KEY = 'hub'
// Never in a backup or on another device, and readable only while the phone is unlocked.
const KEPT = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const secrets: Secrets = {
  get: () => SecureStore.getItem(KEY),
  set: value => SecureStore.setItem(KEY, value, KEPT),
  // Emptied rather than deleted, which can only be done later, when it might take the next token.
  clear: () => {
    if (SecureStore.getItem(KEY)) SecureStore.setItem(KEY, '', KEPT)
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

export type Phone = {
  store: Store
  hub: HubLink
  // Reading a scan or what was typed, and connecting to the hub it names.
  read: { scan: (text: string) => Scanned | null; typed: (typed: Connection) => ReturnType<typeof readTyped> }
  connecting: Connecting
}

let phone: Phone | undefined

// The notes and their hub, opened once for as long as the app runs. Throws when the database can't
// be opened (a full disk, or one from a newer app); nothing is lost by that, and it can be asked again.
export const openPhone = (): Phone => {
  if (phone) return phone
  const store = openNotes(files, {
    origin: Platform.OS === 'ios' ? 'iphone' : 'android',
    app: Constants.expoConfig?.version ?? 'unknown',
    random,
  })
  const ask = fetch as unknown as Fetch
  // A test hub on this network has no https.
  const isHttpAllowed = __DEV__
  const hub = openConnection(store, secrets, ask, { isHttpAllowed })
  const follow = (state: string | null | undefined) => {
    if (state === 'active') hub.wake()
    // `inactive` is iOS passing through (a call, the app switcher), often back to active.
    else if (state === 'background') hub.rest()
  }
  AppState.addEventListener('change', follow)
  follow(AppState.currentState)
  const read = {
    scan: (text: string) => readScan(text, isHttpAllowed),
    typed: (typed: Connection) => readTyped(typed, isHttpAllowed),
  }
  const connecting = openConnecting(hub, found => pair(ask, found), store.onlyHere)
  phone = { store, hub, read, connecting }
  return phone
}

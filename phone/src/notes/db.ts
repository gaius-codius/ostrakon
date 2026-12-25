// The few SQLite calls storage needs, so the same code runs on `expo-sqlite` in the app and on
// `bun:sqlite` in the tests. They're synchronous: nothing else in the app runs between two of them,
// so a change is read, judged and written without another one getting in between.
export type Value = string | number | null

export type Db = {
  exec: (sql: string) => void
  // The number of rows changed.
  run: (sql: string, ...values: Value[]) => number
  all: <Row>(sql: string, ...values: Value[]) => Row[]
  close: () => void
}

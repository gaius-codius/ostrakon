// ULIDs: 48-bit millisecond time + 80 random bits, Crockford base32, 26 characters.
// Sortable by creation time and unique across machines without coordination.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

const encodeTime = (ms: number) => {
  let out = ''
  let rest = Math.floor(ms)
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[rest % 32] + out
    rest = Math.floor(rest / 32)
  }
  return out
}

const randomPart = (random: (n: number) => Uint8Array) => Array.from(random(16), byte => ALPHABET[byte % 32]).join('')

// Within one millisecond, increment the random part so ids stay strictly increasing.
const increment = (part: string) => {
  const chars = part.split('')
  for (let i = chars.length - 1; i >= 0; i--) {
    const next = ALPHABET.indexOf(chars[i] ?? '0') + 1
    if (next < 32) {
      chars[i] = ALPHABET[next] ?? '0'
      return chars.join('')
    }
    chars[i] = '0'
  }
  throw new Error('ulid: random part overflowed within one millisecond')
}

const cryptoRandom = (n: number) => crypto.getRandomValues(new Uint8Array(n))

let lastTime = -1
let lastRandom = ''

export const ulid = (now: number, random: (n: number) => Uint8Array = cryptoRandom) => {
  if (now === lastTime) {
    lastRandom = increment(lastRandom)
  } else {
    lastTime = now
    lastRandom = randomPart(random)
  }
  return encodeTime(now) + lastRandom
}

// The same ULID for the same time and seed on every machine (cyrb53 of the seed, twice, for its
// 80 bits): a note made in two places from one thing is one note (store.ts keepAsNew).
export const ulidOf = (ms: number, seed: string) => {
  const bits = (salt: number) => {
    let h1 = 0xdeadbeef ^ salt
    let h2 = 0x41c6ce57 ^ salt
    for (let i = 0; i < seed.length; i++) {
      const c = seed.charCodeAt(i)
      h1 = Math.imul(h1 ^ c, 2654435761)
      h2 = Math.imul(h2 ^ c, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return [h1 >>> 0, h2 >>> 0]
  }
  const words = [...bits(1), ...bits(2)]
  // 16 characters of 5 bits from the four 32-bit words.
  const chars = Array.from({ length: 16 }, (_, i) => ALPHABET[((words[i % 4] ?? 0) >>> ((Math.floor(i / 4) * 5) % 28)) & 31])
  return encodeTime(Math.max(0, ms)) + chars.join('')
}

export const ulidTime = (id: string) =>
  id
    .slice(0, 10)
    .split('')
    .reduce((ms, char) => ms * 32 + ALPHABET.indexOf(char), 0)

export const isUlid = (id: string) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)

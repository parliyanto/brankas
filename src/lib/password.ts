const LOWER = 'abcdefghijkmnopqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const NUM = '23456789'
const SYMBOL = '!@#$%^&*-_=+?'

export type GeneratorOptions = {
  length: number
  lower: boolean
  upper: boolean
  numbers: boolean
  symbols: boolean
}

export function generatePassword(options: GeneratorOptions): string {
  const pools = [
    options.lower ? LOWER : '',
    options.upper ? UPPER : '',
    options.numbers ? NUM : '',
    options.symbols ? SYMBOL : '',
  ].filter(Boolean)
  if (pools.length === 0) return ''
  const all = pools.join('')
  const values = crypto.getRandomValues(new Uint32Array(options.length))
  const chars = pools.map((pool, index) => pool[values[index]! % pool.length])
  for (let i = pools.length; i < options.length; i += 1) {
    chars.push(all[values[i]! % all.length]!)
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = values[i % values.length]! % (i + 1)
    const swap = chars[i]
    chars[i] = chars[j]!
    chars[j] = swap!
  }
  return chars.join('')
}

export function strengthScore(password: string): number {
  let score = 0
  if (password.length >= 8) score += 1
  if (password.length >= 12) score += 1
  if (password.length >= 16) score += 1
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1
  if (/\d/.test(password)) score += 1
  if (/[^A-Za-z0-9]/.test(password)) score += 1
  return score
}

export function strengthLabel(score: number): string {
  if (score <= 2) return 'Lemah'
  if (score <= 4) return 'Cukup'
  return 'Kuat'
}

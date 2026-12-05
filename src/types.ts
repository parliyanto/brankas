export type Profile = {
  sub: string
  email: string
  name: string
  picture: string
}

export type Category = 'Umum' | 'Kerja' | 'Keuangan' | 'Sosial' | 'Belanja'

export const CATEGORIES: Category[] = ['Umum', 'Kerja', 'Keuangan', 'Sosial', 'Belanja']

export type Entry = {
  id: string
  title: string
  username: string
  password: string
  url: string
  notes: string
  category: Category
  updatedAt: number
}

export type VaultRecord = {
  sub: string
  salt: string
  verifier: string
  blob: string
  updatedAt: number
}

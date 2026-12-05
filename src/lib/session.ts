import type { User } from 'firebase/auth'
import type { Profile } from '../types'

export function profileFromUser(user: User): Profile | null {
  if (!user.uid || !user.email) return null
  return {
    sub: user.uid,
    email: user.email,
    name: user.displayName || user.email,
    picture: user.photoURL || '',
  }
}

import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'

export type FirebaseConfig = {
  apiKey: string
  authDomain: string
  projectId: string
  appId: string
}

const STORAGE_KEY = 'brankas.firebase'

let app: FirebaseApp | null = null
let activeKey = ''

function configFromEnv(): FirebaseConfig | null {
  const fromEnv = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
    appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
  }
  if (fromEnv.apiKey && fromEnv.authDomain && fromEnv.projectId && fromEnv.appId) return fromEnv
  return null
}

export function loadFirebaseConfig(): FirebaseConfig | null {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      const saved = parseFirebaseConfig(raw)
      if (saved) return saved
    } catch {
      // The saved value is not a config object.
    }
  }
  return configFromEnv()
}

export function saveFirebaseConfig(config: FirebaseConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
}

function readField(raw: string, name: string): string {
  const match = raw.match(new RegExp(name + '\\s*:\\s*[\'"]([^\'"]+)[\'"]'))
  return match?.[1]?.trim() ?? ''
}

export function parseFirebaseConfig(raw: string): FirebaseConfig | null {
  const apiKey = readField(raw, 'apiKey')
  const authDomain = readField(raw, 'authDomain')
  const projectId = readField(raw, 'projectId')
  const appId = readField(raw, 'appId')
  if (!apiKey || !authDomain || !projectId || !appId) return null
  return { apiKey, authDomain, projectId, appId }
}

export async function getFirebaseAuth(config: FirebaseConfig): Promise<Auth> {
  const key = `${config.projectId}:${config.appId}`
  if (!app || activeKey !== key) {
    if (app) await deleteApp(app)
    app = initializeApp(config)
    activeKey = key
  }
  return getAuth(app)
}

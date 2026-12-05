import { useEffect, useMemo, useRef, useState } from 'react'
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut as firebaseSignOut } from 'firebase/auth'
import {
  VERIFIER,
  decodeSalt,
  decryptString,
  deriveKey,
  encodeSalt,
  encryptString,
  randomSalt,
} from './lib/crypto'
import { readVault, writeVault } from './lib/db'
import {
  getFirebaseAuth,
  loadFirebaseConfig,
  parseFirebaseConfig,
  saveFirebaseConfig,
  type FirebaseConfig,
} from './lib/firebase'
import { generatePassword, strengthLabel, strengthScore, type GeneratorOptions } from './lib/password'
import { profileFromUser } from './lib/session'
import { CATEGORIES, type Category, type Entry, type Profile, type VaultRecord } from './types'

type Phase = 'loading' | 'signedOut' | 'setup' | 'locked' | 'ready'
type Tab = 'vault' | 'generate' | 'settings'

const LOCK_KEY = 'brankas.autolock'

export function App() {
  const [config, setConfig] = useState(loadFirebaseConfig)
  if (!config) return <FirebaseSetup onSave={(value) => { saveFirebaseConfig(value); setConfig(value) }} />
  return <VaultApp config={config} />
}

function VaultApp({ config }: { config: FirebaseConfig }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [tab, setTab] = useState<Tab>('vault')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category | 'Semua'>('Semua')
  const [editor, setEditor] = useState<{ entry: Entry; isNew: boolean } | null>(null)
  const [selected, setSelected] = useState<Entry | null>(null)
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const keyRef = useRef<CryptoKey | null>(null)
  const recordRef = useRef<VaultRecord | null>(null)
  const seen = useRef(Date.now())

  useEffect(() => {
    const opened = { current: '' }
    let active = true
    let stop: () => void = () => undefined
    void getFirebaseAuth(config).then((auth) => {
      if (!active) return
      stop = onAuthStateChanged(auth, (user) => {
        const next = user ? profileFromUser(user) : null
        if (!next) {
          opened.current = ''
          setProfile(null)
          setPhase('signedOut')
          return
        }
        setProfile(next)
        if (opened.current === next.sub) return
        opened.current = next.sub
        void openProfile(next)
      })
    })
    return () => {
      active = false
      stop()
    }
  }, [config])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 2200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const mark = () => { seen.current = Date.now() }
    window.addEventListener('pointerdown', mark)
    const timer = window.setInterval(() => {
      const minutes = Number(localStorage.getItem(LOCK_KEY) || '5')
      if (phase === 'ready' && Date.now() - seen.current > minutes * 60_000) lock()
    }, 5000)
    return () => {
      window.removeEventListener('pointerdown', mark)
      window.clearInterval(timer)
    }
  }, [phase])

  async function openProfile(next: Profile) {
    const record = await readVault(next.sub)
    recordRef.current = record
    setPhase(record ? 'locked' : 'setup')
  }

  async function signIn() {
    setError('')
    setBusy(true)
    try {
      const auth = await getFirebaseAuth(config)
      const provider = new GoogleAuthProvider()
      provider.setCustomParameters({ prompt: 'select_account' })
      try {
        await signInWithPopup(auth, provider)
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
          await signInWithRedirect(auth, provider)
          return
        }
        if (code === 'auth/unauthorized-domain') {
          setError('Buka lewat http://localhost:4173. Firebase menolak alamat 127.0.0.1.')
          return
        }
        if (code === 'auth/api-key-not-valid') {
          localStorage.removeItem('brankas.firebase')
          setError('Kunci Firebase tidak valid. Muat ulang halaman, lalu tempel ulang firebaseConfig.')
          return
        }
        setError(code ? `Login Google gagal (${code}).` : 'Login Google gagal.')
      }
    } finally {
      setBusy(false)
    }
  }

  async function createVault(password: string) {
    if (!profile) return
    setBusy(true)
    setError('')
    try {
      const salt = randomSalt()
      const key = await deriveKey(password, salt)
      const record: VaultRecord = {
        sub: profile.sub,
        salt: encodeSalt(salt),
        verifier: await encryptString(key, VERIFIER),
        blob: await encryptString(key, '[]'),
        updatedAt: Date.now(),
      }
      await writeVault(record)
      recordRef.current = record
      keyRef.current = key
      setEntries([])
      setPhase('ready')
    } catch {
      setError('Brankas belum bisa dibuat. Coba lagi.')
    } finally {
      setBusy(false)
    }
  }

  async function unlock(password: string) {
    const record = recordRef.current
    if (!record) return
    setBusy(true)
    setError('')
    try {
      const key = await deriveKey(password, decodeSalt(record.salt))
      const verifier = await decryptString(key, record.verifier)
      if (verifier !== VERIFIER) throw new Error('Sandi tidak cocok.')
      const parsed = JSON.parse(await decryptString(key, record.blob)) as Entry[]
      keyRef.current = key
      setEntries(parsed)
      setPhase('ready')
      seen.current = Date.now()
    } catch {
      setError('Kata sandi utama tidak cocok.')
    } finally {
      setBusy(false)
    }
  }

  function lock() {
    keyRef.current = null
    setEntries([])
    setSelected(null)
    setEditor(null)
    setPhase('locked')
  }

  async function signOut() {
    keyRef.current = null
    setProfile(null)
    setEntries([])
    recordRef.current = null
    setPhase('signedOut')
    const auth = await getFirebaseAuth(config)
    await firebaseSignOut(auth)
  }

  async function persist(next: Entry[]) {
    const key = keyRef.current
    const record = recordRef.current
    if (!key || !record) return
    const updated: VaultRecord = {
      ...record,
      blob: await encryptString(key, JSON.stringify(next)),
      updatedAt: Date.now(),
    }
    await writeVault(updated)
    recordRef.current = updated
    setEntries(next)
  }

  async function saveEntry(entry: Entry) {
    const next = entries.some((item) => item.id === entry.id)
      ? entries.map((item) => (item.id === entry.id ? entry : item))
      : [entry, ...entries]
    await persist(next)
    setEditor(null)
    setSelected(entry)
    setToast('Tersimpan di perangkat ini')
  }

  async function removeEntry(id: string) {
    await persist(entries.filter((item) => item.id !== id))
    setSelected(null)
    setToast('Entri dihapus')
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter((entry) => {
      const categoryOk = category === 'Semua' || entry.category === category
      const haystack = `${entry.title} ${entry.username} ${entry.url}`.toLowerCase()
      return categoryOk && (!q || haystack.includes(q))
    })
  }, [entries, query, category])

  if (phase === 'loading') return <div className="app-loading">Membuka brankas…</div>
  if (phase === 'signedOut') return <Login busy={busy} error={error} onSignIn={() => void signIn()} />
  if (phase === 'setup' || phase === 'locked') {
    return (
      <Gate
        mode={phase}
        email={profile?.email || ''}
        busy={busy}
        error={error}
        onSubmit={phase === 'setup' ? createVault : unlock}
        onSignOut={signOut}
      />
    )
  }

  return (
    <div className="shell">
      <header className="top">
        <div className="who">
          {profile?.picture ? <img className="avatar" src={profile.picture} alt="" /> : <div className="letter">{profile?.name.slice(0, 1)}</div>}
          <div>
            <strong>{profile?.name}</strong>
            <small>{entries.length} sandi tersimpan</small>
          </div>
        </div>
        <button className="icon-btn" onClick={lock} aria-label="Kunci brankas">Kunci</button>
      </header>
      <main className="content">
        {tab === 'vault' && (
          <VaultList
            entries={visible}
            query={query}
            category={category}
            onQuery={setQuery}
            onCategory={setCategory}
            onOpen={setSelected}
          />
        )}
        {tab === 'generate' && <Generator onUse={(password) => { setEditor({ entry: blankEntry(password), isNew: true }); setTab('vault') }} notify={setToast} />}
        {tab === 'settings' && (
          <Settings
            email={profile?.email || ''}
            projectId={config.projectId}
            onExport={() => exportVault(recordRef.current)}
            onImport={(file) => importVault(file, profile!.sub, recordRef.current, setToast)}
            onSignOut={signOut}
            notify={setToast}
          />
        )}
      </main>
      {tab === 'vault' && <button className="fab" onClick={() => setEditor({ entry: blankEntry(), isNew: true })} aria-label="Tambah sandi">+</button>}
      <nav className="nav">
        <NavButton id="vault" tab={tab} setTab={setTab} label="Brankas" />
        <NavButton id="generate" tab={tab} setTab={setTab} label="Buat sandi" />
        <NavButton id="settings" tab={tab} setTab={setTab} label="Pengaturan" />
      </nav>
      {editor && (
        <EntryForm entry={editor.entry} isNew={editor.isNew} onClose={() => setEditor(null)} onSave={saveEntry} />
      )}
      {selected && !editor && (
        <EntryDetail
          entry={selected}
          onClose={() => setSelected(null)}
          onEdit={() => setEditor({ entry: selected, isNew: false })}
          onDelete={() => removeEntry(selected.id)}
          notify={setToast}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function NavButton({ id, tab, setTab, label }: { id: Tab; tab: Tab; setTab: (tab: Tab) => void; label: string }) {
  return <button className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>
}

function Brand() {
  return (
    <div className="brand">
      <div className="mark" aria-hidden="true"><span /></div>
      Brankas
    </div>
  )
}

function FirebaseSetup({ onSave }: { onSave: (config: FirebaseConfig) => void }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  return (
    <section className="auth">
      <div className="auth-copy">
        <Brand />
        <h1>Satu brankas untuk semua sandi.</h1>
        <p className="lede">Login Google lewat Firebase, paket Spark yang gratis. Isi brankas tetap terkunci di perangkat ini.</p>
      </div>
      <form
        className="panel"
        onSubmit={(event) => {
          event.preventDefault()
          const config = parseFirebaseConfig(value)
          if (!config) {
            setError('Config belum lengkap. Salin objek firebaseConfig dari Firebase.')
            return
          }
          onSave(config)
        }}
      >
        <h2>Sambungkan Firebase</h2>
        <p className="hint">Dari Firebase: Project settings, lalu Your apps. Salin objek firebaseConfig ke sini.</p>
        {error && <p className="error">{error}</p>}
        <label>
          Firebase config
          <textarea value={value} onChange={(event) => setValue(event.target.value)} placeholder={'{\n  apiKey: "...",\n  authDomain: "...",\n  projectId: "...",\n  appId: "..."\n}'} required />
        </label>
        <button className="btn full" type="submit">Lanjutkan</button>
      </form>
    </section>
  )
}

function Login({ busy, error, onSignIn }: { busy: boolean; error: string; onSignIn: () => void }) {
  return (
    <section className="auth">
      <div className="auth-copy">
        <Brand />
        <h1>Semua sandi, satu brankas.</h1>
        <p className="lede">Masuk dengan akun Google, lalu buka brankas memakai kata sandi yang hanya kamu yang tahu.</p>
      </div>
      <div className="panel">
        <h2>Masuk</h2>
        <p className="hint">Google hanya mengenali akunmu lewat Firebase. Sandi yang disimpan tidak dikirim ke server.</p>
        {error && <p className="error">{error}</p>}
        <button className="btn full" type="button" disabled={busy} onClick={onSignIn}>
          {busy ? 'Membuka Google…' : 'Lanjutkan dengan Google'}
        </button>
      </div>
    </section>
  )
}

function Gate({
  mode, email, busy, error, onSubmit, onSignOut,
}: {
  mode: 'setup' | 'locked'
  email: string
  busy: boolean
  error: string
  onSubmit: (password: string) => Promise<void>
  onSignOut: () => void
}) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [localError, setLocalError] = useState('')
  const score = strengthScore(password)
  const tone = score <= 2 ? 'weak' : score <= 4 ? 'ok' : 'strong'

  return (
    <section className="gate">
      <div className="gate-copy">
        <Brand />
        <h1>{mode === 'setup' ? 'Buat kunci utamanya.' : 'Brankas terkunci.'}</h1>
        <p className="lede">{email}</p>
      </div>
      <form
        className="panel"
        onSubmit={(event) => {
          event.preventDefault()
          if (mode === 'setup' && password !== confirm) {
            setLocalError('Konfirmasi kata sandi belum sama.')
            return
          }
          if (mode === 'setup' && password.length < 10) {
            setLocalError('Gunakan minimal 10 karakter.')
            return
          }
          setLocalError('')
          void onSubmit(password)
        }}
      >
        <h2>{mode === 'setup' ? 'Kata sandi utama' : 'Buka brankas'}</h2>
        <p className="hint">
          {mode === 'setup'
            ? 'Kalau kata sandi ini lupa, isi brankas tidak bisa dipulihkan. Tidak ada reset.'
            : 'Masukkan kata sandi utama untuk membuka data di perangkat ini.'}
        </p>
        {(localError || error) && <p className="error">{localError || error}</p>}
        <label>
          Kata sandi utama
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} required />
        </label>
        {mode === 'setup' && (
          <>
            <div className="meter" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5].map((index) => <i key={index} className={index < score ? `on ${tone}` : ''} />)}
            </div>
            <div className="strength">{password ? strengthLabel(score) : ' '}</div>
            <label>
              Ulangi kata sandi
              <input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" required />
            </label>
          </>
        )}
        <button className="btn full" disabled={busy} type="submit">{busy ? 'Memproses…' : mode === 'setup' ? 'Buat brankas' : 'Buka'}</button>
        <p className="fine"><button type="button" className="linkish" onClick={onSignOut}>Ganti akun Google</button></p>
      </form>
    </section>
  )
}

function VaultList({
  entries, query, category, onQuery, onCategory, onOpen,
}: {
  entries: Entry[]
  query: string
  category: Category | 'Semua'
  onQuery: (value: string) => void
  onCategory: (value: Category | 'Semua') => void
  onOpen: (entry: Entry) => void
}) {
  return (
    <>
      <div className="search">
        <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Cari nama, akun, atau situs" aria-label="Cari sandi" />
      </div>
      <div className="chips">
        {(['Semua', ...CATEGORIES] as const).map((item) => (
          <button key={item} className={category === item ? 'chip active' : 'chip'} onClick={() => onCategory(item)}>{item}</button>
        ))}
      </div>
      {entries.length === 0 ? (
        <div className="empty">
          <strong>Masih kosong</strong>
          Tambah sandi pertama, atau buat sandi acak dari tab sebelah.
        </div>
      ) : (
        <div className="list">
          {entries.map((entry) => (
            <button key={entry.id} className="card" onClick={() => onOpen(entry)}>
              <div className="letter">{entry.title.slice(0, 1).toUpperCase()}</div>
              <div>
                <b>{entry.title}</b>
                <span>{entry.username || entry.url || 'Tanpa akun'}</span>
              </div>
              <em className="tag">{entry.category}</em>
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function EntryForm({ entry, isNew, onClose, onSave }: { entry: Entry; isNew: boolean; onClose: () => void; onSave: (entry: Entry) => Promise<void> }) {
  const [draft, setDraft] = useState<Entry>(entry)
  const [busy, setBusy] = useState(false)
  function set<K extends keyof Entry>(key: K, value: Entry[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form
        className="sheet"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          void onSave({ ...draft, title: draft.title.trim(), updatedAt: Date.now() }).finally(() => setBusy(false))
        }}
      >
        <header>
          <h3>{isNew ? 'Sandi baru' : 'Ubah sandi'}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Tutup">×</button>
        </header>
        <label>Nama<input value={draft.title} onChange={(event) => set('title', event.target.value)} required /></label>
        <label>Akun<input value={draft.username} onChange={(event) => set('username', event.target.value)} autoComplete="off" /></label>
        <label>
          Sandi
          <input value={draft.password} onChange={(event) => set('password', event.target.value)} autoComplete="off" required />
        </label>
        <button
          type="button"
          className="btn secondary"
          onClick={() => set('password', generatePassword({ length: 20, lower: true, upper: true, numbers: true, symbols: true }))}
        >
          Buat sandi acak
        </button>
        <label>Situs<input value={draft.url} onChange={(event) => set('url', event.target.value)} placeholder="https://" inputMode="url" /></label>
        <label>
          Kategori
          <select value={draft.category} onChange={(event) => set('category', event.target.value as Category)}>
            {CATEGORIES.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        <label>Catatan<textarea value={draft.notes} onChange={(event) => set('notes', event.target.value)} /></label>
        <button className="btn full" disabled={busy} type="submit">{busy ? 'Menyimpan…' : 'Simpan'}</button>
      </form>
    </div>
  )
}

function EntryDetail({
  entry, onClose, onEdit, onDelete, notify,
}: {
  entry: Entry
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
  notify: (message: string) => void
}) {
  const [shown, setShown] = useState(false)
  async function copy(value: string, label: string) {
    await navigator.clipboard.writeText(value)
    notify(`${label} disalin`)
    window.setTimeout(() => navigator.clipboard.writeText('').catch(() => undefined), 20_000)
  }
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>{entry.title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Tutup">×</button>
        </header>
        <p className="hint">{entry.username || 'Tanpa nama akun'}</p>
        <div className="secret">{shown ? entry.password : '•'.repeat(Math.min(entry.password.length, 16))}</div>
        <div className="actions">
          <button className="btn" onClick={() => copy(entry.password, 'Sandi')}>Salin sandi</button>
          <button className="btn secondary" onClick={() => setShown((value) => !value)}>{shown ? 'Sembunyikan' : 'Lihat'}</button>
          {entry.username && <button className="btn secondary" onClick={() => copy(entry.username, 'Akun')}>Salin akun</button>}
        </div>
        {entry.url && <p><a href={entry.url} target="_blank" rel="noreferrer">{entry.url}</a></p>}
        {entry.notes && <p className="fine">{entry.notes}</p>}
        <div className="actions">
          <button className="btn secondary" onClick={onEdit}>Ubah</button>
          <button className="btn danger" onClick={() => { if (window.confirm('Hapus sandi ini dari brankas?')) onDelete() }}>Hapus</button>
        </div>
      </div>
    </div>
  )
}

function Generator({ onUse, notify }: { onUse: (password: string) => void; notify: (message: string) => void }) {
  const [options, setOptions] = useState<GeneratorOptions>({ length: 20, lower: true, upper: true, numbers: true, symbols: true })
  const [password, setPassword] = useState(() => generatePassword({ length: 20, lower: true, upper: true, numbers: true, symbols: true }))
  function refresh(next = options) {
    setPassword(generatePassword(next))
  }
  return (
    <section className="gen">
      <h2>Buat sandi</h2>
      <p className="gen-pass">{password}</p>
      <label>
        Panjang: {options.length}
        <input type="range" min={10} max={48} value={options.length} onChange={(event) => {
          const next = { ...options, length: Number(event.target.value) }
          setOptions(next)
          refresh(next)
        }} />
      </label>
      <div className="checks">
        <Toggle label="Huruf kecil" checked={options.lower} onChange={(lower) => { const next = { ...options, lower }; setOptions(next); refresh(next) }} />
        <Toggle label="Huruf besar" checked={options.upper} onChange={(upper) => { const next = { ...options, upper }; setOptions(next); refresh(next) }} />
        <Toggle label="Angka" checked={options.numbers} onChange={(numbers) => { const next = { ...options, numbers }; setOptions(next); refresh(next) }} />
        <Toggle label="Simbol" checked={options.symbols} onChange={(symbols) => { const next = { ...options, symbols }; setOptions(next); refresh(next) }} />
      </div>
      <div className="actions">
        <button className="btn" onClick={() => refresh()}>Acak lagi</button>
        <button className="btn secondary" onClick={() => { void navigator.clipboard.writeText(password); notify('Sandi disalin') }}>Salin</button>
        <button className="btn secondary" onClick={() => onUse(password)}>Simpan ke brankas</button>
      </div>
    </section>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  )
}

function Settings({
  email, projectId, onExport, onImport, onSignOut, notify,
}: {
  email: string
  projectId: string
  onExport: () => void
  onImport: (file: File) => void
  onSignOut: () => void
  notify: (message: string) => void
}) {
  const [minutes, setMinutes] = useState(localStorage.getItem(LOCK_KEY) || '5')
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <div className="settings">
      <section className="setting">
        <h2>Akun</h2>
        <p>{email}. Keluar akan mengunci brankas dan melepas sesi Google di aplikasi ini.</p>
        <div className="actions"><button className="btn secondary" onClick={onSignOut}>Keluar</button></div>
      </section>
      <section className="setting">
        <h2>Kunci otomatis</h2>
        <p>Brankas terkunci lagi setelah tidak dipakai.</p>
        <label>
          Menit
          <select value={minutes} onChange={(event) => { setMinutes(event.target.value); localStorage.setItem(LOCK_KEY, event.target.value); notify('Pengaturan disimpan') }}>
            <option value="1">1</option>
            <option value="5">5</option>
            <option value="15">15</option>
            <option value="30">30</option>
          </select>
        </label>
      </section>
      <section className="setting">
        <h2>Cadangan</h2>
        <p>File cadangan tetap terenkripsi. Untuk membukanya tetap perlu kata sandi utama dan akun Google yang sama.</p>
        <div className="actions">
          <button className="btn" onClick={onExport}>Unduh cadangan</button>
          <button className="btn secondary" onClick={() => fileRef.current?.click()}>Pulihkan</button>
          <input ref={fileRef} hidden type="file" accept="application/json" onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) onImport(file)
            event.target.value = ''
          }} />
        </div>
      </section>
      <section className="setting">
        <InstallCard notify={notify} />
      </section>
      <section className="setting">
        <h2>Firebase</h2>
        <p>Login Google memakai proyek {projectId}.</p>
      </section>
    </div>
  )
}

function InstallCard({ notify }: { notify: (message: string) => void }) {
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [installed, setInstalled] = useState(false)
  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault()
      setPrompt(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => setInstalled(true)
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])
  return (
    <>
      <h2>Pasang di ponsel</h2>
      <p>Buka menu browser lalu pilih Tambahkan ke layar utama, atau pasang langsung kalau browser menawarkannya. Di iPhone: Bagikan, lalu Tambahkan ke Layar Utama.</p>
      {installed ? <p>Brankas sudah terpasang.</p> : prompt && (
        <button className="btn" onClick={() => { void prompt.prompt().then(() => notify('Cek dialog pemasangan')) }}>Pasang aplikasi</button>
      )}
    </>
  )
}

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void> }

function blankEntry(password = ''): Entry {
  return {
    id: crypto.randomUUID(),
    title: '',
    username: '',
    password,
    url: '',
    notes: '',
    category: 'Umum',
    updatedAt: Date.now(),
  }
}

function exportVault(record: VaultRecord | null) {
  if (!record) return
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'brankas-cadangan.json'
  link.click()
  URL.revokeObjectURL(url)
}

async function importVault(
  file: File,
  sub: string,
  current: VaultRecord | null,
  notify: (message: string) => void,
) {
  try {
    const parsed = JSON.parse(await file.text()) as VaultRecord
    if (parsed.sub !== sub || !parsed.salt || !parsed.verifier || !parsed.blob) {
      notify('Cadangan tidak cocok dengan akun ini')
      return
    }
    if (current && !window.confirm('Cadangan akan mengganti brankas di perangkat ini. Lanjutkan?')) return
    await writeVault(parsed)
    notify('Cadangan dipulihkan. Buka ulang brankas.')
    window.setTimeout(() => window.location.reload(), 700)
  } catch {
    notify('File cadangan tidak bisa dibaca')
  }
}

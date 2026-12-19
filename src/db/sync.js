/** Firebase (Auth + Cloud Firestore) team sync. The app runs offline from IndexedDB and syncs via Firebase. */
import { BUILTIN_FIREBASE } from '../data/firebase-config.js'

let fbCache = null
let joinInFlight = null
let authWatchUnsub = null

export function isConfigured(settings) {
  const projectId = settings?.firebaseProjectId || BUILTIN_FIREBASE.projectId
  const apiKey = settings?.firebaseApiKey || BUILTIN_FIREBASE.apiKey
  return !!(projectId && apiKey)
}

function getFirebaseConfig(settings) {
  return {
    apiKey: settings?.firebaseApiKey || BUILTIN_FIREBASE.apiKey,
    authDomain: settings?.firebaseAuthDomain || BUILTIN_FIREBASE.authDomain,
    projectId: settings?.firebaseProjectId || BUILTIN_FIREBASE.projectId,
    storageBucket: settings?.firebaseStorageBucket || BUILTIN_FIREBASE.storageBucket,
    messagingSenderId: settings?.firebaseMessagingSenderId || BUILTIN_FIREBASE.messagingSenderId,
    appId: settings?.firebaseAppId || BUILTIN_FIREBASE.appId
  }
}

function resolveTeamId(settings) {
  return settings?.teamId || BUILTIN_FIREBASE.teamId || 'cupc-mississauga'
}

async function getFirebase(settings) {
  if (!isConfigured(settings)) return null
  if (typeof window !== 'undefined' && window.__CUPC_SYNC_MOCK__) {
    return window.__CUPC_SYNC_MOCK__
  }
  const cfg = getFirebaseConfig(settings)
  if (fbCache && fbCache.projectId === cfg.projectId && fbCache.apiKey === cfg.apiKey) {
    return fbCache
  }
  const [appMod, authMod, fsMod] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore')
  ])
  const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(cfg)
  const auth = authMod.getAuth(app)
  const db = fsMod.getFirestore(app)
  fbCache = {
    projectId: cfg.projectId,
    apiKey: cfg.apiKey,
    app,
    auth,
    db,
    authMod,
    fsMod
  }
  return fbCache
}

function toSession(user) {
  if (!user) return null
  return {
    user: {
      id: user.uid,
      email: user.email || '',
      is_anonymous: !!user.isAnonymous
    }
  }
}

export function isAuthCallbackUrl(url = (typeof location !== 'undefined' ? location.href : '')) {
  try {
    const u = new URL(url, 'https://example.invalid')
    const blob = `${u.hash || ''}?${u.search || ''}`
    return /access_token=|refresh_token=|type=magiclink|type=signup|error_description=|oobCode=|mode=signIn/.test(blob) || u.searchParams.has('code')
  } catch {
    return false
  }
}

export function formatSyncError(err) {
  const code = String(err?.code || '').toLowerCase()
  const msg = String(err?.message || err?.error_description || err || '')
  const lower = `${code} ${msg}`.toLowerCase()
  if (code === 'not_signed_in' || /not_signed_in|auth session missing|not signed in|unauthenticated|user-token-expired|invalid-user-token|jwt expired|invalid jwt/.test(lower)) {
    return 'needSignIn'
  }
  if (/operation-not-allowed|admin-restricted-operation|anonymous sign-ins? (are )?disabled|anonymous provider/.test(lower)) {
    return 'anonSignInOff'
  }
  if (/unknown join code/.test(lower)) return 'unknownJoinCode'
  if (/unknown editor code/.test(lower)) return 'unknownEditorCode'
  if (/unknown or expired invite|invalid invite/.test(lower)) return 'inviteInvalid'
  if (/only a team admin|cannot remove|cannot be removed|cannot be changed|cannot change your own role|join a team first/.test(lower)) {
    return 'adminOnly'
  }
  if (/permission-denied|permission denied|42501|not authorized|unauthorized|401|403/.test(lower)) {
    return 'needSignIn'
  }
  if (/unavailable|network-request-failed|failed to fetch|network|load failed|offline|timeout/.test(lower)) {
    return 'syncNetwork'
  }
  return 'joinFailed'
}

export async function getSession(settings) {
  const fb = await getFirebase(settings)
  if (!fb) return null
  if (fb.mock) return fb.getSession()
  if (fb.auth.currentUser) return toSession(fb.auth.currentUser)
  return await ensureSession(settings, { timeoutMs: 800 })
}

export async function ensureSession(settings, { timeoutMs = 1500 } = {}) {
  const fb = await getFirebase(settings)
  if (!fb) return null
  if (fb.mock) return fb.getSession()
  if (fb.auth.currentUser) return toSession(fb.auth.currentUser)
  return await new Promise((resolve) => {
    let done = false
    const finish = (user) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { unsub?.() } catch { /* ignore */ }
      resolve(toSession(user))
    }
    const unsub = fb.authMod.onAuthStateChanged(fb.auth, (user) => {
      finish(user || null)
    })
    const timer = setTimeout(() => finish(fb.auth.currentUser || null), timeoutMs)
  })
}

export function watchAuth(settings, handler) {
  const start = async () => {
    const fb = await getFirebase(settings)
    if (!fb) return () => {}
    if (fb.mock) return fb.watchAuth ? fb.watchAuth(handler) : () => {}
    if (authWatchUnsub) {
      try { authWatchUnsub() } catch { /* ignore */ }
      authWatchUnsub = null
    }
    let lastUid = fb.auth.currentUser?.uid || ''
    authWatchUnsub = fb.authMod.onAuthStateChanged(fb.auth, (user) => {
      const uid = user?.uid || ''
      if (uid && uid !== lastUid) {
        lastUid = uid
        handler('SIGNED_IN', toSession(user))
      } else if (!uid && lastUid) {
        lastUid = ''
        handler('SIGNED_OUT', null)
      }
    })
    return () => { try { authWatchUnsub?.() } catch { /* ignore */ } }
  }
  return start()
}

export async function signOut(settings) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.signOut?.()
  await fb.authMod.signOut(fb.auth)
}

function alreadyMemberPayload(memberData, teamId, session, teamData = null) {
  const role = memberData?.role || 'member'
  return {
    alreadyMember: true,
    team_id: teamId,
    role,
    can_edit: !!(memberData?.canEdit || role === 'admin'),
    viewers_can_build_services: teamData?.viewersCanBuildServices ?? true,
    team_name: teamData?.name || BUILTIN_FIREBASE.teamName || 'CUPC Mississauga Worship',
    session
  }
}

export async function joinTeam(settings, joinCode, displayName) {
  if (joinInFlight) return joinInFlight
  joinInFlight = (async () => {
    const fb = await getFirebase(settings)
    if (!fb) throw new Error('Firebase is not configured')
    if (fb.mock) return fb.joinTeam(settings, joinCode, displayName)

    const { auth, db, authMod, fsMod } = fb
    let user = auth.currentUser
    if (!user) {
      const existing = await ensureSession(settings, { timeoutMs: 800 })
      if (existing) user = auth.currentUser
    }
    if (!user) {
      const cred = await authMod.signInAnonymously(auth)
      user = cred.user
    }
    if (!user) {
      const err = new Error('not_signed_in')
      err.code = 'not_signed_in'
      throw err
    }

    const session = toSession(user)
    const teamId = resolveTeamId(settings)
    const code = String(joinCode || '').trim()
    const upperCode = code.toUpperCase()
    const currentCode = String(settings?.joinCode || BUILTIN_FIREBASE.joinCode || 'CUPC-ALABANZA').trim()
    const isUpgradeCode = !!upperCode && (upperCode !== currentCode.toUpperCase() || upperCode === 'CUPC-LEADER')

    const memberRef = fsMod.doc(db, 'teams', teamId, 'members', user.uid)
    const teamRef = fsMod.doc(db, 'teams', teamId)
    const claimRef = fsMod.doc(db, 'teams', teamId, 'claims', user.uid)

    let existingSnap = null
    try {
      existingSnap = await fsMod.getDoc(memberRef)
    } catch {
      existingSnap = null
    }

    if (existingSnap?.exists() && !isUpgradeCode) {
      let teamData = null
      try {
        const ts = await fsMod.getDoc(teamRef)
        if (ts.exists()) teamData = ts.data()
      } catch { /* ignore */ }
      return alreadyMemberPayload(existingSnap.data(), teamId, session, teamData)
    }

    if (!upperCode) throw new Error('Unknown join code')

    const isAdminAttempt = upperCode === 'CUPC-LEADER'
    const targetRole = isAdminAttempt ? 'admin' : 'member'
    const targetCanEdit = isAdminAttempt
    const now = new Date().toISOString()
    const cleanName = String(displayName || '').trim()

    const batch = fsMod.writeBatch(db)
    batch.set(claimRef, { code: upperCode, ts: now })

    if (existingSnap?.exists()) {
      const prev = existingSnap.data()
      batch.update(memberRef, {
        displayName: cleanName || prev.displayName || '',
        role: targetRole,
        canEdit: targetCanEdit,
        loggedIn: true,
        lastSeenAt: now
      })
    } else {
      batch.set(memberRef, {
        displayName: cleanName,
        role: targetRole,
        canEdit: targetCanEdit,
        loggedIn: true,
        lastSeenAt: now,
        joinedAt: now,
        protected: false
      })
    }

    try {
      await batch.commit()
    } catch (e) {
      const errCode = String(e?.code || '').toLowerCase()
      if (errCode.includes('permission-denied')) {
        throw new Error('Unknown join code')
      }
      throw e
    }

    // Remove the temporary claim doc after atomic rules verification.
    fsMod.deleteDoc(claimRef).catch(() => {})

    let viewersCanBuild = true
    try {
      const teamSnap = await fsMod.getDoc(teamRef)
      if (teamSnap.exists() && teamSnap.data().viewersCanBuildServices != null) {
        viewersCanBuild = !!teamSnap.data().viewersCanBuildServices
      }
    } catch { /* ignore */ }

    return {
      team_id: teamId,
      role: targetRole,
      can_edit: targetCanEdit,
      viewers_can_build_services: viewersCanBuild,
      session
    }
  })()
  try {
    return await joinInFlight
  } finally {
    joinInFlight = null
  }
}

export async function loadAdminState(settings) {
  const fb = await getFirebase(settings)
  if (!fb) throw new Error('Firebase is not configured')
  if (fb.mock) return fb.loadAdminState(settings)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const snap = await fsMod.getDoc(fsMod.doc(db, 'teams', teamId))
  const data = snap.exists() ? snap.data() : {}
  return {
    team_id: teamId,
    name: data.name || BUILTIN_FIREBASE.teamName || 'CUPC Mississauga Worship',
    join_code: data.joinCode || BUILTIN_FIREBASE.joinCode || 'CUPC-ALABANZA',
    viewers_can_build_services: data.viewersCanBuildServices ?? true
  }
}

export async function listTeamMembers(settings) {
  const fb = await getFirebase(settings)
  if (!fb) return []
  if (fb.mock) return fb.listTeamMembers(settings)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const snap = await fsMod.getDocs(fsMod.collection(db, 'teams', teamId, 'members'))
  const list = snap.docs.map((d) => {
    const m = d.data() || {}
    return {
      id: d.id,
      display_name: m.displayName || '',
      role: m.role || 'member',
      can_edit: !!(m.canEdit || m.role === 'admin'),
      protected: !!m.protected,
      logged_in: m.loggedIn !== false,
      last_seen_at: m.lastSeenAt || m.joinedAt || ''
    }
  })
  list.sort((a, b) => {
    const r = (b.role === 'admin' ? 1 : 0) - (a.role === 'admin' ? 1 : 0)
    if (r !== 0) return r
    return String(a.display_name || a.id).localeCompare(String(b.display_name || b.id))
  })
  return list
}

export async function listTeamProfiles(settings) {
  return listTeamMembers(settings)
}

export async function setTeamMemberRole(settings, userId, role) {
  const fb = await getFirebase(settings)
  if (!fb) throw new Error('Firebase is not configured')
  if (fb.mock) return fb.setTeamMemberRole(settings, userId, role)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const norm = String(role || 'viewer').toLowerCase()
  const nextRole = norm === 'admin' ? 'admin' : 'member'
  const nextEdit = norm === 'admin' || norm === 'editor'
  await fsMod.updateDoc(fsMod.doc(db, 'teams', teamId, 'members', userId), {
    role: nextRole,
    canEdit: nextEdit
  })
  return { id: userId, role: nextRole, can_edit: nextEdit }
}

export async function removeTeamMember(settings, userId) {
  const fb = await getFirebase(settings)
  if (!fb) throw new Error('Firebase is not configured')
  if (fb.mock) return fb.removeTeamMember(settings, userId)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.deleteDoc(fsMod.doc(db, 'teams', teamId, 'members', userId))
  return { removed: userId }
}

export async function setTeamViewerBuild(settings, enabled) {
  const fb = await getFirebase(settings)
  if (!fb) throw new Error('Firebase is not configured')
  if (fb.mock) return fb.setTeamViewerBuild(settings, enabled)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const val = !!enabled
  await fsMod.updateDoc(fsMod.doc(db, 'teams', teamId), {
    viewersCanBuildServices: val,
    updatedAt: new Date().toISOString()
  })
  return { viewers_can_build_services: val }
}

export async function pullAll(settings) {
  const fb = await getFirebase(settings)
  if (!fb) return null
  if (fb.mock) return fb.pullAll(settings)
  const session = await getSession(settings)
  if (!session) return { needsAuth: true }

  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const uid = session.user.id

  const memberRef = fsMod.doc(db, 'teams', teamId, 'members', uid)
  const memberSnap = await fsMod.getDoc(memberRef)
  if (!memberSnap.exists()) {
    return { songs: [], services: [], members: [], scheduleMeta: {}, profile: null, team: null, session }
  }

  const m = memberSnap.data() || {}
  const profile = {
    id: uid,
    team_id: teamId,
    display_name: m.displayName || '',
    role: m.role || 'member',
    can_edit: !!(m.canEdit || m.role === 'admin')
  }

  // Heartbeat lastSeenAt in background
  fsMod.updateDoc(memberRef, { lastSeenAt: new Date().toISOString(), loggedIn: true }).catch(() => {})

  const [teamSnap, songsSnap, servicesSnap, rosterSnap, metaSnap] = await Promise.all([
    fsMod.getDoc(fsMod.doc(db, 'teams', teamId)),
    fsMod.getDocs(fsMod.collection(db, 'teams', teamId, 'songs')),
    fsMod.getDocs(fsMod.collection(db, 'teams', teamId, 'services')),
    fsMod.getDocs(fsMod.collection(db, 'teams', teamId, 'roster')),
    fsMod.getDocs(fsMod.collection(db, 'teams', teamId, 'scheduleMeta'))
  ])

  const teamData = teamSnap.exists() ? teamSnap.data() : {}
  const team = {
    id: teamId,
    name: teamData.name || BUILTIN_FIREBASE.teamName || 'CUPC Mississauga Worship',
    viewers_can_build_services: teamData.viewersCanBuildServices ?? true
  }

  const songs = songsSnap.docs.map((d) => fromRemoteSong(d.id, d.data(), teamId))
  const services = servicesSnap.docs.map((d) => fromRemoteService(d.id, d.data(), teamId))
  const members = rosterSnap.docs.map((d) => ({ id: d.id, name: d.data()?.name || '', teamId })).filter((r) => r.name)
  const scheduleMeta = {}
  for (const d of metaSnap.docs) {
    const r = d.data() || {}
    scheduleMeta[r.month || d.id] = { practiceNotes: r.practiceNotes || '', banner: r.banner || '' }
  }

  return { songs, services, members, scheduleMeta, profile, team, session }
}

export async function pushSong(settings, song) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.pushSong?.(settings, song)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.setDoc(fsMod.doc(db, 'teams', teamId, 'songs', song.id), toRemoteSong(song))
}

export async function pushService(settings, service) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.pushService?.(settings, service)
  const { auth, db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  const uid = auth.currentUser?.uid || settings?.userId || ''
  const payload = toRemoteService(service, uid)
  await fsMod.setDoc(fsMod.doc(db, 'teams', teamId, 'services', service.id), payload)
}

export async function removeSongRemote(settings, id) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.removeSongRemote?.(settings, id)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.deleteDoc(fsMod.doc(db, 'teams', teamId, 'songs', id))
}

export async function removeServiceRemote(settings, id) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.removeServiceRemote?.(settings, id)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.deleteDoc(fsMod.doc(db, 'teams', teamId, 'services', id))
}

export async function pushMember(settings, member) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.pushMember?.(settings, member)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.setDoc(fsMod.doc(db, 'teams', teamId, 'roster', member.id), {
    id: member.id,
    name: member.name || ''
  })
}

export async function pushScheduleMeta(settings, month, meta) {
  const fb = await getFirebase(settings)
  if (!fb) return
  if (fb.mock) return fb.pushScheduleMeta?.(settings, month, meta)
  const { db, fsMod } = fb
  const teamId = resolveTeamId(settings)
  await fsMod.setDoc(fsMod.doc(db, 'teams', teamId, 'scheduleMeta', month), {
    month,
    practiceNotes: meta?.practiceNotes || '',
    banner: meta?.banner || '',
    updatedAt: new Date().toISOString()
  })
}

function toRemoteSong(song) {
  return {
    id: song.id,
    title: song.title || '',
    artist: song.artist || '',
    originalKey: song.originalKey || '',
    bpm: song.bpm || '',
    notes: song.notes || '',
    sections: song.sections || [],
    createdAt: song.createdAt || new Date().toISOString(),
    updatedAt: song.updatedAt || new Date().toISOString()
  }
}

function fromRemoteSong(id, row = {}, teamId = '') {
  return {
    id: row.id || id,
    teamId,
    title: row.title || '',
    artist: row.artist || '',
    originalKey: row.originalKey || '',
    bpm: row.bpm || '',
    notes: row.notes || '',
    sections: row.sections || [],
    createdAt: row.createdAt || '',
    updatedAt: row.updatedAt || ''
  }
}

function toRemoteService(service, fallbackUid = '') {
  return {
    id: service.id,
    name: service.name || '',
    date: service.date || '',
    type: service.type || 'sunday',
    leader: service.leader || '',
    voices: service.voices || [],
    instruments: service.instruments || [],
    ujier: service.ujier || '',
    subtitle: service.subtitle || '',
    schedulePin: service.schedulePin || '',
    notes: service.notes || '',
    items: service.items || [],
    createdBy: service.createdBy != null ? String(service.createdBy) : String(fallbackUid || ''),
    createdAt: service.createdAt || new Date().toISOString(),
    updatedAt: service.updatedAt || new Date().toISOString()
  }
}

function fromRemoteService(id, row = {}, teamId = '') {
  return {
    id: row.id || id,
    teamId,
    name: row.name || '',
    date: row.date || '',
    type: row.type || 'sunday',
    leader: row.leader || '',
    voices: row.voices || [],
    instruments: row.instruments || [],
    ujier: row.ujier || '',
    subtitle: row.subtitle || '',
    schedulePin: row.schedulePin || '',
    notes: row.notes || '',
    items: row.items || [],
    createdBy: row.createdBy || '',
    createdAt: row.createdAt || '',
    updatedAt: row.updatedAt || ''
  }
}

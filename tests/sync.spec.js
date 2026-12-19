import { test, expect } from '@playwright/test'

const SUPA = /jpiwwwzozivkdgajiltm\.supabase\.co/
const TEAM_ID = '50b2b04b-3657-47c3-8b99-d8fab258a119'
const USER_ID = '11111111-1111-1111-1111-111111111111'
const FRIENDLY = 'Sign in first with the magic link, then try Join team again.'

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Content-Type': 'application/json'
  }
}

function fakeJwt(payload) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`
}

function makeSession({ anonymous = true, email = '' } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const user = {
    id: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    is_anonymous: anonymous,
    user_metadata: { display_name: 'Kathy' },
    app_metadata: { provider: 'anonymous' }
  }
  const access_token = fakeJwt({
    sub: USER_ID,
    role: 'authenticated',
    aud: 'authenticated',
    exp: now + 3600,
    iat: now,
    is_anonymous: anonymous,
    email
  })
  return {
    access_token,
    refresh_token: 'refresh',
    expires_in: 3600,
    expires_at: now + 3600,
    token_type: 'bearer',
    user
  }
}

async function mockSupabase(page, { session, profile, delayJoinMs = 0, denyJoinWithoutAuth = true } = {}) {
  const calls = { join: 0, signup: 0, claim: 0, profiles: 0 }
  let currentSession = session || null
  let currentProfile = profile || null

  await page.route(SUPA, async (route) => {
    const req = route.request()
    const url = req.url()
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() })

    const authHeader = req.headers()['authorization'] || ''
    const hasUserJwt = /Bearer eyJ/.test(authHeader) && !authHeader.includes('anon')
    // anon key is also a JWT; treat as signed-in only if we have a current session and the token matches it
    const signedIn = !!(currentSession && authHeader.includes(currentSession.access_token))

    if (url.includes('/auth/v1/signup') && method === 'POST') {
      calls.signup++
      const sess = currentSession || makeSession()
      currentSession = sess
      return route.fulfill({ status: 200, json: { access_token: sess.access_token, refresh_token: sess.refresh_token, expires_in: 3600, expires_at: sess.expires_at, token_type: 'bearer', user: sess.user }, headers: cors() })
    }
    if (url.includes('/auth/v1/user') || url.includes('/auth/v1/session')) {
      if (!currentSession) return route.fulfill({ status: 401, json: { message: 'No session' }, headers: cors() })
      return route.fulfill({ status: 200, json: currentSession.user, headers: cors() })
    }
    if (url.includes('/auth/v1/token')) {
      if (!currentSession) return route.fulfill({ status: 401, json: { error: 'invalid_grant' }, headers: cors() })
      return route.fulfill({ status: 200, json: currentSession, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/join_team_with_code')) {
      calls.join++
      if (delayJoinMs) await new Promise((r) => setTimeout(r, delayJoinMs))
      if (!signedIn && denyJoinWithoutAuth) {
        return route.fulfill({
          status: 401,
          json: { message: 'permission denied for function join_team_with_code', code: '42501' },
          headers: cors()
        })
      }
      currentProfile = {
        id: USER_ID,
        team_id: TEAM_ID,
        role: 'member',
        can_edit: false,
        display_name: 'Kathy'
      }
      return route.fulfill({ status: 200, json: { team_id: TEAM_ID, role: 'member', can_edit: false }, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/claim_editor_code')) {
      calls.claim++
      return route.fulfill({ status: 200, json: { team_id: TEAM_ID, role: 'member', can_edit: true }, headers: cors() })
    }
    if (url.includes('/rest/v1/profiles')) {
      calls.profiles++
      if (!currentProfile) return route.fulfill({ status: 200, json: [], headers: cors() })
      return route.fulfill({ status: 200, json: [currentProfile], headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/team_admin_state')) {
      return route.fulfill({ status: 200, json: { team_id: TEAM_ID, name: 'CUPC Mississauga Worship', join_code: 'CUPC-ALABANZA', has_editor_code: true }, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/list_team_members')) {
      return route.fulfill({ status: 200, json: [], headers: cors() })
    }
    if (/\/rest\/v1\/(songs|services|members|schedule_meta)/.test(url)) {
      return route.fulfill({ status: 200, json: [], headers: cors() })
    }
    return route.fulfill({ status: 200, json: {}, headers: cors() })
  })
  return calls
}

async function waitReady(page) {
  await page.goto('./#/settings')
  await expect(page.getByRole('heading', { name: /Settings|Ajustes/ }).first()).toBeVisible({ timeout: 20_000 })
}

async function openTeamSync(page) {
  const details = page.locator('details.team-sync-details').first()
  await expect(details).toBeVisible()
  if (!(await details.evaluate((el) => el.open))) await details.locator('summary').first().click()
}

test('join without a session signs in anonymously then joins once', async ({ page }) => {
  const calls = await mockSupabase(page, { session: null, profile: null, delayJoinMs: 400 })
  await waitReady(page)
  await page.locator('[data-field="settings-name"]').fill('Kathy')
  const joinBtn = page.getByRole('button', { name: /^Join team$|^Unirse$/ })
  await joinBtn.click()
  await joinBtn.click({ timeout: 200 }).catch(() => {}) // double tap must not fire a second RPC
  await expect(page.getByText("You're in CUPC Mississauga Worship (member)").or(page.getByText(/Estás en CUPC Mississauga Worship/))).toBeVisible({ timeout: 15_000 })
  expect(calls.signup).toBe(1)
  expect(calls.join).toBe(1)
  await expect(page.getByText('permission denied')).toHaveCount(0)
})

test('already on a team skips the join RPC and shows membership', async ({ page }) => {
  const session = makeSession()
  const profile = { id: USER_ID, team_id: TEAM_ID, role: 'admin', can_edit: true, display_name: 'Brandon' }
  await page.addInitScript((sess) => {
    localStorage.setItem('sb-jpiwwwzozivkdgajiltm-auth-token', JSON.stringify(sess))
  }, session)
  const calls = await mockSupabase(page, { session, profile })
  await waitReady(page)
  await expect(page.locator('.team-membership')).toContainText("You're in CUPC Mississauga Worship (admin)", { timeout: 15_000 })
  await expect(page.locator('.profile-role-chip')).toHaveText('Admin')
  await expect(page.locator('details.team-sync-details')).not.toHaveAttribute('open', '')
  await openTeamSync(page)
  await page.getByRole('button', { name: /^Join team$|^Unirse$/ }).click()
  await expect(page.locator('.team-membership')).toContainText("You're in CUPC Mississauga Worship (admin)")
  await expect(page.getByText('permission denied')).toHaveCount(0)
  expect(calls.join).toBe(0)
  expect(calls.signup).toBe(0)
})

test('permission-denied style errors show a friendly toast, not raw Postgres', async ({ page }) => {
  // Force a signed-in client that still gets 42501 from the RPC (legacy race)
  const session = makeSession()
  await page.addInitScript((sess) => {
    localStorage.setItem('sb-jpiwwwzozivkdgajiltm-auth-token', JSON.stringify(sess))
  }, session)
  await mockSupabase(page, { session, profile: null, denyJoinWithoutAuth: true })
  // Override join to always return permission denied even when signed in
  await page.unroute(SUPA)
  const calls = { join: 0 }
  await page.route(SUPA, async (route) => {
    const req = route.request()
    const url = req.url()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() })
    if (url.includes('/rest/v1/rpc/join_team_with_code')) {
      calls.join++
      return route.fulfill({ status: 401, json: { message: 'permission denied for function join_team_with_code', code: '42501' }, headers: cors() })
    }
    if (url.includes('/rest/v1/profiles')) return route.fulfill({ status: 200, json: [], headers: cors() })
    if (url.includes('/auth/v1/user')) return route.fulfill({ status: 200, json: session.user, headers: cors() })
    if (url.includes('/auth/v1/token')) return route.fulfill({ status: 200, json: session, headers: cors() })
    if (/\/rest\/v1\//.test(url)) return route.fulfill({ status: 200, json: [], headers: cors() })
    return route.fulfill({ status: 200, json: {}, headers: cors() })
  })
  await waitReady(page)
  await page.getByRole('button', { name: /^Join team$|^Unirse$/ }).click()
  await expect(page.locator('.toast')).toBeVisible()
  await expect(page.locator('.toast')).toHaveText(FRIENDLY)
  await expect(page.getByText('permission denied for function')).toHaveCount(0)
})

test('admin can log in with CUPC-Leader, see team-view, copy link, assign roles, and toggle viewer service building', async ({ page }) => {
  const session = makeSession()
  let currentProfile = null
  const members = [
    { id: USER_ID, display_name: 'Brandon', role: 'admin', can_edit: true, protected: true, logged_in: true, last_seen_at: new Date().toISOString() },
    { id: '22222222-2222-2222-2222-222222222222', display_name: 'Kathy', role: 'member', can_edit: false, protected: false, logged_in: true, last_seen_at: new Date().toISOString() }
  ]
  let viewersCanBuild = true

  await page.route(SUPA, async (route) => {
    const req = route.request()
    const url = req.url()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() })
    if (url.includes('/auth/v1/signup') && req.method() === 'POST') {
      return route.fulfill({ status: 200, json: session, headers: cors() })
    }
    if (url.includes('/auth/v1/user')) return route.fulfill({ status: 200, json: session.user, headers: cors() })
    if (url.includes('/auth/v1/token')) return route.fulfill({ status: 200, json: session, headers: cors() })
    if (url.includes('/rest/v1/profiles')) return route.fulfill({ status: 200, json: currentProfile ? [currentProfile] : [], headers: cors() })
    if (url.includes('/rest/v1/teams')) return route.fulfill({ status: 200, json: [{ id: TEAM_ID, name: 'CUPC Mississauga Worship', viewers_can_build_services: viewersCanBuild }], headers: cors() })
    if (url.includes('/rest/v1/rpc/join_team_with_code')) {
      const body = req.postDataJSON()
      const isLeader = String(body.p_code || '').trim().toUpperCase() === 'CUPC-LEADER'
      currentProfile = { id: USER_ID, team_id: TEAM_ID, role: isLeader ? 'admin' : 'member', can_edit: isLeader, display_name: body.p_display_name || 'Brandon' }
      return route.fulfill({ status: 200, json: { team_id: TEAM_ID, role: currentProfile.role, can_edit: currentProfile.can_edit, viewers_can_build_services: viewersCanBuild }, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/team_admin_state')) {
      return route.fulfill({ status: 200, json: { team_id: TEAM_ID, name: 'CUPC Mississauga Worship', join_code: 'CUPC-ALABANZA', has_editor_code: true, viewers_can_build_services: viewersCanBuild }, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/list_team_members')) return route.fulfill({ status: 200, json: members, headers: cors() })
    if (url.includes('/rest/v1/rpc/set_team_member_role')) {
      const body = req.postDataJSON()
      const m = members.find((x) => x.id === body.p_user_id)
      if (m) {
        m.role = body.p_role === 'admin' ? 'admin' : 'member'
        m.can_edit = body.p_role === 'admin' || body.p_role === 'editor'
      }
      return route.fulfill({ status: 200, json: { id: body.p_user_id, role: m?.role, can_edit: m?.can_edit }, headers: cors() })
    }
    if (url.includes('/rest/v1/rpc/set_team_viewer_build')) {
      const body = req.postDataJSON()
      viewersCanBuild = !!body.p_enabled
      return route.fulfill({ status: 200, json: { viewers_can_build_services: viewersCanBuild }, headers: cors() })
    }
    if (/\/rest\/v1\//.test(url)) return route.fulfill({ status: 200, json: [], headers: cors() })
    return route.fulfill({ status: 200, json: {}, headers: cors() })
  })

  await waitReady(page)
  await page.locator('[data-field="settings-name"]').fill('Brandon')
  await page.locator('[data-field="settings-join"]').fill('CUPC-Leader')
  await page.getByRole('button', { name: /^Join team$|^Unirse$/ }).click()

  await expect(page.locator('.status-pill.is-on')).toContainText('Logged in', { timeout: 15_000 })
  await expect(page.locator('.profile-role-chip')).toHaveText('Admin')
  await expect(page.locator('[data-field="share-team-link"]')).toHaveValue(/#\/settings\?join=CUPC-ALABANZA$/)
  await expect(page.locator('[data-field="copy-team-link"]')).toBeVisible()

  const roleSelect = page.locator('[data-field="member-role-select"]').first()
  await expect(roleSelect).toHaveValue('viewer', { timeout: 15_000 })
  await roleSelect.selectOption('editor')
  await expect(page.locator('.toast')).toContainText('Role updated')
  await expect(roleSelect).toHaveValue('editor')

  const toggle = page.locator('[data-field="allow-viewers-build"]')
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
})

test('viewer can build a service while song library remains view-only', async ({ page }) => {
  const session = makeSession()
  const profile = { id: USER_ID, team_id: TEAM_ID, role: 'member', can_edit: false, display_name: 'Kathy' }
  const pushedServices = []

  await page.addInitScript((sess) => {
    localStorage.setItem('sb-jpiwwwzozivkdgajiltm-auth-token', JSON.stringify(sess))
  }, session)

  await page.route(SUPA, async (route) => {
    const req = route.request()
    const url = req.url()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() })
    if (url.includes('/auth/v1/user')) return route.fulfill({ status: 200, json: session.user, headers: cors() })
    if (url.includes('/auth/v1/token')) return route.fulfill({ status: 200, json: session, headers: cors() })
    if (url.includes('/rest/v1/profiles')) return route.fulfill({ status: 200, json: [profile], headers: cors() })
    if (url.includes('/rest/v1/teams')) return route.fulfill({ status: 200, json: [{ id: TEAM_ID, name: 'CUPC Mississauga Worship', viewers_can_build_services: true }], headers: cors() })
    if (url.includes('/rest/v1/services') && req.method() === 'POST') {
      pushedServices.push(req.postDataJSON())
      return route.fulfill({ status: 201, json: [], headers: cors() })
    }
    if (/\/rest\/v1\//.test(url)) return route.fulfill({ status: 200, json: [], headers: cors() })
    return route.fulfill({ status: 200, json: {}, headers: cors() })
  })

  await waitReady(page)
  await expect(page.locator('.team-role-note')).toContainText('build services', { timeout: 15_000 })

  // Song library is view-only
  await page.goto('./#/songs')
  await expect(page.getByRole('button', { name: '+ New song' })).toHaveCount(0)
  await page.goto('./#/songs/new')
  await expect(page.getByRole('heading', { name: 'View-only song library' })).toBeVisible()

  // Viewer can build a new service
  await page.goto('./#/services')
  await page.getByRole('button', { name: '+ New service' }).click()
  await page.locator('[data-field="service-name"]').fill('Kathy Turn Leading')
  await page.getByRole('button', { name: '+ Add song' }).click()
  await page.locator('.picker .card.clickable').first().click()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { name: 'Kathy Turn Leading', level: 2 })).toBeVisible()
  expect(pushedServices.length).toBe(1)
})

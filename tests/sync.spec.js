import { test, expect } from '@playwright/test'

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
  await page.addInitScript(() => {
    const calls = { join: 0 }
    window.__SYNC_CALLS__ = calls
    let currentSession = null
    let currentProfile = null
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return currentSession },
      async joinTeam(_settings, code, displayName) {
        calls.join++
        await new Promise((r) => setTimeout(r, 250))
        currentSession = { user: { id: 'uid-kathy', email: '', is_anonymous: true } }
        currentProfile = { id: 'uid-kathy', team_id: 'cupc-mississauga', role: 'member', can_edit: false, display_name: displayName || 'Kathy' }
        return { team_id: 'cupc-mississauga', role: 'member', can_edit: false, viewers_can_build_services: true, session: currentSession }
      },
      async pullAll() {
        if (!currentSession) return { needsAuth: true }
        return {
          songs: [],
          services: [],
          members: [],
          scheduleMeta: {},
          profile: currentProfile,
          team: { id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', viewers_can_build_services: true },
          session: currentSession
        }
      },
      async listTeamMembers() {
        return currentProfile ? [{ ...currentProfile, protected: false, logged_in: true }] : []
      }
    }
  })

  await waitReady(page)
  await page.locator('[data-field="settings-name"]').fill('Kathy')
  const joinBtn = page.getByRole('button', { name: /^Join team$|^Unirse$/ })
  await joinBtn.click()
  await joinBtn.click({ timeout: 200 }).catch(() => {})
  await expect(page.getByText("You're in CUPC Mississauga Worship (member)").or(page.getByText(/Estás en CUPC Mississauga Worship/))).toBeVisible({ timeout: 15_000 })
  const calls = await page.evaluate(() => window.__SYNC_CALLS__)
  expect(calls.join).toBe(1)
})

test('already on a team shows logged-in Admin status and collapsed sync drawer', async ({ page }) => {
  await page.addInitScript(() => {
    const session = { user: { id: 'uid-brandon', email: '', is_anonymous: true } }
    const profile = { id: 'uid-brandon', team_id: 'cupc-mississauga', role: 'admin', can_edit: true, display_name: 'Brandon' }
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return session },
      async joinTeam() {
        return { alreadyMember: true, team_id: 'cupc-mississauga', role: 'admin', can_edit: true, viewers_can_build_services: true, session }
      },
      async pullAll() {
        return {
          songs: [],
          services: [],
          members: [],
          scheduleMeta: {},
          profile,
          team: { id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', viewers_can_build_services: true },
          session
        }
      },
      async loadAdminState() {
        return { team_id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', join_code: 'CUPC-ALABANZA', viewers_can_build_services: true }
      },
      async listTeamMembers() {
        return [{ id: 'uid-brandon', display_name: 'Brandon', role: 'admin', can_edit: true, protected: true, logged_in: true }]
      }
    }
  })

  await waitReady(page)
  await expect(page.locator('.status-pill.is-on')).toContainText('Logged in', { timeout: 15_000 })
  await expect(page.locator('.team-membership')).toContainText("You're in CUPC Mississauga Worship (admin)")
  await expect(page.locator('.profile-role-chip')).toHaveText('Admin')
  await expect(page.locator('details.team-sync-details')).not.toHaveAttribute('open', '')
  await openTeamSync(page)
  await page.getByRole('button', { name: /^Join team$|^Unirse$/ }).click()
  await expect(page.locator('.team-membership')).toContainText("You're in CUPC Mississauga Worship (admin)")
})

test('permission errors show a friendly toast, not raw backend text', async ({ page }) => {
  await page.addInitScript(() => {
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return null },
      async joinTeam() {
        const err = new Error('Missing or insufficient permissions')
        err.code = 'permission-denied'
        throw err
      },
      async pullAll() { return { needsAuth: true } }
    }
  })
  await waitReady(page)
  await page.getByRole('button', { name: /^Join team$|^Unirse$/ }).click()
  await expect(page.locator('.toast')).toBeVisible()
  await expect(page.locator('.toast')).toContainText('Please sign in with your name and login code first')
  await expect(page.getByText('Missing or insufficient permissions')).toHaveCount(0)
})

test('admin can log in with CUPC-Leader, see team-view, copy link, assign roles, and toggle viewer service building', async ({ page }) => {
  await page.addInitScript(() => {
    const session = { user: { id: 'uid-brandon', email: '', is_anonymous: true } }
    let currentProfile = null
    let viewersCanBuild = true
    const members = [
      { id: 'uid-brandon', display_name: 'Brandon', role: 'admin', can_edit: true, protected: true, logged_in: true, last_seen_at: new Date().toISOString() },
      { id: 'uid-kathy', display_name: 'Kathy', role: 'member', can_edit: false, protected: false, logged_in: true, last_seen_at: new Date().toISOString() }
    ]
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return currentProfile ? session : null },
      async joinTeam(_settings, code, displayName) {
        const isLeader = String(code || '').trim().toUpperCase() === 'CUPC-LEADER'
        currentProfile = { id: 'uid-brandon', team_id: 'cupc-mississauga', role: isLeader ? 'admin' : 'member', can_edit: isLeader, display_name: displayName || 'Brandon' }
        return { team_id: 'cupc-mississauga', role: currentProfile.role, can_edit: currentProfile.can_edit, viewers_can_build_services: viewersCanBuild, session }
      },
      async pullAll() {
        if (!currentProfile) return { needsAuth: true }
        return {
          songs: [],
          services: [],
          members: [],
          scheduleMeta: {},
          profile: currentProfile,
          team: { id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', viewers_can_build_services: viewersCanBuild },
          session
        }
      },
      async loadAdminState() {
        return { team_id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', join_code: 'CUPC-ALABANZA', viewers_can_build_services: viewersCanBuild }
      },
      async listTeamMembers() { return members.map((m) => ({ ...m })) },
      async setTeamMemberRole(_settings, uid, role) {
        const m = members.find((x) => x.id === uid)
        if (m) {
          m.role = role === 'admin' ? 'admin' : 'member'
          m.can_edit = role === 'admin' || role === 'editor'
        }
        return { id: uid, role: m?.role, can_edit: m?.can_edit }
      },
      async setTeamViewerBuild(_settings, enabled) {
        viewersCanBuild = !!enabled
        return { viewers_can_build_services: viewersCanBuild }
      }
    }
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
  await page.addInitScript(() => {
    const session = { user: { id: 'uid-kathy', email: '', is_anonymous: true } }
    const profile = { id: 'uid-kathy', team_id: 'cupc-mississauga', role: 'member', can_edit: false, display_name: 'Kathy' }
    window.__PUSHED_SERVICES__ = []
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return session },
      async pullAll() {
        return {
          songs: [],
          services: [],
          members: [],
          scheduleMeta: {},
          profile,
          team: { id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', viewers_can_build_services: true },
          session
        }
      },
      async listTeamMembers() {
        return [{ id: 'uid-kathy', display_name: 'Kathy', role: 'member', can_edit: false, protected: false, logged_in: true }]
      },
      async pushService(_settings, svc) {
        window.__PUSHED_SERVICES__.push(svc)
      }
    }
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
  const pushed = await page.evaluate(() => window.__PUSHED_SERVICES__.length)
  expect(pushed).toBe(1)
})

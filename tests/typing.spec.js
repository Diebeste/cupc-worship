import { test, expect } from '@playwright/test'

const PHRASE = 'hello world team'

const FIELDS = [
  { hash: '#/songs', sel: '[data-field="search-songs"]' },
  { hash: '#/songs/new', sel: '[data-field="song-title"]' },
  { hash: '#/songs/new', sel: '[data-field="song-artist"]' },
  { hash: '#/songs/new', sel: '[data-field="song-notes"]' },
  { hash: '#/songs/new', sel: '[data-field="song-paste"]' },
  { hash: '#/songs/new', sel: '[data-field="song-lyrics-es"]' },
  { hash: '#/songs/new', sel: '[data-field="song-lyrics-en"]' },
  { hash: '#/services', sel: '[data-field="search-services"]' },
  { hash: '#/services/new', sel: '[data-field="service-name"]' },
  { hash: '#/services/new', sel: '[data-field="service-notes"]' },
  { hash: '#/services/new', sel: '[data-field="service-leader"]' },
  { hash: '#/services/new', sel: '[data-field="service-ujier"]' },
  { hash: '#/services/new', sel: '[data-field="service-add-voice"]' },
  { hash: '#/services/new', sel: '[data-field="service-subtitle"]' },
  { hash: '#/services/new', sel: '[data-field="instrument-player"]' },
  { hash: '#/schedule?month=2026-11', sel: '[data-field="sched-practice"]' },
  { hash: '#/schedule?month=2026-11', sel: '[data-field="sched-banner"]' },
  { hash: '#/settings', sel: '[data-field="settings-name"]', openSync: true },
  { hash: '#/settings', sel: '[data-field="settings-join"]', openSync: true },
  { hash: '#/import', sel: '[data-field="import-paste"]' }
]

async function waitReady(page) {
  await page.goto('./#/services')
  await expect(page.getByRole('heading', { name: /Services|Servicios/ }).first()).toBeVisible({ timeout: 20_000 })
}

async function openDetails(page, selector) {
  const details = page.locator(selector).first()
  await expect(details).toBeVisible()
  if (!(await details.evaluate((el) => el.open))) await details.locator('summary').first().click()
}

async function typeAndStay(page, sel, text, { openSync = false } = {}) {
  if (openSync) await openDetails(page, 'details.team-sync-details')
  const loc = page.locator(sel).first()
  await expect(loc).toBeVisible()
  await loc.evaluate((el) => { el.value = '' })
  await loc.click()
  await loc.evaluate((el) => { el.__focusProbe = 1 })
  await page.keyboard.type(text, { delay: 20 })
  await expect(loc).toHaveValue(text)
  const ok = await page.evaluate(() => document.activeElement && document.activeElement.__focusProbe === 1)
  expect(ok, `document.activeElement changed while typing in ${sel}`).toBe(true)
}

async function typeAllMajorFields(page) {
  let lastHash = ''
  for (const field of FIELDS) {
    if (field.hash !== lastHash) {
      await page.goto('./' + field.hash)
      lastHash = field.hash
      await expect(page.locator('.page, .app-shell').first()).toBeVisible()
    }
    await typeAndStay(page, field.sel, PHRASE, { openSync: !!field.openSync })
  }
}

test('types a multi-word string into each major field without losing focus', async ({ page }) => {
  await waitReady(page)
  await page.goto('./#/settings')
  await expect(page.locator('.build-stamp')).toContainText('cupc-worship-v19')
  await typeAllMajorFields(page)
})

test('keeps focus while typing under a mocked signed-in sync session', async ({ page }) => {
  await page.addInitScript(() => {
    const session = { user: { id: 'uid-admin-1', email: '', is_anonymous: true } }
    window.__CUPC_SYNC_MOCK__ = {
      mock: true,
      async getSession() { return session },
      async pullAll() {
        return {
          songs: [],
          services: [],
          members: [],
          scheduleMeta: {},
          profile: { id: 'uid-admin-1', team_id: 'cupc-mississauga', role: 'admin', can_edit: true, display_name: 'Teammate' },
          team: { id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', viewers_can_build_services: true },
          session
        }
      },
      async loadAdminState() {
        return { team_id: 'cupc-mississauga', name: 'CUPC Mississauga Worship', join_code: 'CUPC-ALABANZA', viewers_can_build_services: true }
      },
      async listTeamMembers() {
        return [{ id: 'uid-admin-1', display_name: 'Teammate', role: 'admin', can_edit: true, protected: true, logged_in: true }]
      }
    }
  })
  await waitReady(page)

  await page.goto('./#/songs')
  await typeAndStay(page, '[data-field="search-songs"]', 'hello ')
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')))
  await page.keyboard.type('world team', { delay: 20 })
  const search = page.locator('[data-field="search-songs"]').first()
  await expect(search).toHaveValue(PHRASE)
  expect(await page.evaluate(() => document.activeElement && document.activeElement.__focusProbe === 1)).toBe(true)

  await page.goto('./#/songs/new')
  await typeAndStay(page, '[data-field="song-title"]', 'hello ')
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')))
  await page.keyboard.type('world team', { delay: 20 })
  await expect(page.locator('[data-field="song-title"]').first()).toHaveValue(PHRASE)
  expect(await page.evaluate(() => document.activeElement && document.activeElement.__focusProbe === 1)).toBe(true)

  await page.goto('./#/settings')
  await typeAndStay(page, '[data-field="settings-name"]', 'hello ', { openSync: true })
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')))
  await page.keyboard.type('world team', { delay: 20 })
  await expect(page.locator('[data-field="settings-name"]').first()).toHaveValue(PHRASE)
  expect(await page.evaluate(() => document.activeElement && document.activeElement.__focusProbe === 1)).toBe(true)

  await typeAllMajorFields(page)
})

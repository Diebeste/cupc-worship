import './styles.css'
import { h, clear, parseHash, go, copyText, replaceHashSilent, isEditableFocus, captureFocusedField, restoreFocusedField } from './dom.js'
import { t as tr, weekdaysShort } from './i18n.js'
import * as db from './db/local.js'
import * as sync from './db/sync.js'
import { stampedSeed, SONG_LIBRARY_VERSION, mergeSeedSongs } from './data/seed.js'
import { BUILTIN_SUPABASE } from './data/supabase-config.js'
import { APP_VERSION } from './data/build-info.js'
import { DATA_VERSION, SERVICE_TYPES, normalizeService, migrateLocalData, currentMonth, shiftMonth, monthLabel, servicesForMonth, servicesOnDate, formatDayHeading } from './data/roles.js'
import { mountRolesFields, renderRolesView } from './views/rolesForm.js'
import { renderScheduleCard, buildPoster, renderMonthCalendar } from './views/schedule.js'
import { songMatchesQuery } from './music/parseLyrics.js'
import { formatSongsFromText, formatEditorLyrics, formatImportedSongs, formatSummary, previewPlain, stripFormatMeta } from './music/formatLyrics.js'
import { foldSearch } from './music/foldTitle.js'
import { COMMON_KEYS, ALL_SONG_KEYS, displayKey, stepsBetween, preferFlatsFor, capoSuggestion, transposeSections } from './music/transpose.js'
import { importFilesToSongs } from './music/importFile.js'
import { serviceWhatsAppText, encodeSharePayload, decodeSharePayload, formatDate, renderSongPlain } from './music/export.js'
import { renderLyrics, sectionsToPaste } from './views/lyrics.js'

const BASE = import.meta.env.BASE_URL || '/'

const state = {
  ready: false,
  settings: db.defaultSettings(),
  songs: [],
  services: [],
  toast: '',
  syncBusy: false,
  adminState: null,
  adminMembers: [],
  adminInvites: [],
  latestInvite: null,
  inviteDraftName: '',
  inviteDraftRole: 'viewer',
  teamSyncOpen: false,
  revealedEditorCode: '',
  online: navigator.onLine,
  importPreview: null,
  stageSize: 28,
  members: [],
  scheduleMeta: {}
}

let wakeLock = null
let toastTimer = 0

const t = (key, vars) => tr(state.settings.uiLang || 'en', key, vars)
const songsById = () => Object.fromEntries(state.songs.map((s) => [s.id, s]))
const isLocalMode = () => !sync.isConfigured(state.settings) || !state.settings.teamId
const canEditLibrary = () => isLocalMode() || state.settings.role === 'admin' || !!state.settings.canEdit
const canBuildServices = () => canEditLibrary() || state.settings.viewersCanBuild !== false
const canDeleteService = (svc) => canEditLibrary() || (canBuildServices() && !!svc?.createdBy && !!state.settings.userId && svc.createdBy === state.settings.userId)
const byId = (list, id) => list.find((x) => x.id === id)

function toast(msg) {
  state.toast = msg
  if (isEditingInApp()) syncChrome()
  else render()
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    state.toast = ''
    if (isEditingInApp()) syncChrome()
    else render()
  }, 2400)
}

function isEditingInApp() {
  const root = document.getElementById('app')
  const ae = document.activeElement
  return !!(root && isEditableFocus(ae) && root.contains(ae))
}

function syncChrome() {
  const root = document.getElementById('app')
  const shellEl = root?.querySelector('.app-shell')
  if (!shellEl) return
  const existing = shellEl.querySelector('.toast')
  if (state.toast) {
    if (existing) existing.textContent = state.toast
    else shellEl.append(h('div', { class: 'toast' }, state.toast))
  } else if (existing) {
    existing.remove()
  }
}

function syncToast(err) {
  const key = sync.formatSyncError(err)
  toast(t(key))
}

function applyMembership(data, session) {
  const s = state.settings
  if (data?.team_id) s.teamId = data.team_id
  if (data?.role) s.role = data.role
  if (data?.can_edit != null) s.canEdit = !!data.can_edit || data.role === 'admin'
  else if (data?.role === 'admin') s.canEdit = true
  if (data?.viewers_can_build_services != null) s.viewersCanBuild = !!data.viewers_can_build_services
  if (data?.display_name && !s.displayName) s.displayName = data.display_name
  if (session?.user?.id) s.userId = session.user.id
  if (session?.user?.email) s.userEmail = session.user.email
}

function membershipLabel(settings = state.settings) {
  if (!settings.teamId) return ''
  const role = settings.role === 'admin' ? 'admin' : 'member'
  return t('alreadyOnTeam', { name: 'CUPC Mississauga Worship', role })
}

function membershipPermissionNote(settings = state.settings) {
  if (!settings.teamId) return ''
  if (settings.role === 'admin') return t('adminBadge')
  if (settings.canEdit) return t('editorBadge')
  return settings.viewersCanBuild !== false ? t('viewerCanBuildBadge') : t('viewerStrictBadge')
}


async function persistSettings() {
  await db.setMeta('settings', state.settings)
}

async function saveSong(song, { silent = false, fromSeed = false } = {}) {
  if (!fromSeed) song.userEdited = true
  song.updatedAt = db.nowIso()
  if (!song.createdAt) song.createdAt = song.updatedAt
  const i = state.songs.findIndex((s) => s.id === song.id)
  if (i >= 0) state.songs[i] = song
  else state.songs.unshift(song)
  await db.putOne('songs', song)
  if (sync.isConfigured(state.settings) && state.settings.teamId && canEditLibrary()) {
    try { await sync.pushSong(state.settings, song) } catch (e) { console.warn(e) }
  }
  if (!silent) toast(t('saved'))
  render()
}

async function saveService(service, { silent = false } = {}) {
  service.updatedAt = db.nowIso()
  if (!service.createdAt) service.createdAt = service.updatedAt
  if (!service.createdBy && state.settings.userId) service.createdBy = state.settings.userId
  const i = state.services.findIndex((s) => s.id === service.id)
  if (i >= 0) state.services[i] = service
  else state.services.unshift(service)
  await db.putOne('services', service)
  if (sync.isConfigured(state.settings) && state.settings.teamId && canBuildServices()) {
    try { await sync.pushService(state.settings, service) } catch (e) { console.warn(e); syncToast(e) }
  }
  if (!silent) toast(t('saved'))
  render()
}

async function removeSong(id) {
  if (!canEditLibrary()) { toast(t('adminOnly')); return }
  if (!confirm(t('confirmDelete'))) return
  state.songs = state.songs.filter((s) => s.id !== id)
  for (const svc of state.services) {
    const before = svc.items?.length || 0
    svc.items = (svc.items || []).filter((it) => it.songId !== id)
    if (svc.items.length !== before) {
      await db.putOne('services', svc)
      if (sync.isConfigured(state.settings) && state.settings.teamId && canEditLibrary()) {
        try { await sync.pushService(state.settings, svc) } catch (e) { console.warn(e) }
      }
    }
  }
  await db.deleteOne('songs', id)
  if (sync.isConfigured(state.settings) && state.settings.teamId && canEditLibrary()) {
    try { await sync.removeSongRemote(state.settings, id) } catch (e) { console.warn(e) }
  }
  go('/songs')
  toast(t('delete'))
}

async function removeService(id) {
  const svc = byId(state.services, id)
  if (!svc || !canDeleteService(svc)) { toast(t('adminOnly')); return }
  if (!confirm(t('confirmDelete'))) return
  state.services = state.services.filter((s) => s.id !== id)
  await db.deleteOne('services', id)
  if (sync.isConfigured(state.settings) && state.settings.teamId) {
    try { await sync.removeServiceRemote(state.settings, id) } catch (e) { console.warn(e); syncToast(e) }
  }
  go('/services')
}

function applyTheme() {
  const root = document.documentElement
  root.classList.remove('theme-dark', 'theme-light', 'theme-system')
  const theme = state.settings.theme || 'system'
  root.classList.add('theme-' + theme)
  if (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) {
    root.classList.add('theme-dark')
  }
}

function applyDocumentChrome(title) {
  applyTheme()
  const lang = state.settings.uiLang === 'es' ? 'es' : 'en'
  document.documentElement.lang = lang
  document.title = title ? `${title} · ${t('appName')}` : 'CUPC Mississauga Worship'
}

function notFoundPage() {
  return shell(h('div', { class: 'page' }, h('div', { class: 'empty' }, t('notFound'))), { title: t('notFound') })
}

function cardLink(href, ...children) {
  const hash = '#' + (href.startsWith('/') ? href : '/' + href)
  return h('a', { class: 'card clickable', href: hash }, ...children)
}

function attachPickerDismiss(overlay) {
  const onKey = (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    overlay.remove()
  }
  const orig = overlay.remove.bind(overlay)
  overlay.remove = () => {
    document.removeEventListener('keydown', onKey)
    orig()
  }
  document.addEventListener('keydown', onKey)
  return overlay
}

function navItem(href, ico, label, on) {
  return h('a', { href: '#' + href, class: on ? 'on' : '', 'aria-current': on ? 'page' : undefined },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, ico),
    label
  )
}

function shell(content, { stage = false, print = false, title } = {}) {
  applyDocumentChrome(title)
  const { parts } = parseHash()
  const tab = parts[0] || 'services'
  const app = h('div', { class: 'app-shell' + (stage ? ' is-stage' : '') + (print ? ' is-print' : '') })
  if (!stage && !print) {
    app.append(
      h('a', { class: 'skip-link', href: '#main' }, t('skipToContent')),
      h('header', { class: 'topbar' },
        h('img', { class: 'logo', src: `${BASE}icons/icon-192.png`, alt: 'CUPC' }),
        h('img', { class: 'wordmark', src: `${BASE}logo-wordmark.png`, alt: '' }),
        h('div', { class: 'titles' },
          h('span', { class: 'church' }, t('church')),
          h('h1', {}, title || t('appName'))
        ),
        h('div', { class: 'lang-toggle', role: 'group', 'aria-label': t('uiLanguage') },
          h('button', { class: state.settings.uiLang === 'en' ? 'on' : '', type: 'button', 'aria-pressed': state.settings.uiLang === 'en', onclick: async () => { state.settings.uiLang = 'en'; await persistSettings(); render() } }, 'EN'),
          h('button', { class: state.settings.uiLang === 'es' ? 'on' : '', type: 'button', 'aria-pressed': state.settings.uiLang === 'es', onclick: async () => { state.settings.uiLang = 'es'; await persistSettings(); render() } }, 'ES')
        )
      )
    )
    if (!state.online) {
      app.append(h('div', { class: 'offline-banner', role: 'status' }, t('offline')))
    }
    if (!sync.isConfigured(state.settings)) {
      app.append(
        h('div', { class: 'banner' },
          t('demoBanner'), ' ',
          h('a', { href: '#/settings' }, t('openSetup'))
        )
      )
    }
  }
  const main = stage || print ? content : h('main', { id: 'main' }, content)
  if (stage || print) content.id = content.id || 'main'
  app.append(main)
  if (!stage && !print) {
    app.append(
      h('nav', { class: 'bottom-nav', 'aria-label': t('appName') },
        navItem('/schedule', '📅', t('schedule'), tab === 'schedule'),
        navItem('/services', '🗓️', t('services'), tab === 'services' || !tab),
        navItem('/songs', '🎵', t('songs'), tab === 'songs'),
        navItem('/import', '📥', t('import'), tab === 'import'),
        navItem('/settings', '⚙️', t('settings'), tab === 'settings')
      )
    )
  }
  if (state.toast) app.append(h('div', { class: 'toast' }, state.toast))
  return app
}

function keyBadge(key, lg) {
  if (!key) return h('span', { class: 'key-badge empty' + (lg ? ' lg' : '') }, '—')
  return h('span', { class: 'key-badge' + (lg ? ' lg' : '') }, displayKey(key))
}

function songSearch(q) {
  const list = state.songs.slice().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
  return list.filter((song) => songMatchesQuery(song, q))
}

function displayArtist(song) {
  const a = String(song?.artist || '').trim()
  if (!a) return ''
  const lyrics = (song.sections || []).flatMap((s) => [...(s.linesEn || []), ...(s.linesEs || [])]).join('\n')
  if (lyrics && lyrics.toLowerCase().includes(a.toLowerCase())) return ''
  if (/^(the|his|her|your|our|el|la|los|las)\s/i.test(a) && a.split(/\s+/).length >= 4) return ''
  return a
}

function songMetaLine(song) {
  const bits = []
  const artist = displayArtist(song)
  if (artist) bits.push(artist)
  if (song.bpm) bits.push(`${song.bpm} BPM`)
  if (song.originalKey) bits.push(`${t('key')} ${displayKey(song.originalKey)}`)
  else bits.push(t('unsetKey'))
  return bits.join(' · ')
}

/* ---------- Pages ---------- */
function filterServices(q) {
  const needle = foldSearch(q)
  return state.services
    .filter((s) => !needle || foldSearch(`${s.name} ${s.leader} ${s.notes} ${s.subtitle || ''}`).includes(needle))
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
}

function serviceCard(svc) {
  return cardLink('/services/' + svc.id,
    h('div', { class: 'row spread' },
      h('div', { class: 'grow' },
        h('h3', { class: 'list-title' }, svc.name),
        h('div', { class: 'meta' }, [formatDate(svc.date) || '—', typeLabel(svc.type), svc.leader].filter(Boolean).join(' · '))
      ),
      h('div', { class: 'meta' }, `${svc.items?.length || 0}`)
    ),
    h('div', { class: 'chips' },
      ...(svc.items || []).slice(0, 6).map((it) => {
        const song = byId(state.songs, it.songId)
        return h('span', { class: 'chip' }, `${song?.title || '—'} ${it.key || song?.originalKey || ''}`.trim())
      })
    )
  )
}

function pageServices() {
  const initialQ = parseHash().query.q || ''
  const listHost = h('div', { class: 'search-results' })
  const search = h('input', {
    class: 'search',
    type: 'search',
    enterkeyhint: 'search',
    'data-field': 'search-services',
    placeholder: t('searchServices'),
    value: initialQ,
    'aria-label': t('searchServices')
  })
  const drawList = (query) => {
    const list = filterServices(query)
    clear(listHost)
    if (!list.length) listHost.append(h('div', { class: 'empty' }, t('emptyServices')))
    else list.forEach((svc) => listHost.append(serviceCard(svc)))
  }
  search.addEventListener('input', () => {
    const query = search.value
    drawList(query)
    replaceHashSilent(query ? `/services?q=${encodeURIComponent(query)}` : '/services')
  })
  drawList(initialQ)
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, t('services'))),
    h('div', { class: 'fab-row' },
      canBuildServices() ? h('button', { class: 'btn peach', type: 'button', onclick: () => go('/services/new') }, '+ ' + t('newService')) : null
    ),
    search,
    listHost
  )
  return shell(page, { title: t('services') })
}

function typeLabel(type) {
  return ({ sunday: t('typeSunday'), thursday: t('typeThursday'), event: t('typeEvent'), service: t('typeService'), adhoc: t('typeService') })[type] || type || ''
}

function pageServiceDetail(id) {
  const svc = byId(state.services, id)
  if (!svc) return notFoundPage()
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'meta' }, [formatDate(svc.date), typeLabel(svc.type), svc.leader].filter(Boolean).join(' · ')),
        h('h2', {}, svc.name)
      )
    ),
    h('div', { class: 'actions' },
      h('button', { class: 'btn peach', onclick: () => go('/services/' + svc.id + '/stage') }, t('stage')),
      canBuildServices() ? h('button', { class: 'btn secondary', onclick: () => go('/services/' + svc.id + '/edit') }, t('edit')) : null,
      canBuildServices() ? h('button', { class: 'btn secondary', onclick: () => duplicateService(svc) }, t('duplicate')) : null,
      h('button', { class: 'btn secondary', onclick: () => go('/services/' + svc.id + '/print') }, t('exportPdf')),
      h('button', { class: 'btn secondary', onclick: () => shareService(svc) }, t('share')),
      h('button', { class: 'btn secondary', onclick: () => copyServiceText(svc) }, t('whatsapp'))
    )
  )
  if (svc.subtitle) page.append(h('div', { class: 'meta' }, svc.subtitle))
  if (svc.notes) page.append(h('p', { class: 'help' }, svc.notes))
  page.append(renderRolesView(normalizeService(svc), t))
  page.append(h('h3', { style: { margin: '8px 0' } }, t('serviceSongs')))
  if (!svc.items?.length) page.append(h('div', { class: 'empty' }, t('emptySetlist')))
  ;(svc.items || []).forEach((item, idx) => {
    const song = byId(state.songs, item.songId)
    const body = [
      h('div', { class: 'row' },
        h('div', { class: 'meta', style: { width: '1.2em' } }, String(idx + 1)),
        keyBadge(item.key || song?.originalKey),
        h('div', { class: 'grow' },
          h('div', { class: 'list-title' }, song?.title || '—'),
          h('div', { class: 'meta' }, [item.lead, item.notes, song?.originalKey && item.key && item.key !== song.originalKey ? `${t('originalKey')} ${song.originalKey}` : ''].filter(Boolean).join(' · '))
        )
      )
    ]
    page.append(
      song
        ? cardLink('/songs/' + song.id + '?svc=' + svc.id + '&key=' + encodeURIComponent(item.key || ''), ...body)
        : h('div', { class: 'card' }, ...body)
    )
  })
  if (canBuildServices() || canDeleteService(svc)) {
    page.append(
      h('div', { class: 'actions' },
        canBuildServices() ? h('button', { class: 'btn', onclick: () => openAddSong(svc) }, '+ ' + t('addSong')) : null,
        canDeleteService(svc) ? h('button', { class: 'btn danger', onclick: () => removeService(svc.id) }, t('delete')) : null
      )
    )
  }
  return shell(page, { title: svc.name })
}

function openAddSong(svc) {
  const overlay = h('div', { class: 'picker', onclick: (e) => { if (e.target === overlay) overlay.remove() } })
  const qBox = h('input', { class: 'search', 'data-field': 'search-picker-songs', placeholder: t('searchSongs') })
  const list = h('div')
  const draw = () => {
    clear(list)
    const q = qBox.value
    for (const song of songSearch(q)) {
      list.append(
        h('div', { class: 'card clickable', onclick: async () => {
          svc.items = svc.items || []
          svc.items.push({ songId: song.id, key: song.originalKey || '', lead: '', notes: '' })
          await saveService(svc)
          overlay.remove()
          go('/services/' + svc.id)
        } }, song.title, ' ', h('span', { class: 'chip' }, song.originalKey || '—'))
      )
    }
  }
  qBox.addEventListener('input', draw)
  draw()
  overlay.append(
    h('div', { class: 'sheet' },
      h('h3', {}, t('fromLibrary')),
      qBox, list,
      canEditLibrary() ? h('button', { class: 'btn block', style: { marginTop: '12px' }, onclick: () => { overlay.remove(); go('/songs/new?svc=' + svc.id) } }, t('pasteNew')) : null,
      h('button', { class: 'btn ghost block', onclick: () => overlay.remove() }, t('close'))
    )
  )
  document.getElementById('app').append(attachPickerDismiss(overlay))
}

async function duplicateService(svc) {
  const copy = {
    ...structuredClone(svc),
    id: db.uid('service'),
    name: svc.name + ' (copy)',
    date: new Date().toISOString().slice(0, 10),
    createdBy: state.settings.userId || '',
    createdAt: db.nowIso(),
    updatedAt: db.nowIso()
  }
  await saveService(copy, { silent: true })
  go('/services/' + copy.id + '/edit')
  toast(t('duplicate'))
}

async function shareService(svc) {
  const songs = (svc.items || []).map((it) => byId(state.songs, it.songId)).filter(Boolean)
  const token = encodeSharePayload(svc, songs)
  const url = `${location.origin}${BASE}#/s/${token}`
  if (navigator.share) {
    try { await navigator.share({ title: svc.name, url, text: svc.name }); return } catch {}
  }
  await copyText(url)
  toast(t('linkCopied'))
}

async function copyServiceText(svc) {
  const text = serviceWhatsAppText(svc, songsById(), { lang: state.settings.lyricLang || 'both' })
  await copyText(text)
  toast(t('copied'))
}

function pageServiceEdit(id) {
  const isNew = id === 'new'
  if (!canBuildServices()) {
    return shell(
      h('div', { class: 'page' },
        h('div', { class: 'empty' },
          h('p', {}, t('viewOnlyServicesHint')),
          h('button', { class: 'btn secondary', type: 'button', onclick: () => go(isNew ? '/services' : '/services/' + id) }, t('close'))
        )
      ),
      { title: isNew ? t('newService') : t('edit') }
    )
  }
  const presetDate = isNew && /^\d{4}-\d{2}-\d{2}$/.test(parseHash().query.date || '') ? parseHash().query.date : ''
  const svc = isNew
    ? normalizeService({ id: db.uid('service'), name: '', date: presetDate || new Date().toISOString().slice(0, 10), type: 'service', leader: '', notes: '', items: [], createdAt: db.nowIso() })
    : normalizeService(structuredClone(byId(state.services, id) || null))
  if (!svc || !svc.id) return notFoundPage()
  const name = h('input', { 'data-field': 'service-name', value: svc.name, placeholder: t('untitledService') })
  const date = h('input', { type: 'date', 'data-field': 'service-date', value: svc.date || '' })
  const type = h('select', {},
    ...SERVICE_TYPES.map((v) => h('option', { value: v, selected: svc.type === v }, typeLabel(v)))
  )
  const notes = h('textarea', { 'data-field': 'service-notes', value: svc.notes || '', style: { minHeight: '80px' } })
  const roles = mountRolesFields({ svc, members: state.members, t })
  const itemsBox = h('div')

  const redrawItems = () => {
    clear(itemsBox)
    ;(svc.items || []).forEach((item, idx) => {
      const song = byId(state.songs, item.songId)
      const keySel = keySelect(item.key || song?.originalKey || '')
      keySel.addEventListener('change', () => { item.key = keySel.value })
      const lead = h('input', { 'data-field': 'item-lead', value: item.lead || '', placeholder: t('lead') })
      lead.addEventListener('input', () => { item.lead = lead.value })
      itemsBox.append(
        h('div', { class: 'card' },
          h('div', { class: 'row spread' },
            h('strong', {}, `${idx + 1}. ${song?.title || '—'}`),
            h('button', { class: 'btn ghost', type: 'button', onclick: () => { svc.items.splice(idx, 1); redrawItems() } }, t('remove'))
          ),
          h('div', { class: 'grid-2', style: { marginTop: '8px' } },
            h('div', { class: 'field' }, h('label', {}, t('overrideKey')), keySel),
            h('div', { class: 'field' }, h('label', {}, t('lead')), lead)
          )
        )
      )
    })
    itemsBox.append(h('button', { class: 'btn secondary', type: 'button', onclick: () => {
      const overlayParent = document.getElementById('app')
      const picker = h('div', { class: 'picker', onclick: (e) => { if (e.target === picker) picker.remove() } })
      const box = h('div')
      for (const song of songSearch('')) {
        box.append(h('div', { class: 'card clickable', onclick: () => {
          svc.items = svc.items || []
          svc.items.push({ songId: song.id, key: song.originalKey || '', lead: '', notes: '' })
          picker.remove()
          redrawItems()
        } }, song.title))
      }
      picker.append(h('div', { class: 'sheet' }, h('h3', {}, t('addSong')), box, h('button', { class: 'btn ghost block', onclick: () => picker.remove() }, t('close'))))
      overlayParent.append(attachPickerDismiss(picker))
    } }, '+ ' + t('addSong')))
  }
  redrawItems()

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, isNew ? t('newService') : t('edit'))),
    h('div', { class: 'field' }, h('label', {}, t('name')), name),
    h('div', { class: 'grid-2' },
      h('div', { class: 'field' }, h('label', {}, t('date')), date),
      h('div', { class: 'field' }, h('label', {}, t('type')), type)
    ),
    roles.el,
    h('div', { class: 'field' }, h('label', {}, t('notes')), notes),
    h('h3', {}, t('serviceSongs')),
    itemsBox,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: async () => {
        svc.name = name.value.trim() || t('untitledService')
        svc.date = date.value
        svc.type = type.value
        Object.assign(svc, roles.read())
        svc.notes = notes.value
        state.members = roles.nextMembers(state.members)
        await db.setMeta('members', state.members)
        await saveService(svc)
        go('/services/' + svc.id)
      } }, t('save')),
      h('button', { class: 'btn secondary', onclick: () => go(isNew ? '/services' : '/services/' + svc.id) }, t('cancel'))
    )
  )
  return shell(page, { title: isNew ? t('newService') : t('edit') })
}

function keySelect(current) {
  const val = displayKey(current) === '—' ? '' : displayKey(current)
  const keys = ALL_SONG_KEYS
  const opts = [h('option', { value: '' }, '—'), ...keys.map((k) => h('option', { value: k, selected: k === val }, k))]
  if (val && !keys.includes(val)) opts.push(h('option', { value: val, selected: true }, val))
  return h('select', {}, ...opts)
}

function songCard(song) {
  return cardLink('/songs/' + song.id,
    h('div', { class: 'row' },
      keyBadge(song.originalKey),
      h('div', { class: 'grow' },
        h('h3', { class: 'list-title' }, song.title),
        h('div', { class: 'meta' }, songMetaLine(song))
      )
    )
  )
}

function pageSongs() {
  const initialQ = parseHash().query.q || ''
  const listHost = h('div', { class: 'search-results' })
  const countEl = h('div', { class: 'list-count meta' })
  const search = h('input', {
    class: 'search',
    type: 'search',
    enterkeyhint: 'search',
    'data-field': 'search-songs',
    placeholder: t('searchSongs'),
    value: initialQ,
    'aria-label': t('searchSongs')
  })
  const drawList = (query) => {
    const list = songSearch(query)
    clear(listHost)
    const q = (query || '').trim()
    countEl.textContent = q
      ? (list.length ? t('nMatches', { n: list.length }) : t('noResults'))
      : t('nSongs', { n: list.length })
    if (!list.length) {
      listHost.append(h('div', { class: 'empty' }, q ? t('noResultsHint', { q }) : t('emptySongs')))
    } else {
      list.forEach((song) => listHost.append(songCard(song)))
    }
  }
  search.addEventListener('input', () => {
    const query = search.value
    drawList(query)
    replaceHashSilent(query ? `/songs?q=${encodeURIComponent(query)}` : '/songs')
  })
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault()
  })
  drawList(initialQ)
  const page = h('div', { class: 'page songs-page' },
    h('div', { class: 'page-head songs-head' }, h('h2', {}, t('songs'))),
    h('div', { class: 'songs-toolbar' },
      search,
      h('div', { class: 'songs-toolbar-row' },
        h('div', { class: 'fab-row' },
          canEditLibrary() ? h('button', { class: 'btn peach', type: 'button', onclick: () => go('/songs/new') }, '+ ' + t('newSong')) : null,
          canEditLibrary() ? h('button', { class: 'btn secondary', type: 'button', onclick: () => go('/import') }, t('import')) : null
        ),
        countEl
      )
    ),
    listHost
  )
  return shell(page, { title: t('songs') })
}

function songViewHash(id, { key, svc } = {}) {
  const q = new URLSearchParams()
  if (svc) q.set('svc', svc)
  if (key) q.set('key', key)
  const s = q.toString()
  return '/songs/' + id + (s ? '?' + s : '')
}

function pageSongDetail(id) {
  const song = byId(state.songs, id)
  if (!song) {
    return shell(
      h('div', { class: 'page songs-page' },
        h('div', { class: 'empty song-not-found' },
          h('h2', {}, t('songNotFound')),
          h('p', { class: 'meta' }, t('songNotFoundHint')),
          h('button', { class: 'btn secondary', type: 'button', onclick: () => go('/songs') }, t('backToSongs'))
        )
      ),
      { title: t('songNotFound') }
    )
  }
  const q = parseHash().query
  let target = q.key || song.originalKey || ''
  const svc = q.svc ? byId(state.services, q.svc) : null
  const langWrap = { lang: state.settings.lyricLang || 'both' }

  const lyricsHost = h('div', { class: 'lyrics-host' })
  const capoEl = h('div', { class: 'help' })
  const noKeyHint = h('p', { class: 'help no-key-hint' })
  const curKey = h('div', { class: 'list-title', id: 'cur-key' }, target ? displayKey(target) : t('unsetKey'))
  const keyCaption = h('div', { class: 'meta' }, song.originalKey ? t('targetKey') : t('unsetKey'))
  const keyLabel = h('div', { class: 'row song-key-row' }, keyBadge(target, true), h('div', {}, keyCaption, curKey))

  const syncKeyUi = () => {
    curKey.textContent = target ? displayKey(target) : t('unsetKey')
    keyCaption.textContent = song.originalKey ? t('targetKey') : t('unsetKey')
    keyLabel.replaceChild(keyBadge(target, true), keyLabel.firstChild)
    noKeyHint.textContent = song.originalKey ? '' : t('noKeyHint')
    noKeyHint.hidden = !!song.originalKey
    const on = keys.querySelector('.key-chip.on')
    if (on && typeof on.scrollIntoView === 'function') {
      on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
    }
    replaceHashSilent(songViewHash(song.id, { key: target || '', svc: q.svc || '' }))
  }

  const drawLyrics = () => {
    const from = song.originalKey || ''
    const steps = from && target ? stepsBetween(from, target) : 0
    const useFlats = preferFlatsFor(target || from || 'C')
    const capo = song.originalKey && target ? capoSuggestion(song.originalKey, target) : { text: '' }
    capoEl.textContent = capo.text ? `${t('capo')}: ${capo.text}` : ''
    syncKeyUi()
    clear(lyricsHost)
    lyricsHost.append(renderLyrics(song, {
      lang: langWrap.lang,
      layout: langWrap.lang === 'both' ? 'side' : (state.settings.layout || 'stack'),
      showChords: state.settings.showChords !== false,
      steps,
      useFlats
    }))
  }

  const keys = h('div', { class: 'keys', 'aria-label': t('key') },
    ...COMMON_KEYS.map((k) => {
      const b = h('button', {
        class: 'key-chip' + (k === displayKey(target) ? ' on' : ''),
        type: 'button',
        onclick: () => setTarget(k)
      }, k)
      return b
    })
  )

  const setTarget = (next) => {
    target = next || ''
    ;[...keys.children].forEach((c) => c.classList.toggle('on', !!target && c.textContent === displayKey(target)))
    drawLyrics()
  }

  const page = h('div', { class: 'page song-view' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        displayArtist(song) ? h('div', { class: 'meta' }, displayArtist(song)) : null,
        h('h2', {}, song.title)
      )
    ),
    svc ? h('div', { class: 'meta' }, svc.name) : null,
    keyLabel,
    noKeyHint,
    h('div', { class: 'transpose-bar' },
      h('button', { class: 'step-btn', type: 'button', 'aria-label': '−', onclick: () => shiftKey(-1) }, '−'),
      h('button', { class: 'step-btn', type: 'button', 'aria-label': '+', onclick: () => shiftKey(1) }, '+'),
      keys,
      h('button', { class: 'btn ghost', type: 'button', onclick: () => setTarget(song.originalKey || '') }, t('resetKey'))
    ),
    capoEl,
    h('div', { class: 'row spread lang-row' },
      h('div', { class: 'seg', role: 'group', 'aria-label': t('language') },
        ...['es', 'en', 'both'].map((v) => h('button', {
          class: (state.settings.lyricLang || 'both') === v ? 'on' : '',
          type: 'button',
          'aria-pressed': (state.settings.lyricLang || 'both') === v,
          onclick: async () => {
            state.settings.lyricLang = v
            langWrap.lang = v
            await persistSettings()
            page.querySelectorAll('.seg button').forEach((b, i) => {
              const on = ['es', 'en', 'both'][i] === v
              b.classList.toggle('on', on)
              b.setAttribute('aria-pressed', String(on))
            })
            drawLyrics()
          }
        }, v === 'both' ? t('langBoth') : v === 'en' ? t('langEn') : t('langEs')))
      ),
      h('label', { class: 'meta show-chords' },
        h('input', { type: 'checkbox', checked: state.settings.showChords !== false, onchange: async (e) => { state.settings.showChords = e.target.checked; await persistSettings(); drawLyrics() } }),
        ' ', t('showChords')
      )
    ),
    lyricsHost,
    canEditLibrary() ? setOriginalKeyCard(song) : null,
    h('div', { class: 'actions' },
      canEditLibrary() ? h('button', { class: 'btn secondary', onclick: () => go('/songs/' + song.id + '/edit') }, t('edit')) : null,
      h('button', { class: 'btn secondary', type: 'button', onclick: async () => {
        const from = song.originalKey || ''
        const steps = from && target ? stepsBetween(from, target) : 0
        let text = renderSongPlain(song, { lang: langWrap.lang, steps, useFlats: preferFlatsFor(target || from || 'C') })
        if (state.settings.showChords === false) text = text.replace(/\[(?!ES\]|EN\])[^\]]+\]/g, '')
        await copyText(text ? text + '\n' : '')
        toast(t('copied'))
      } }, t('copyText')),
      canEditLibrary() ? h('button', { class: 'btn danger', onclick: () => removeSong(song.id) }, t('delete')) : null
    ),
    song.notes ? h('p', { class: 'help' }, song.notes) : null
  )

  function shiftKey(delta) {
    const cur = displayKey(target)
    const i = COMMON_KEYS.indexOf(cur)
    const idx = i < 0 ? 0 : (i + delta + COMMON_KEYS.length) % COMMON_KEYS.length
    setTarget(COMMON_KEYS[idx])
  }
  drawLyrics()
  return shell(page, { title: song.title })
}


async function applyOriginalKeyChange(song, newKey, mode) {
  const from = song.originalKey || ''
  const to = newKey || ''
  if (to && from && mode === 'transpose' && displayKey(from) !== displayKey(to)) {
    const steps = stepsBetween(from, to)
    song.sections = transposeSections(song.sections, steps, preferFlatsFor(to))
  }
  song.originalKey = to
  await saveSong(song)
  toast(t('keySaved'))
}

function setOriginalKeyCard(song) {
  const sel = keySelect(song.originalKey || '')
  const modeWrap = h('div', { class: 'radio-row' },
    h('label', {}, h('input', { type: 'radio', name: 'keymode-' + song.id, value: 'relabel', checked: true }), ' ', t('relabelKey')),
    h('label', {}, h('input', { type: 'radio', name: 'keymode-' + song.id, value: 'transpose' }), ' ', t('transposeStored'))
  )
  return h('div', { class: 'card key-set' },
    h('h3', {}, t('setOriginalKey')),
    h('div', { class: 'field' }, h('label', {}, t('originalKey')), sel),
    modeWrap,
    h('button', { class: 'btn secondary', type: 'button', onclick: async () => {
      const mode = modeWrap.querySelector('input:checked')?.value || 'relabel'
      await applyOriginalKeyChange(song, sel.value, mode)
      go('/songs/' + song.id, { replace: true })
      render()
    } }, t('save'))
  )
}

function viewOnlyLibraryPage(title) {
  return shell(
    h('div', { class: 'page' },
      h('div', { class: 'empty' },
        h('h2', {}, t('viewOnlySongsTitle')),
        h('p', { class: 'meta' }, t('viewOnlySongsHint')),
        h('div', { class: 'actions', style: { justifyContent: 'center', marginTop: '14px' } },
          h('button', { class: 'btn secondary', type: 'button', onclick: () => go('/songs') }, t('backToSongs')),
          canBuildServices() ? h('button', { class: 'btn peach', type: 'button', onclick: () => go('/services/new') }, '+ ' + t('newService')) : null
        )
      )
    ),
    { title }
  )
}

function pageSongEdit(id) {
  const isNew = id === 'new'
  if (!canEditLibrary()) return viewOnlyLibraryPage(isNew ? t('newSong') : t('edit'))
  const existing = isNew ? null : byId(state.songs, id)
  if (!isNew && !existing) return notFoundPage()
  const song = existing ? structuredClone(existing) : {
    id: db.uid('song'), title: '', artist: '', originalKey: '', bpm: '', notes: '', sections: [], createdAt: db.nowIso()
  }
  const title = h('input', { 'data-field': 'song-title', value: song.title, placeholder: t('untitled') })
  const artist = h('input', { 'data-field': 'song-artist', value: song.artist || '' })
  const key = keySelect(song.originalKey || '')
  const bpm = h('input', { 'data-field': 'song-bpm', value: song.bpm || '', inputmode: 'numeric', placeholder: '—' })
  const notes = h('textarea', { 'data-field': 'song-notes', value: song.notes || '', style: { minHeight: '70px' } })
  const pasteAll = h('textarea', { 'data-field': 'song-paste', placeholder: t('pasteHint'), style: { minHeight: '120px' } })
  const es = h('textarea', { 'data-field': 'song-lyrics-es', value: sectionsToPaste(song.sections, 'es'), placeholder: t('lyricsEs') })
  const en = h('textarea', { 'data-field': 'song-lyrics-en', value: sectionsToPaste(song.sections, 'en'), placeholder: t('lyricsEn') })
  const formatHost = h('div', { class: 'format-preview', hidden: true, 'data-field': 'format-preview' })
  let formatSnapshot = null

  const showFormatPreview = (songs) => {
    formatSnapshot = {
      paste: pasteAll.value,
      es: es.value,
      en: en.value,
      title: title.value,
      key: key.value,
      artist: artist.value,
      notes: notes.value,
      songs
    }
    clear(formatHost)
    formatHost.hidden = false
    formatHost.append(
      h('div', { class: 'format-preview-head' }, t('formatPreviewTitle')),
      h('p', { class: 'help' }, t('formatPreviewHint')),
      ...songs.map((s) => h('div', { class: 'card format-song-card' },
        h('div', { class: 'list-title' }, s.title || t('untitled'), s.originalKey ? ` (${s.originalKey})` : ''),
        h('pre', { class: 'format-pre' }, previewPlain(s))
      )),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', 'data-field': 'format-accept', onclick: acceptFormat }, t('formatAccept')),
        h('button', { class: 'btn secondary', type: 'button', 'data-field': 'format-undo', onclick: undoFormat }, t('formatUndo'))
      )
    )
  }

  const acceptFormat = () => {
    const songs = formatSnapshot?.songs || []
    const s = songs[0]
    if (!s) { formatHost.hidden = true; return }
    if (!title.value.trim() && s.title) title.value = s.title
    if (!key.value && s.originalKey) {
      key.value = s.originalKey
      try { key.dispatchEvent(new Event('change')) } catch { /* ignore */ }
    }
    if (!artist.value.trim() && s.artist) artist.value = s.artist
    if (s.notes && !notes.value.includes(s.notes)) notes.value = [notes.value, s.notes].filter(Boolean).join('\n')
    es.value = sectionsToPaste(s.sections, 'es')
    en.value = sectionsToPaste(s.sections, 'en')
    formatHost.hidden = true
  }

  const undoFormat = () => {
    if (formatSnapshot) {
      pasteAll.value = formatSnapshot.paste
      es.value = formatSnapshot.es
      en.value = formatSnapshot.en
      title.value = formatSnapshot.title
      key.value = formatSnapshot.key
      artist.value = formatSnapshot.artist
      notes.value = formatSnapshot.notes
    }
    formatHost.hidden = true
    formatSnapshot = null
  }

  const runFormat = (fromPaste) => {
    const rawPaste = pasteAll.value.trim() && !es.value.trim() && !en.value.trim()
    let songs
    if (rawPaste) {
      songs = formatSongsFromText(pasteAll.value, {
        title: title.value.trim(),
        originalKey: key.value,
        artist: artist.value.trim(),
        notes: notes.value,
        library: state.songs
      }).songs
    } else if (es.value.trim() || en.value.trim() || (fromPaste && pasteAll.value.trim())) {
      const sourceEs = es.value.trim() ? es.value : (fromPaste && !en.value.trim() ? pasteAll.value : '')
      const sourceEn = en.value.trim() ? en.value : ''
      const raw = (!es.value.trim() && !en.value.trim() && pasteAll.value.trim()) ? pasteAll.value : null
      if (raw) {
        songs = formatSongsFromText(raw, {
          title: title.value.trim(),
          originalKey: key.value,
          artist: artist.value.trim(),
          notes: notes.value,
          library: state.songs
        }).songs
      } else {
        songs = [formatEditorLyrics({
          esText: sourceEs,
          enText: sourceEn,
          title: title.value,
          originalKey: key.value,
          artist: artist.value,
          notes: notes.value,
          library: state.songs
        }).song]
      }
    }
    if (!songs?.length) return
    showFormatPreview(songs)
  }

  for (const box of [pasteAll, es, en]) {
    box.addEventListener('paste', () => {
      setTimeout(() => runFormat(true), 0)
    })
  }

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, isNew ? t('newSong') : t('edit'))),
    h('div', { class: 'field' }, h('label', {}, t('title')), title),
    h('div', { class: 'grid-2' },
      h('div', { class: 'field' }, h('label', {}, t('originalKey')), key),
      h('div', { class: 'field' }, h('label', {}, t('bpm')), bpm)
    ),
    !isNew ? h('div', { class: 'radio-row field' },
      h('label', {}, h('input', { type: 'radio', name: 'keymode', value: 'relabel', checked: true }), ' ', t('relabelKey')),
      h('label', {}, h('input', { type: 'radio', name: 'keymode', value: 'transpose' }), ' ', t('transposeStored'))
    ) : null,
    h('div', { class: 'field' }, h('label', {}, t('artist')), artist),
    isNew ? h('div', { class: 'field' }, h('label', {}, t('pasteLyrics')), pasteAll, h('div', { class: 'help' }, t('pasteHint'))) : null,
    h('div', { class: 'field' }, h('label', {}, t('lyricsEs')), es),
    h('div', { class: 'field' }, h('label', {}, t('lyricsEn')), en),
    h('div', { class: 'format-toolbar' },
      h('button', { class: 'btn secondary', type: 'button', 'data-field': 'format-lyrics', onclick: () => runFormat(false) }, t('formatLyrics'))
    ),
    formatHost,
    h('div', { class: 'field' }, h('label', {}, t('notes')), notes),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: async () => onSave() }, t('save')),
      h('button', { class: 'btn secondary', type: 'button', onclick: () => go(isNew ? '/songs' : '/songs/' + song.id) }, t('cancel'))
    )
  )

  async function onSave() {
    if (isNew && pasteAll.value.trim() && !es.value.trim() && !en.value.trim()) {
      const parsed = formatSongsFromText(pasteAll.value, {
        title: title.value.trim(),
        originalKey: key.value,
        artist: artist.value.trim(),
        notes: notes.value,
        library: state.songs
      }).songs.map(stripFormatMeta)
      if (parsed[0]) {
        Object.assign(song, {
          title: title.value.trim() || parsed[0].title,
          originalKey: key.value || parsed[0].originalKey,
          artist: artist.value.trim() || parsed[0].artist || '',
          bpm: bpm.value.trim() || parsed[0].bpm || '',
          notes: notes.value || parsed[0].notes || '',
          sections: parsed[0].sections
        })
        // If multiple songs were pasted, import them all
        if (parsed.length > 1) {
          for (const p of parsed) {
            const rec = {
              id: p === parsed[0] ? song.id : db.uid('song'),
              title: p.title,
              artist: p.artist || '',
              originalKey: p.originalKey,
              bpm: p.bpm || '',
              notes: p.notes || notes.value,
              sections: p.sections,
              createdAt: db.nowIso(),
              updatedAt: db.nowIso()
            }
            await saveSong(rec, { silent: true })
          }
          toast(t('importN', { n: parsed.length }))
          const svcId = parseHash().query.svc
          if (svcId) {
            const svc = byId(state.services, svcId)
            if (svc) {
              svc.items = svc.items || []
              for (const p of parsed) {
                const rec = state.songs.find((s) => s.title === p.title && s.originalKey === p.originalKey)
                if (rec && !svc.items.some((it) => it.songId === rec.id)) {
                  svc.items.push({ songId: rec.id, key: rec.originalKey || '', lead: '', notes: '' })
                }
              }
              await saveService(svc, { silent: true })
              go('/services/' + svc.id)
              return
            }
          }
          go('/songs')
          return
        }
      }
    } else {
      song.title = title.value.trim() || t('untitled')
      song.artist = artist.value.trim()
      const mode = page.querySelector('input[name=keymode]:checked')?.value || 'relabel'
      const fromKey = existing?.originalKey || ''
      if (!isNew && key.value && fromKey && mode === 'transpose' && displayKey(fromKey) !== displayKey(key.value)) {
        const steps = stepsBetween(fromKey, key.value)
        const parsed = formatEditorLyrics({
          esText: es.value, enText: en.value, title: title.value, originalKey: key.value,
          artist: artist.value, notes: notes.value, library: state.songs
        }).song
        song.sections = transposeSections(parsed.sections, steps, preferFlatsFor(key.value))
        if (!song.artist) song.artist = parsed.artist || ''
        if (parsed.notes && !notes.value) song.notes = parsed.notes
      } else {
        const formatted = formatEditorLyrics({
          esText: es.value, enText: en.value, title: title.value, originalKey: key.value,
          artist: artist.value, notes: notes.value, library: state.songs
        }).song
        song.sections = formatted.sections
        if (!artist.value.trim() && formatted.artist) song.artist = formatted.artist
        if (!notes.value.trim() && formatted.notes) song.notes = formatted.notes
      }
      song.originalKey = key.value
      song.bpm = bpm.value.trim() || song.bpm || ''
      if (!song.notes) song.notes = notes.value
    }
    if (!song.title) song.title = t('untitled')
    await saveSong(song)
    const svcId = parseHash().query.svc
    if (svcId) {
      const svc = byId(state.services, svcId)
      if (svc) {
        svc.items = svc.items || []
        if (!svc.items.some((it) => it.songId === song.id)) {
          svc.items.push({ songId: song.id, key: song.originalKey || '', lead: '', notes: '' })
          await saveService(svc, { silent: true })
        }
        go('/services/' + svc.id)
        return
      }
    }
    go('/songs/' + song.id)
  }

  return shell(page, { title: isNew ? t('newSong') : t('edit') })
}

function foldTitle(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function findSongByTitle(title) {
  const k = foldTitle(title)
  if (!k) return null
  return state.songs.find((s) => foldTitle(s.title) === k) || null
}

function pageImport() {
  if (!canEditLibrary()) return viewOnlyLibraryPage(t('import'))
  const ta = h('textarea', { 'data-field': 'import-paste', placeholder: t('importPasteHint') })
  const preview = h('div')
  const fileInput = h('input', { type: 'file', accept: '.pdf,.docx,.txt,.md,.json,text/plain,application/pdf,application/json', multiple: true, style: { display: 'none' } })

  const showPreview = (songs, sourceLabel) => {
    const formatted = (songs || []).some((s) => s && s._formatAction)
      ? songs
      : formatImportedSongs(songs || [], { library: state.songs })
    const summary = formatSummary(formatted)
    state.importPreview = formatted
    clear(preview)
    preview.append(h('h3', {}, t('preview') + (sourceLabel ? ' — ' + sourceLabel : '')))
    if (formatted.length) {
      preview.append(h('div', { class: 'format-banner', 'data-field': 'import-format-summary' },
        summary.formatted
          ? t('formatSummary', { n: summary.formatted })
          : t('formatUnchanged')
      ))
    }
    if (!formatted.length) {
      preview.append(h('p', { class: 'muted' }, t('noResults')))
      return
    }
    const items = formatted.map((s) => {
      const existing = findSongByTitle(s.title)
      return { song: s, existing, selected: !existing, check: null }
    })
    const merge = h('input', { type: 'checkbox' })
    const count = () => items.filter((it) => it.selected).length
    const importBtn = h('button', { class: 'btn block' }, t('importN', { n: count() }))
    const redrawBtn = () => {
      importBtn.textContent = t('importN', { n: count() })
      importBtn.disabled = count() === 0
    }
    importBtn.addEventListener('click', () => {
      const chosen = items.filter((it) => it.selected).map((it) => ({ ...it.song, existing: it.existing }))
      commitImport(chosen, { merge: merge.checked })
    })
    const list = h('div')
    const drawList = () => {
      clear(list)
      items.forEach((it) => {
        const box = h('input', { type: 'checkbox', checked: it.selected })
        box.addEventListener('change', () => { it.selected = box.checked; redrawBtn() })
        it.check = box
        const meta = `${it.song.sections?.length || 0} ${t('sections')}`
        const extra = [it.song.artist, it.song.originalKey && (t('key') + ' ' + it.song.originalKey), it.song.ccli && ('CCLI ' + it.song.ccli)].filter(Boolean).join(' · ')
        list.append(
          h('label', { class: 'preview-song' },
            box,
            keyBadge(it.song.originalKey),
            h('div', { class: 'grow' },
              h('div', { class: 'row' },
                h('strong', {}, it.song.title),
                it.existing ? h('span', { class: 'chip dup-badge' }, t('alreadyInLibrary')) : null,
                it.song._formatted ? h('span', { class: 'chip' }, t('formattedChip')) : null
              ),
              h('div', { class: 'meta' }, extra || meta)
            )
          )
        )
      })
    }
    drawList()
    preview.append(
      h('div', { class: 'preview-toolbar' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { items.forEach((it) => { it.selected = true; if (it.check) it.check.checked = true }); redrawBtn() } }, t('selectAll')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { items.forEach((it) => { it.selected = !it.existing; if (it.check) it.check.checked = it.selected }); redrawBtn() } }, t('selectNew'))
      ),
      h('label', { class: 'merge-row' }, merge, ' ', t('mergeDuplicates')),
      list,
      importBtn
    )
    redrawBtn()
  }

  fileInput.addEventListener('change', async () => {
    if (!fileInput.files?.length) return
    preview.textContent = '…'
    const results = await importFilesToSongs(fileInput.files)
    const songs = results.flatMap((r) => r.songs)
    const errors = results.filter((r) => r.error)
    showPreview(songs, results.map((r) => r.file).join(', '))
    if (errors.length) preview.prepend(h('p', { class: 'help' }, errors.map((e) => `${e.file}: ${e.error}`).join('\n')))
  })

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, t('import'))),
    h('div', { class: 'field' },
      h('label', {}, t('pasteLyrics')),
      ta,
      h('div', { class: 'help' }, t('importPasteHint'))
    ),
    h('button', { class: 'btn secondary', onclick: () => {
      try {
        const result = formatSongsFromText(ta.value, { allowVideoPsalm: true, library: state.songs })
        showPreview(result.songs, t('pasteLyrics'))
      } catch (err) {
        showPreview([], t('pasteLyrics'))
        preview.prepend(h('p', { class: 'help' }, err.message || String(err)))
      }
    } }, t('preview')),
    h('hr', { class: 'sep' }),
    h('label', { class: 'file-drop', onclick: () => fileInput.click() },
      h('div', {}, t('importFiles')),
      h('div', { class: 'help' }, t('importFilesHint'))
    ),
    fileInput,
    preview
  )
  return shell(page, { title: t('import') })
}

async function commitImport(songs, { merge = false } = {}) {
  let n = 0
  for (const p of songs) {
    const existing = p.existing || findSongByTitle(p.title)
    if (existing && merge) {
      existing.title = p.title || existing.title
      existing.artist = p.artist || existing.artist
      existing.originalKey = p.originalKey || existing.originalKey
      existing.bpm = p.bpm || existing.bpm
      existing.notes = p.notes || existing.notes
      existing.sections = p.sections
      await saveSong(existing, { silent: true })
      n++
      continue
    }
    const rec = stripFormatMeta({
      id: db.uid('song'),
      title: p.title,
      artist: p.artist || '',
      originalKey: p.originalKey || '',
      bpm: p.bpm || '',
      notes: p.notes || '',
      sections: p.sections,
      createdAt: db.nowIso(),
      updatedAt: db.nowIso()
    })
    await saveSong(rec, { silent: true })
    n++
  }
  toast(t('importN', { n }))
  go('/songs')
}

function pageStage(id) {
  const svc = byId(state.services, id)
  if (!svc) return notFoundPage()
  const items = svc.items || []
  let idx = Number(parseHash().query.i || 0)
  if (idx < 0) idx = 0
  if (idx >= items.length) idx = Math.max(0, items.length - 1)
  const item = items[idx]
  const song = item ? byId(state.songs, item.songId) : null
  const key = item?.key || song?.originalKey || ''
  const steps = song ? stepsBetween(song.originalKey || key, key) : 0
  const useFlats = preferFlatsFor(key)
  let lang = state.settings.lyricLang || 'both'

  const lyricsHost = h('div', { class: 'lyrics' })
  const draw = () => {
    clear(lyricsHost)
    if (!song) { lyricsHost.append(h('p', {}, '—')); return }
    lyricsHost.append(renderLyrics(song, { lang, layout: 'stack', showChords: state.settings.showChords !== false, steps, useFlats }))
  }
  draw()

  const goIdx = (n) => {
    const next = Math.max(0, Math.min(items.length - 1, n))
    go('/services/' + svc.id + '/stage?i=' + next, { replace: true })
  }

  const root = h('div', { class: 'stage', style: { '--stage-size': state.stageSize + 'px' } },
    h('div', { class: 'stage-top' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('closeStage'), onclick: () => { releaseWake(); go('/services/' + svc.id) } }, '✕'),
      h('div', { class: 'grow' },
        h('div', { class: 'meta' }, `${idx + 1} / ${items.length} · ${svc.name}`),
        h('h2', {}, song?.title || '—')
      ),
      keyBadge(key, true)
    ),
    h('div', { class: 'row spread' },
      h('div', { class: 'seg' },
        ...['es', 'en', 'both'].map((v) => h('button', {
          class: lang === v ? 'on' : '',
          type: 'button',
          'aria-pressed': lang === v,
          onclick: function () {
            lang = v
            this.parentElement.querySelectorAll('button').forEach((b) => {
              const on = b === this
              b.classList.toggle('on', on)
              b.setAttribute('aria-pressed', String(on))
            })
            draw()
          }
        }, v === 'both' ? t('langBoth') : v.toUpperCase()))
      ),
      h('div', {},
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('smallerText'), onclick: () => { state.stageSize = Math.max(18, state.stageSize - 2); root.style.setProperty('--stage-size', state.stageSize + 'px') } }, 'A−'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': t('largerText'), onclick: () => { state.stageSize = Math.min(48, state.stageSize + 2); root.style.setProperty('--stage-size', state.stageSize + 'px') } }, 'A+')
      )
    ),
    lyricsHost,
    h('div', { class: 'stage-bot' },
      h('button', { class: 'btn secondary', disabled: idx === 0, onclick: () => goIdx(idx - 1) }, '‹ ' + t('prev')),
      h('div', { class: 'grow meta', style: { textAlign: 'center' } }, t('screenAwake')),
      h('button', { class: 'btn peach', disabled: idx >= items.length - 1, onclick: () => goIdx(idx + 1) }, t('next') + ' ›')
    )
  )

  let startX = 0
  root.addEventListener('touchstart', (e) => { startX = e.changedTouches[0].clientX }, { passive: true })
  root.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - startX
    if (dx > 50) goIdx(idx - 1)
    if (dx < -50) goIdx(idx + 1)
  }, { passive: true })

  requestWake()
  return shell(root, { stage: true, title: song?.title })
}

async function requestWake() {
  try {
    if (navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen')
      wakeLock.addEventListener('release', () => { wakeLock = null })
    }
  } catch { /* not allowed */ }
}
async function releaseWake() {
  try { await wakeLock?.release() } catch {}
  wakeLock = null
}

function pagePrint(id) {
  const svc = byId(state.services, id)
  if (!svc) return notFoundPage()
  const map = songsById()
  const root = h('div', { class: 'print-root' },
    h('div', { class: 'no-print actions' },
      h('button', { class: 'btn', onclick: () => window.print() }, t('exportPdf')),
      h('button', { class: 'btn secondary', onclick: () => go('/services/' + svc.id) }, t('close'))
    ),
    h('h1', {}, svc.name),
    h('p', {}, [formatDate(svc.date), typeLabel(svc.type), svc.subtitle].filter(Boolean).join(' · ')),
    renderRolesView(normalizeService(svc), t),
    svc.notes ? h('p', {}, svc.notes) : null,
    h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, t('title')), h('th', {}, t('key')), h('th', {}, t('lead')))),
      h('tbody', {},
        ...(svc.items || []).map((it) => {
          const song = map[it.songId]
          return h('tr', {}, h('td', {}, song?.title || '—'), h('td', {}, it.key || song?.originalKey || ''), h('td', {}, it.lead || ''))
        })
      )
    )
  )
  for (const it of svc.items || []) {
    const song = map[it.songId]
    if (!song) continue
    const key = it.key || song.originalKey || ''
    const steps = stepsBetween(song.originalKey || key, key)
    root.append(h('h2', { class: 'song-title' }, `${song.title}${key ? ' (' + key + ')' : ''}`))
    root.append(renderLyrics(song, { lang: state.settings.lyricLang || 'both', layout: 'stack', showChords: true, steps, useFlats: preferFlatsFor(key) }))
  }
  return shell(root, { print: true, title: svc.name })
}


async function persistMembers() {
  await db.setMeta('members', state.members)
  if (sync.isConfigured(state.settings) && state.settings.teamId && canEditLibrary()) {
    for (const m of state.members) {
      try { await sync.pushMember(state.settings, m) } catch (e) { console.warn(e) }
    }
  }
}

async function persistScheduleMeta() {
  await db.setMeta('scheduleMeta', state.scheduleMeta)
  if (sync.isConfigured(state.settings) && state.settings.teamId && canEditLibrary()) {
    for (const [month, meta] of Object.entries(state.scheduleMeta || {})) {
      try { await sync.pushScheduleMeta(state.settings, month, meta) } catch (e) { console.warn(e) }
    }
  }
}

function scheduleHref(month, view) {
  const q = new URLSearchParams()
  if (month) q.set('month', month)
  if (view === 'calendar') q.set('view', 'calendar')
  const s = q.toString()
  return '/schedule' + (s ? '?' + s : '')
}

function openDaySheet(iso) {
  const list = servicesOnDate(state.services, iso)
  const picker = h('div', { class: 'picker', onclick: (e) => { if (e.target === picker) picker.remove() } })
  const items = list.length
    ? list.map((svc) => cardLink('/services/' + svc.id,
      h('div', { class: 'list-title' }, svc.name || svc.subtitle || iso),
      svc.subtitle ? h('div', { class: 'meta' }, svc.subtitle) : null,
      svc.leader ? h('div', { class: 'meta' }, t('leader') + ': ' + svc.leader) : null
    ))
    : [h('div', { class: 'empty' }, t('noServicesOnDay'))]
  picker.append(h('div', { class: 'sheet day-sheet' },
    h('h3', {}, formatDayHeading(iso, state.settings.uiLang)),
    ...items,
    canBuildServices() ? h('button', { class: 'btn block', type: 'button', style: { marginTop: '8px' }, onclick: () => go('/services/new?date=' + iso) }, '+ ' + t('newServiceOnDate')) : null,
    h('button', { class: 'btn ghost block', type: 'button', onclick: () => picker.remove() }, t('close'))
  ))
  document.getElementById('app').append(attachPickerDismiss(picker))
}

function pageSchedule() {
  const q = parseHash().query
  const month = q.month || currentMonth()
  const view = q.view === 'calendar' ? 'calendar' : 'cards'
  const meta = state.scheduleMeta[month] || { practiceNotes: '', banner: '' }
  const list = servicesForMonth(state.services, month)
  const editable = canEditLibrary()
  const practice = h('input', { class: 'sched-practice', 'data-field': 'sched-practice', value: meta.practiceNotes || '', placeholder: t('practiceNotes'), disabled: !editable, readOnly: !editable })
  const banner = h('input', { class: 'sched-banner-input', 'data-field': 'sched-banner', value: meta.banner || '', placeholder: t('eventBanner'), disabled: !editable, readOnly: !editable })
  const saveMeta = async () => {
    if (!canEditLibrary()) return
    state.scheduleMeta[month] = { practiceNotes: practice.value, banner: banner.value }
    await persistScheduleMeta()
  }
  practice.addEventListener('change', saveMeta)
  banner.addEventListener('change', saveMeta)

  const body = view === 'calendar'
    ? renderMonthCalendar({
      month,
      services: state.services,
      weekdays: weekdaysShort(state.settings.uiLang),
      onDay: (iso) => openDaySheet(iso)
    })
    : h('div', { class: 'sched-grid' },
      ...list.map((svc) => renderScheduleCard(svc, { onOpen: (s) => go('/services/' + s.id) }))
    )

  const page = h('div', { class: 'page sched-page' },
    h('div', { class: 'page-head' }, h('h2', {}, t('schedule'))),
    h('div', { class: 'sched-switch' },
      h('button', { class: 'step-btn', type: 'button', 'aria-label': t('prevMonth'), onclick: () => go(scheduleHref(shiftMonth(month, -1), view), { replace: true }) }, '‹'),
      h('h2', {}, monthLabel(month, state.settings.uiLang)),
      h('button', { class: 'step-btn', type: 'button', 'aria-label': t('nextMonth'), onclick: () => go(scheduleHref(shiftMonth(month, 1), view), { replace: true }) }, '›')
    ),
    h('div', { class: 'view-toggle seg' },
      h('button', { type: 'button', class: view === 'cards' ? 'on' : '', onclick: () => go(scheduleHref(month, 'cards'), { replace: true }) }, t('viewCards')),
      h('button', { type: 'button', class: view === 'calendar' ? 'on' : '', onclick: () => go(scheduleHref(month, 'calendar'), { replace: true }) }, t('viewCalendar'))
    ),
    (editable || meta.practiceNotes || meta.banner) ? h('div', { class: 'sched-meta' }, practice, banner) : null,
    h('div', { class: 'actions' },
      canBuildServices() ? h('button', { class: 'btn peach', onclick: () => go('/services/new') }, '+ ' + t('newService')) : null,
      h('button', { class: 'btn secondary', onclick: () => go('/schedule/print?month=' + month) }, t('printSchedule'))
    ),
    body
  )
  if (view === 'cards' && !list.length) page.append(h('div', { class: 'empty' }, t('emptyServices')))
  return shell(page, { title: t('schedule') })
}

function pageSchedulePrint() {
  const month = parseHash().query.month || currentMonth()
  const meta = state.scheduleMeta[month] || { practiceNotes: '', banner: '' }
  const list = servicesForMonth(state.services, month)
  const poster = buildPoster(list, { month, practiceNotes: meta.practiceNotes, banner: meta.banner })
  const zoom = h('div', { class: 'sched-poster-zoom' }, poster)
  const stage = h('div', { class: 'sched-poster-stage' }, zoom)

  let ro = null
  const fitPosterPrint = () => {
    const maxPrintH = 975
    const h = poster.scrollHeight || poster.offsetHeight || 0
    const printScale = h > maxPrintH ? Math.max(0.55, +(maxPrintH / h).toFixed(3)) : 1
    poster.style.setProperty('--print-scale', String(printScale))
  }
  const fitPoster = () => {
    if (!stage.isConnected) {
      ro?.disconnect()
      window.removeEventListener('resize', fitPoster)
      window.removeEventListener('beforeprint', fitPosterPrint)
      return
    }
    const avail = Math.max(240, stage.clientWidth - 16)
    const scale = Math.min(1, avail / 792)
    zoom.style.transform = scale < 1 ? `scale(${scale})` : ''
    stage.style.height = scale < 1 ? `${Math.ceil(poster.offsetHeight * scale + 28)}px` : ''
    fitPosterPrint()
  }
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(fitPoster)
    ro.observe(stage)
  }
  window.addEventListener('resize', fitPoster)
  window.addEventListener('beforeprint', fitPosterPrint)
  requestAnimationFrame(fitPoster)
  document.fonts?.ready?.then(fitPoster).catch(() => {})

  const root = h('div', {},
    h('div', { class: 'no-print actions', style: { padding: '12px 16px' } },
      h('button', { class: 'btn', onclick: () => { fitPosterPrint(); window.print() } }, t('exportPdf')),
      h('button', { class: 'btn peach', onclick: () => shareScheduleImage(poster, zoom) }, t('shareImage')),
      h('button', { class: 'btn secondary', onclick: () => go('/schedule?month=' + month) }, t('close'))
    ),
    stage
  )
  return shell(root, { print: true, title: monthLabel(month, state.settings.uiLang) })
}

async function shareScheduleImage(node, zoomEl) {
  const prevTransform = zoomEl ? zoomEl.style.transform : ''
  try {
    if (document.fonts?.ready) await document.fonts.ready
    if (zoomEl) zoomEl.style.transform = 'none'
    const { toBlob } = await import('html-to-image')
    const width = node.offsetWidth || 792
    const height = node.offsetHeight || node.scrollHeight
    const opts = {
      width,
      height,
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      style: { margin: '0', boxShadow: 'none', transform: 'none' }
    }
    let blob
    try {
      blob = await toBlob(node, opts)
    } catch {
      blob = await toBlob(node, { ...opts, skipFonts: true })
    }
    if (!blob) throw new Error('Could not create image')
    const file = new File([blob], `cupc-schedule-${parseHash().query.month || currentMonth()}.png`, { type: 'image/png' })
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: t('schedule') })
      return
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast(t('saved'))
  } catch (e) {
    toast(e.message || String(e))
  } finally {
    if (zoomEl) zoomEl.style.transform = prevTransform
  }
}


function inviteUrlForToken(token, displayName = '') {
  const q = new URLSearchParams()
  q.set('invite', token)
  if (displayName) q.set('name', displayName)
  return `${location.origin}${BASE}#/settings?${q.toString()}`
}

function joinUrlForCode(code) {
  return `${location.origin}${BASE}#/settings?join=${encodeURIComponent(code || 'CUPC-ALABANZA')}`
}

function memberRoleValue(m) {
  if (m?.role === 'admin') return 'admin'
  return m?.can_edit ? 'editor' : 'viewer'
}

function roleLabelForKey(roleKey) {
  if (roleKey === 'admin') return t('roleAdmin')
  if (roleKey === 'editor') return t('roleEditor')
  return state.settings.viewersCanBuild !== false ? t('roleViewerOption') : t('roleViewerStrictOption')
}

async function copyInviteLink(url) {
  await copyText(url)
  toast(t('copied'))
}

async function submitInvite(token, nameOverride) {
  if (state.syncBusy) return
  const s = state.settings
  const nameEl = document.querySelector('input[placeholder="' + t('displayName') + '"]')
  s.displayName = (nameOverride != null ? nameOverride : (nameEl?.value || s.displayName || '')).trim()
  await persistSettings()
  state.syncBusy = true
  render()
  try {
    const data = await sync.acceptTeamInvite(s, token, s.displayName)
    applyMembership(data, data?.session)
    await persistSettings()
    replaceHashSilent('/settings')
    toast(t('join'))
    await tryPull()
    state.adminTried = true
    state.teamSyncOpen = false
    await refreshAdminPanel()
  } catch (e) { syncToast(e) }
  finally { state.syncBusy = false; render() }
}

async function submitJoin(editorValue) {
  if (state.syncBusy) return
  const s = state.settings
  const nameEl = document.querySelector('input[placeholder="' + t('displayName') + '"]')
  const joinEl = document.querySelector('input[placeholder="CUPC-XXXX"]')
  const editorEl = document.querySelector('input.editor-code')
  s.displayName = (nameEl?.value || s.displayName || '').trim()
  s.joinCode = (joinEl?.value || s.joinCode || '').trim()
  const editorCode = editorValue != null ? editorValue : (editorEl?.value || '').trim()
  await persistSettings()
  state.syncBusy = true
  render()
  try {
    const data = await sync.joinTeam(s, s.joinCode, s.displayName, editorCode)
    applyMembership(data, data?.session)
    await persistSettings()
    toast(data?.alreadyMember ? membershipLabel(s) : t('join'))
    await tryPull()
    state.adminTried = true
    await refreshAdminPanel()
  } catch (e) { syncToast(e) }
  finally { state.syncBusy = false; render() }
}

async function refreshAdminPanel() {
  if (!state.settings.teamId) return
  if (state.settings.role === 'admin') {
    try {
      state.adminState = await sync.loadAdminState(state.settings)
      if (state.adminState?.viewers_can_build_services != null) {
        state.settings.viewersCanBuild = !!state.adminState.viewers_can_build_services
        await persistSettings()
      }
    } catch (e) {
      console.warn('admin state', e)
    }
    try {
      state.adminMembers = await sync.listTeamMembers(state.settings)
    } catch {
      try {
        state.adminMembers = await sync.listTeamProfiles(state.settings)
      } catch (e) {
        console.warn('team members', e)
      }
    }
    try {
      state.adminInvites = await sync.listTeamInvites(state.settings)
    } catch {
      state.adminInvites = []
    }
  } else {
    try {
      state.adminMembers = await sync.listTeamProfiles(state.settings)
    } catch (e) {
      console.warn('team members', e)
    }
  }
}

function profileRoleBadge(s) {
  if (!s.teamId) return t('roleLocal')
  if (s.role === 'admin') return t('roleAdminShort')
  return s.canEdit ? t('roleEditor') : t('roleViewer')
}

function profileCard() {
  const s = state.settings
  const accountLine = s.userId
    ? (s.userEmail ? t('signedInAs', { email: s.userEmail }) : t('signedInOnDevice'))
    : t('notSignedIn')
  return h('div', { class: 'card profile-card' },
    h('div', { class: 'row spread' },
      h('h3', {}, t('myProfile')),
      h('span', { class: 'chip profile-role-chip' }, profileRoleBadge(s))
    ),
    h('div', { class: 'profile-name list-title' }, s.displayName || t('noNameSet')),
    h('div', { class: 'meta profile-login-status' }, h('strong', {}, t('loginStatus') + ': '), accountLine),
    h('div', { class: 'actions', style: { marginTop: '8px' } },
      h('button', { class: 'btn secondary', type: 'button', onclick: () => { state.teamSyncOpen = true; render() } }, t('loginOptions'))
    ),
    s.teamId
      ? h('div', { class: 'profile-team' },
        h('p', { class: 'help team-membership' }, membershipLabel(s)),
        h('p', { class: 'help team-role-note' }, membershipPermissionNote(s)),
        h('div', { class: 'actions', style: { marginTop: '10px' } },
          h('button', { class: 'btn secondary', type: 'button', disabled: !!state.syncBusy, onclick: async () => {
            state.syncBusy = true; render()
            try {
              await tryPull()
              await refreshAdminPanel()
              toast(t('synced'))
            } finally { state.syncBusy = false; render() }
          } }, t('syncNow')),
          s.userId ? h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
            await sync.signOut(s)
            s.userId = ''
            s.userEmail = ''
            s.teamId = ''
            s.role = 'admin'
            s.canEdit = true
            s.viewersCanBuild = true
            s.lastSync = null
            state.adminState = null
            state.adminMembers = []
            state.adminInvites = []
            state.latestInvite = null
            state.adminTried = false
            await persistSettings()
            toast(t('signOut'))
            render()
          } }, t('signOut')) : null
        )
      )
      : h('div', { class: 'profile-team' },
        h('p', { class: 'help team-membership' }, t('notInTeam')),
        h('div', { class: 'actions', style: { marginTop: '10px' } },
          h('button', { class: 'btn peach', type: 'button', onclick: () => {
            state.teamSyncOpen = true
            render()
          } }, t('joinATeam'))
        )
      )
  )
}

function teamSection() {
  const s = state.settings
  const isAdmin = s.role === 'admin'
  const info = state.adminState || {}
  const members = state.adminMembers || []
  const invites = state.adminInvites || []
  if (!state.adminLoading && !state.adminTried) {
    state.adminLoading = true
    state.adminTried = true
    refreshAdminPanel().finally(() => { state.adminLoading = false; render() })
  }
  const revealed = state.revealedEditorCode
  const viewersBuild = s.viewersCanBuild !== false
  const joinCode = info.join_code || s.joinCode || 'CUPC-ALABANZA'

  const inviteName = h('input', {
    'data-field': 'invite-name',
    value: state.inviteDraftName || '',
    placeholder: t('displayName')
  })
  inviteName.addEventListener('input', () => { state.inviteDraftName = inviteName.value })

  const inviteRole = h('select', { 'data-field': 'invite-role', class: 'role-select' },
    h('option', { value: 'viewer', selected: (state.inviteDraftRole || 'viewer') === 'viewer' }, viewersBuild ? t('roleViewerOption') : t('roleViewerStrictOption')),
    h('option', { value: 'editor', selected: state.inviteDraftRole === 'editor' }, t('roleEditorOption')),
    h('option', { value: 'admin', selected: state.inviteDraftRole === 'admin' }, t('roleAdminOption'))
  )
  inviteRole.addEventListener('change', () => { state.inviteDraftRole = inviteRole.value })

  const latest = state.latestInvite
  const latestUrl = latest?.token ? inviteUrlForToken(latest.token, latest.display_name) : ''

  const memberRows = members.length
    ? members.map((m) => {
      const isSelf = m.id === s.userId
      const curRole = memberRoleValue(m)
      const canManage = isAdmin && !m.protected && !isSelf
      const roleSelect = canManage ? h('select', {
        class: 'role-select',
        'data-field': 'member-role-select',
        'aria-label': `${t('role')} — ${m.display_name || m.id}`,
        disabled: !!state.syncBusy,
        onchange: async (e) => {
          const next = e.target.value
          if (next === curRole) return
          state.syncBusy = true; render()
          try {
            await sync.setTeamMemberRole(s, m.id, next)
            toast(t('roleUpdated'))
            await refreshAdminPanel()
          } catch (err) {
            syncToast(err)
          } finally {
            state.syncBusy = false
            render()
          }
        }
      },
        h('option', { value: 'viewer', selected: curRole === 'viewer' }, t('roleViewer')),
        h('option', { value: 'editor', selected: curRole === 'editor' }, t('roleEditor')),
        h('option', { value: 'admin', selected: curRole === 'admin' }, t('roleAdminShort'))
      ) : null

      return h('div', { class: 'row member-row', style: { marginTop: '8px' } },
        h('div', { class: 'grow' },
          h('div', {}, m.display_name || m.id, isSelf ? h('span', { class: 'chip', style: { marginLeft: '6px' } }, t('youTag')) : null),
          h('div', { class: 'meta' }, roleLabelForKey(curRole))
        ),
        roleSelect,
        canManage ? h('button', { class: 'btn ghost', type: 'button', disabled: !!state.syncBusy, onclick: async () => {
          if (!confirm(t('removeMember') + '?')) return
          try {
            await sync.removeTeamMember(s, m.id)
            toast(t('memberRemoved'))
            await refreshAdminPanel()
            render()
          } catch (e) { syncToast(e) }
        } }, t('removeMember')) : null
      )
    })
    : [h('p', { class: 'help' }, state.adminLoading ? t('loading') : t('noTeamMembersYet'))]

  return h('div', { class: 'admin-panel', style: { marginTop: '14px' } },
    h('div', { class: 'card' },
      h('div', { class: 'row spread' },
        h('h3', {}, t('teamMembersAdmin'), members.length ? h('span', { class: 'chip', style: { marginLeft: '8px' } }, String(members.length)) : null),
        h('button', { class: 'btn ghost', type: 'button', disabled: !!state.syncBusy || !!state.adminLoading, onclick: async () => {
          state.adminLoading = true; render()
          try {
            await refreshAdminPanel()
          } finally { state.adminLoading = false; render() }
        } }, t('refresh'))
      ),
      h('p', { class: 'help' }, t('teamMembersHelp')),
      ...memberRows
    ),
    !isAdmin ? h('p', { class: 'help admin-role-help' }, t('adminOnlyRoleHelp')) : null,

    isAdmin ? h('div', { class: 'admin-controls' },
      h('h3', { style: { marginTop: '16px' } }, t('addTeamMember')),
      h('p', { class: 'help' }, t('addTeamMemberHint')),
      h('div', { class: 'card invite-form' },
        h('div', { class: 'grid-2' },
          h('div', { class: 'field' }, h('label', {}, t('displayName')), inviteName),
          h('div', { class: 'field' }, h('label', {}, t('role')), inviteRole)
        ),
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn peach',
            type: 'button',
            'data-field': 'create-invite',
            disabled: !!state.syncBusy,
            onclick: async () => {
              if (state.syncBusy) return
              state.syncBusy = true; render()
              try {
                const inv = await sync.createTeamInvite(s, state.inviteDraftName, state.inviteDraftRole || 'viewer')
                state.latestInvite = inv
                state.inviteDraftName = ''
                state.inviteDraftRole = 'viewer'
                toast(t('inviteCreated'))
                await refreshAdminPanel()
              } catch (e) { syncToast(e) }
              finally { state.syncBusy = false; render() }
            }
          }, t('createInvite')),
          h('button', { class: 'btn secondary', type: 'button', onclick: () => copyInviteLink(joinUrlForCode(joinCode)) }, t('copyViewOnlyLink'))
        )
      ),
      latestUrl ? h('div', { class: 'card invite-box' },
        h('div', { class: 'list-title' }, latest.display_name || t('unnamedInvite'), ' ', h('span', { class: 'chip' }, t(latest.role === 'admin' ? 'roleAdminShort' : latest.role === 'editor' ? 'roleEditor' : 'roleViewer'))),
        h('p', { class: 'help invite-url' }, latestUrl),
        h('button', { class: 'btn secondary', type: 'button', onclick: () => copyInviteLink(latestUrl) }, t('copyInviteLink'))
      ) : null,
      invites.length ? h('div', { class: 'pending-invites card' },
        h('div', { class: 'meta', style: { fontWeight: 700, marginBottom: '4px' } }, t('pendingInvites')),
        ...invites.map((inv) => {
          const url = inviteUrlForToken(inv.token, inv.display_name)
          return h('div', { class: 'row member-row', style: { marginTop: '6px' } },
            h('div', { class: 'grow' },
              h('div', {}, inv.display_name || t('unnamedInvite')),
              h('div', { class: 'meta' }, roleLabelForKey(inv.role))
            ),
            h('button', { class: 'btn secondary', type: 'button', onclick: () => copyInviteLink(url) }, t('copyInviteLink')),
            h('button', { class: 'btn ghost', type: 'button', disabled: !!state.syncBusy, onclick: async () => {
              try {
                await sync.revokeTeamInvite(s, inv.id)
                if (state.latestInvite?.id === inv.id) state.latestInvite = null
                toast(t('inviteRevoked'))
                await refreshAdminPanel()
                render()
              } catch (e) { syncToast(e) }
            } }, t('revokeInvite'))
          )
        })
      ) : null,

      h('h3', { style: { marginTop: '16px' } }, t('teamPermissions')),
      h('label', { class: 'perm-toggle card' },
        h('input', {
          type: 'checkbox',
          'data-field': 'allow-viewers-build',
          checked: viewersBuild,
          disabled: !!state.syncBusy,
          onchange: async (e) => {
            const next = !!e.target.checked
            state.syncBusy = true; render()
            try {
              const data = await sync.setTeamViewerBuild(s, next)
              const val = data?.viewers_can_build_services ?? next
              s.viewersCanBuild = !!val
              if (state.adminState) state.adminState.viewers_can_build_services = !!val
              await persistSettings()
              toast(t('saved'))
            } catch (err) { syncToast(err) }
            finally { state.syncBusy = false; render() }
          }
        }),
        h('div', { class: 'grow' },
          h('div', { class: 'list-title' }, t('allowViewersBuild')),
          h('div', { class: 'meta' }, t('allowViewersBuildHint'))
        )
      ),

      h('details', { class: 'settings-details team-codes-details', style: { marginTop: '12px' } },
        h('summary', {}, t('teamCodes')),
        h('div', { class: 'field', style: { marginTop: '12px' } },
          h('label', {}, t('teamJoinCode')),
          h('p', { class: 'help team-join-code' }, joinCode)
        ),
        h('div', { class: 'actions' },
          h('button', { class: 'btn secondary', type: 'button', onclick: () => copyInviteLink(joinUrlForCode(joinCode)) }, t('copyViewOnlyLink')),
          h('button', { class: 'btn secondary', type: 'button', disabled: !!state.syncBusy, onclick: async () => {
            if (state.syncBusy) return
            if (!confirm(t('rotateJoin') + '?')) return
            state.syncBusy = true; render()
            try {
              const data = await sync.rotateJoinCode(s)
              if (data?.join_code) {
                s.joinCode = data.join_code
                if (state.adminState) state.adminState.join_code = data.join_code
                await persistSettings()
                toast(t('codeRotated'))
              }
            } catch (e) { syncToast(e) }
            finally { state.syncBusy = false; render() }
          } }, t('rotateJoin'))
        ),
        h('p', { class: 'help', style: { marginTop: '12px' } }, info.has_editor_code ? t('leaderCodeSet') : t('leaderCodeUnset')),
        revealed ? h('div', { class: 'field' },
          h('label', {}, t('newLeaderCode')),
          h('p', { class: 'help new-leader-code' }, revealed),
          h('button', { class: 'btn secondary', type: 'button', onclick: async () => { await copyText(revealed); toast(t('copied')) } }, t('copyCode'))
        ) : null,
        h('button', { class: 'btn', type: 'button', disabled: !!state.syncBusy, onclick: async () => {
          if (state.syncBusy) return
          state.syncBusy = true; render()
          try {
            const data = await sync.rotateEditorCode(s)
            state.revealedEditorCode = data?.editor_code || ''
            if (state.adminState) state.adminState.has_editor_code = true
            toast(t('codeRotated'))
          } catch (e) { syncToast(e) }
          finally { state.syncBusy = false; render() }
        } }, t('rotateLeader'))
      )
    ) : null
  )
}

function pageSettings() {
  const s = state.settings
  const q = parseHash().query
  const inviteToken = (q.invite || '').trim()
  const joinParam = (q.join || '').trim()
  const nameParam = (q.name || '').trim()
  const url = h('input', { 'data-field': 'settings-url', value: s.supabaseUrl || '', placeholder: 'https://xxxx.supabase.co', autocomplete: 'off' })
  const key = h('input', { 'data-field': 'settings-anon-key', value: s.supabaseAnonKey || '', placeholder: 'eyJ…', autocomplete: 'off' })
  const email = h('input', { type: 'email', 'data-field': 'settings-email', value: s.userEmail || '', placeholder: 'you@church.org' })
  const join = h('input', { 'data-field': 'settings-join', value: (!s.teamId && joinParam) ? joinParam : (s.joinCode || ''), placeholder: 'CUPC-XXXX', autocomplete: 'off' })
  const name = h('input', { 'data-field': 'settings-name', value: s.displayName || nameParam || '', placeholder: t('displayName') })
  const editor = h('input', { class: 'editor-code', 'data-field': 'settings-editor', value: '', placeholder: 'CUPC-ED-…', autocomplete: 'off' })

  const syncOpen = !!(state.teamSyncOpen || inviteToken || joinParam)
  const syncDetails = h('details', {
    class: 'settings-details team-sync-details',
    open: syncOpen,
    ontoggle: (e) => { state.teamSyncOpen = !!e.currentTarget.open }
  },
    h('summary', {},
      h('span', {}, t('teamSync')),
      h('span', { class: 'chip', style: { marginLeft: '8px' } }, sync.isConfigured(s) ? t('syncOn') : t('syncOff'))
    ),
    h('div', { style: { marginTop: '12px' } },
      h('p', { class: 'help' }, t('joinHint')),
      inviteToken ? h('div', { class: 'card invite-box', style: { marginTop: '12px' } },
        h('div', { class: 'list-title' }, t('inviteBannerTitle')),
        h('p', { class: 'help' }, t('inviteBannerHint', { team: 'CUPC Mississauga Worship' })),
        h('button', {
          class: 'btn peach',
          type: 'button',
          'data-field': 'accept-invite',
          disabled: !!state.syncBusy,
          onclick: () => submitInvite(inviteToken, name.value)
        }, state.syncBusy ? t('joining') : t('acceptInvite'))
      ) : null,
      h('div', { class: 'field', style: { marginTop: '12px' } }, h('label', {}, t('displayName')), name),
      h('div', { class: 'field' }, h('label', {}, t('joinCode')), join),
      h('div', { class: 'field' }, h('label', {}, t('editorCode')), editor),
      h('p', { class: 'help' }, t('editorCodeHint')),
      h('div', { class: 'actions' },
        h('button', { class: 'btn peach', type: 'button', disabled: !!state.syncBusy, onclick: () => submitJoin() }, state.syncBusy ? t('joining') : t('join'))
      ),
      h('hr', { class: 'sep' }),
      h('h3', {}, t('backupLogin')),
      h('p', { class: 'help' }, t(state.settings.userId ? 'linkAccountHint' : 'loginInstructions')),
      h('div', { class: 'field' }, h('label', {}, t('magicLink')), email),
      h('button', { class: 'btn secondary', type: 'button', onclick: async () => {
        s.displayName = name.value.trim()
        await persistSettings()
        try {
          await sync.sendMagicLink(s, email.value.trim(), `${location.origin}${BASE}`)
          toast(t('linkSent'))
        } catch (e) { syncToast(e) }
      } }, t('sendLink')),
      h('details', { class: 'advanced-sync', style: { marginTop: '16px' } },
        h('summary', {}, t('advancedSync')),
        h('div', { class: 'field', style: { marginTop: '12px' } }, h('label', {}, t('supabaseUrl')), url),
        h('div', { class: 'field' }, h('label', {}, t('supabaseKey')), key),
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          s.supabaseUrl = url.value.trim().replace(/\/$/, '')
          s.supabaseAnonKey = key.value.trim()
          await persistSettings()
          toast(t('saved'))
          render()
        } }, t('connect'))
      )
    )
  )

  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h2', {}, t('settings'))),
    h('p', { class: 'help build-stamp' }, 'Version ' + APP_VERSION),
    profileCard(),
    s.teamId ? teamSection() : null,
    syncDetails,
    h('hr', { class: 'sep' }),
    h('div', { class: 'field' },
      h('label', {}, t('uiLanguage')),
      h('div', { class: 'seg' },
        h('button', { type: 'button', class: s.uiLang === 'en' ? 'on' : '', 'aria-pressed': s.uiLang === 'en', onclick: async () => { s.uiLang = 'en'; await persistSettings(); render() } }, 'English'),
        h('button', { type: 'button', class: s.uiLang === 'es' ? 'on' : '', 'aria-pressed': s.uiLang === 'es', onclick: async () => { s.uiLang = 'es'; await persistSettings(); render() } }, 'Español')
      )
    ),
    h('div', { class: 'field' },
      h('label', {}, t('darkMode')),
      h('div', { class: 'seg' },
        ...['system', 'light', 'dark'].map((v) => h('button', { type: 'button', class: (s.theme || 'system') === v ? 'on' : '', 'aria-pressed': (s.theme || 'system') === v, onclick: async () => { s.theme = v; await persistSettings(); applyTheme(); render() } }, t(v === 'system' ? 'system' : v === 'light' ? 'light' : 'dark')))
      )
    ),
    h('div', { class: 'field' },
      h('label', {}, t('language')),
      h('div', { class: 'seg' },
        ...['es', 'en', 'both'].map((v) => h('button', { type: 'button', class: (s.lyricLang || 'both') === v ? 'on' : '', 'aria-pressed': (s.lyricLang || 'both') === v, onclick: async () => { s.lyricLang = v; await persistSettings(); render() } }, v === 'both' ? t('langBoth') : v.toUpperCase()))
      )
    ),
    h('hr', { class: 'sep' }),
    h('h3', {}, t('howToInstall')),
    h('p', { class: 'help' }, t('installHint')),
    h('p', { class: 'help' }, t('installIos')),
    h('p', { class: 'help' }, t('installAndroid')),
    h('hr', { class: 'sep' }),
    h('h3', {}, t('backup')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn secondary', onclick: exportBackup }, t('exportBackup')),
      h('button', { class: 'btn secondary', onclick: importBackup }, t('importBackup'))
    ),
    h('hr', { class: 'sep' }),
    h('h3', {}, t('about')),
    h('p', { class: 'help' }, t('seedNote')),
    h('p', { class: 'help' }, t('privacyNote'))
  )
  return shell(page, { title: t('settings') })
}

async function exportBackup() {
  const data = await db.exportBackup({ songs: state.songs, services: state.services, settings: state.settings, members: state.members, scheduleMeta: state.scheduleMeta })
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `cupc-worship-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  toast(t('saved'))
}

function importBackup() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'application/json,.json'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      if (!data.songs || !data.services) throw new Error(t('invalidBackup'))
      state.songs = data.songs
      const migrated = migrateLocalData({
        services: data.services,
        members: data.members || [],
        scheduleMeta: data.scheduleMeta || {}
      })
      state.services = migrated.services
      state.members = migrated.members
      state.scheduleMeta = migrated.scheduleMeta
      await db.putMany('songs', data.songs)
      await db.putMany('services', state.services)
      await db.setMeta('members', state.members)
      await db.setMeta('scheduleMeta', state.scheduleMeta)
      await db.setMeta('dataVersion', DATA_VERSION)
      toast(t('importN', { n: data.songs.length }))
      render()
    } catch (e) { toast(e.message || String(e)) }
  }
  input.click()
}

/* ---------- Router ---------- */
let lastRenderPath = ''

function render() {
  applyTheme()
  const root = document.getElementById('app')
  const { parts, path } = parseHash()
  // Never rebuild the current page while an input is focused. A toast,
  // auth event, sync pull, or search-hash tweak must not steal focus.
  // A real route change (path differs) still remounts.
  if (state.ready && isEditingInApp() && path === lastRenderPath) {
    syncChrome()
    return
  }
  const saved = (path === lastRenderPath) ? captureFocusedField(root) : null
  let view
  if (!state.ready) {
    view = h('div', { class: 'page' }, h('p', { class: 'muted empty' }, t('loading')))
  } else if (parts[0] === 's' && parts[1]) {
    ingestShare(parts[1])
    view = h('div', { class: 'page' }, '…')
  } else if (parts[0] === 'songs' && parts[1] === 'new') view = pageSongEdit('new')
  else if (parts[0] === 'songs' && parts[2] === 'edit') view = pageSongEdit(parts[1])
  else if (parts[0] === 'songs' && parts[1]) view = pageSongDetail(parts[1])
  else if (parts[0] === 'songs') view = pageSongs()
  else if (parts[0] === 'import') view = pageImport()
  else if (parts[0] === 'schedule' && parts[1] === 'print') view = pageSchedulePrint()
  else if (parts[0] === 'schedule') view = pageSchedule()
  else if (parts[0] === 'settings') view = pageSettings()
  else if (parts[0] === 'services' && parts[1] === 'new') view = pageServiceEdit('new')
  else if (parts[0] === 'services' && parts[2] === 'edit') view = pageServiceEdit(parts[1])
  else if (parts[0] === 'services' && parts[2] === 'stage') view = pageStage(parts[1])
  else if (parts[0] === 'services' && parts[2] === 'print') view = pagePrint(parts[1])
  else if (parts[0] === 'services' && parts[1]) view = pageServiceDetail(parts[1])
  else view = pageServices()
  clear(root).append(view)
  restoreFocusedField(root, saved)
  lastRenderPath = path
}

async function ingestShare(token) {
  const payload = decodeSharePayload(token)
  if (!payload?.service) { toast(t('invalidLink')); go('/services'); return }
  const idMap = {}
  for (const song of payload.songs || []) {
    const existing = state.songs.find((s) => s.id === song.id) || state.songs.find((s) => s.title === song.title && s.originalKey === song.originalKey)
    if (existing) { idMap[song.id] = existing.id; continue }
    const rec = { ...song, id: song.id || db.uid('song'), createdAt: db.nowIso(), updatedAt: db.nowIso() }
    await saveSong(rec, { silent: true })
    idMap[song.id] = rec.id
  }
  const svc = {
    ...payload.service,
    id: db.uid('service'),
    items: (payload.service.items || []).map((it) => ({ ...it, songId: idMap[it.songId] || it.songId })),
    createdAt: db.nowIso(),
    updatedAt: db.nowIso()
  }
  Object.assign(svc, normalizeService(svc))
  await saveService(svc, { silent: true })
  go('/services/' + svc.id)
}

async function tryPull() {
  if (!sync.isConfigured(state.settings)) return
  try {
    const result = await sync.pullAll(state.settings)
    if (!result || result.needsAuth) return
    if (result.profile) {
      state.settings.role = result.profile.role || state.settings.role
      state.settings.teamId = result.profile.team_id || state.settings.teamId
      state.settings.canEdit = !!result.profile.can_edit || result.profile.role === 'admin'
      if (result.profile.display_name && !state.settings.displayName) {
        state.settings.displayName = result.profile.display_name
      }
      if (result.team?.viewers_can_build_services != null) {
        state.settings.viewersCanBuild = !!result.team.viewers_can_build_services
      }
      state.settings.userId = result.session?.user?.id || ''
      state.settings.userEmail = result.session?.user?.email || state.settings.userEmail
      state.settings.lastSync = db.nowIso()
      await persistSettings()
    } else if (result.team?.viewers_can_build_services != null) {
      state.settings.viewersCanBuild = !!result.team.viewers_can_build_services
      await persistSettings()
    }
    if (result.songs?.length) {
      // merge by updatedAt
      const map = new Map(state.songs.map((s) => [s.id, s]))
      for (const s of result.songs) {
        const local = map.get(s.id)
        if (!local || String(s.updatedAt) >= String(local.updatedAt || '')) map.set(s.id, s)
      }
      state.songs = [...map.values()]
      await db.putMany('songs', state.songs)
    }
    if (result.services?.length) {
      const map = new Map(state.services.map((s) => [s.id, s]))
      for (const s of result.services) {
        const local = map.get(s.id)
        if (!local || String(s.updatedAt) >= String(local.updatedAt || '')) map.set(s.id, normalizeService(s))
      }
      state.services = [...map.values()].map(normalizeService)
      await db.putMany('services', state.services)
    }
    if (result.members?.length) {
      const map = new Map(state.members.map((m) => [m.id, m]))
      for (const m of result.members) map.set(m.id, m)
      state.members = [...map.values()]
      await db.setMeta('members', state.members)
    }
    if (result.scheduleMeta && Object.keys(result.scheduleMeta).length) {
      state.scheduleMeta = { ...state.scheduleMeta, ...result.scheduleMeta }
      await db.setMeta('scheduleMeta', state.scheduleMeta)
    }
  } catch (e) {
    console.warn('sync pull failed', e)
  }
}

async function boot() {
  try {
    const saved = await db.getMeta('settings')
    if (saved) state.settings = { ...db.defaultSettings(), ...saved }
    else state.settings = db.defaultSettings()
    if (!state.settings.supabaseUrl && BUILTIN_SUPABASE.url) state.settings.supabaseUrl = BUILTIN_SUPABASE.url
    if (!state.settings.supabaseAnonKey && BUILTIN_SUPABASE.anonKey) state.settings.supabaseAnonKey = BUILTIN_SUPABASE.anonKey
    if (!state.settings.joinCode && BUILTIN_SUPABASE.joinCode) state.settings.joinCode = BUILTIN_SUPABASE.joinCode
    const [songs, services] = await Promise.all([db.getAll('songs'), db.getAll('services')])
    const existingMembers = await db.getMeta('members')
    const existingMeta = await db.getMeta('scheduleMeta')
    const version = await db.getMeta('dataVersion')
    const libVer = await db.getMeta('songLibraryVersion')
    const seed = stampedSeed()
    if (!songs.length && !services.length) {
      const migrated = migrateLocalData({ services: seed.services, members: seed.members, scheduleMeta: seed.scheduleMeta })
      state.songs = seed.songs
      state.services = migrated.services
      state.members = migrated.members
      state.scheduleMeta = migrated.scheduleMeta
      await db.putMany('songs', seed.songs)
      await db.putMany('services', state.services)
      await db.setMeta('members', state.members)
      await db.setMeta('scheduleMeta', state.scheduleMeta)
      await db.setMeta('seeded', true)
      await db.setMeta('dataVersion', DATA_VERSION)
      await db.setMeta('songLibraryVersion', SONG_LIBRARY_VERSION)
    } else {
      state.songs = songs
      if (version !== DATA_VERSION) {
        const migrated = migrateLocalData({
          services,
          members: existingMembers || [],
          scheduleMeta: existingMeta || {}
        })
        state.services = migrated.services
        state.members = migrated.members
        state.scheduleMeta = migrated.scheduleMeta
        await db.putMany('services', state.services)
        await db.setMeta('members', state.members)
        await db.setMeta('scheduleMeta', state.scheduleMeta)
        await db.setMeta('dataVersion', DATA_VERSION)
      } else {
        state.services = services.map(normalizeService)
        state.members = existingMembers || []
        state.scheduleMeta = existingMeta || {}
      }
      if (libVer !== SONG_LIBRARY_VERSION) {
        state.songs = mergeSeedSongs(state.songs, seed.songs)
        await db.putMany('songs', state.songs)
        await db.setMeta('songLibraryVersion', SONG_LIBRARY_VERSION)
      }
    }
    applyTheme()
    state.ready = true
    render()
    await sync.watchAuth(state.settings, async (event, session) => {
      if (session?.user) {
        state.settings.userEmail = session.user.email || state.settings.userEmail
        state.settings.userId = session.user.id || state.settings.userId
        await persistSettings()
      }
      if (event === 'SIGNED_IN') {
        await tryPull()
        if (state.settings.teamId) await refreshAdminPanel()
        render()
      }
      if (event === 'SIGNED_OUT') render()
    })
    if (sync.isAuthCallbackUrl()) {
      toast(t('signInWait'))
      await sync.ensureSession(state.settings, { timeoutMs: 8000 })
    }
    await tryPull()
    if (state.settings.teamId) await refreshAdminPanel()
    render()
  } catch (e) {
    console.error(e)
    state.ready = true
    render()
    toast(String(e.message || e))
  }
}

window.addEventListener('hashchange', () => { if (!location.hash.includes('/stage')) releaseWake(); render() })
window.addEventListener('online', () => { state.online = true; if (isEditingInApp()) syncChrome(); else render() })
window.addEventListener('offline', () => { state.online = false; if (isEditingInApp()) syncChrome(); else render() })
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && location.hash.includes('/stage')) requestWake()
})
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme)

try {
  const { registerSW } = await import('virtual:pwa-register')
  registerSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const poke = () => { registration.update().catch(() => {}) }
      setInterval(poke, 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') poke()
      })
    }
  })
} catch { /* dev without plugin */ }

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  // Reload only when replacing an existing controller (an update). A first-time
  // claim also fires controllerchange and must not bounce the page.
  const hadController = !!navigator.serviceWorker.controller
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return
    reloading = true
    location.reload()
  })
}

if ((!location.hash || location.hash === '#') && !sync.isAuthCallbackUrl()) location.hash = '#/services'
boot()

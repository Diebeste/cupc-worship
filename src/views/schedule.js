import { h } from '../dom.js'
import {
  cardTheme, scheduleHeader, monthLabel, posterMonthLabel, shiftMonth, currentMonth,
  servicesForMonth, monthGrid, todayIso, servicesOnDate
} from '../data/roles.js'

const SVG_LINK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4.4l2.8-2.8a4.5 4.5 0 0 0-6.4-6.4L11.3 6.7" stroke="#5b88bf" stroke-width="2.6"/><path d="M14 10a4.5 4.5 0 0 0-6.4-.4l-2.8 2.8a4.5 4.5 0 0 0 6.4 6.4l1.5-1.5" stroke="#2c5b8c" stroke-width="2.6"/></svg>'

const SVG_MIC = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none"><g transform="rotate(42 12 12)"><rect x="8.5" y="10" width="7" height="11" rx="2" fill="#33373d"/><path d="M9.5 11.2h5v1.6h-5z" fill="#6d747e"/><circle cx="12" cy="7" r="4.5" fill="#b4bac2" stroke="#5b616a" stroke-width="1"/><path d="M7.6 7h8.8" stroke="#4d525a" stroke-width="1.2"/></g></svg>'

const SVG_CLEF = '<svg viewBox="0 0 24 20" width="18" height="15" fill="none"><path d="M2 4h20M2 7h20M2 10h20M2 13h20M2 16h20" stroke="#7a7a7a" stroke-width="0.9"/><path d="M10.8 17.5c1.5 0 2.4-1 2.4-2.3 0-1.5-1.2-2.4-2.6-2.4-1.5 0-2.5 1.1-2.5 2.4 0 1.4 1 2.3 2.7 2.3zm.4-14.5c.8 0 1.5.9 1.5 2.2 0 2.1-3.2 4.3-3.2 6.8 0 1.4.9 2.6 2.3 2.6 1.2 0 2.1-.9 2.1-2.1 0-1-.7-1.8-1.7-1.8-.9 0-1.5.7-1.5 1.5" stroke="#222" stroke-width="1.4" stroke-linecap="round"/><path d="M11.4 2.8v14.8c0 1.2-.8 2-1.9 2-.7 0-1.3-.4-1.5-1" stroke="#222" stroke-width="1.4" stroke-linecap="round"/></svg>'

const SVG_PIANO = '<svg viewBox="0 0 22 18" width="17" height="14" fill="none"><rect x="1" y="2" width="20" height="14" rx="1.5" fill="#fff" stroke="#222" stroke-width="1.5"/><path d="M6 2v14M11 2v14M16 2v14" stroke="#222" stroke-width="1"/><rect x="4.3" y="2" width="3.2" height="8.5" rx="0.5" fill="#1a1a1a"/><rect x="9.4" y="2" width="3.2" height="8.5" rx="0.5" fill="#1a1a1a"/><rect x="14.5" y="2" width="3.2" height="8.5" rx="0.5" fill="#1a1a1a"/></svg>'

const SVG_BASS = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none"><g transform="rotate(42 12 12)"><rect x="10.8" y="1" width="2.4" height="10" rx="0.8" fill="#5c3d28"/><rect x="10" y="0.6" width="4" height="2.4" rx="0.8" fill="#442b1a"/><path d="M7.5 11.5c0-1.8 1.5-2.8 4.5-2.8s4.5 1 4.5 2.8c0 1.3-.9 2.1-.9 3.3 0 1.4 1.3 2.2 1.3 4.2 0 2.4-2.1 4-4.9 4s-4.9-1.6-4.9-4c0-2 1.3-2.8 1.3-4.2 0-1.2-.9-2-.9-3.3z" fill="#c93636" stroke="#7d1c1c" stroke-width="0.9"/><path d="M9.6 12.2c-.8 1.4-.6 3.5.3 5.2h3c.9-1.7 1.1-3.8.3-5.2h-3.6z" fill="#fff" opacity="0.9"/><rect x="10.4" y="15.2" width="3.2" height="1.4" rx="0.4" fill="#222"/><rect x="10.5" y="18.6" width="3" height="1.1" rx="0.4" fill="#b4bac2"/></g></svg>'

const SVG_DRUMS = '<svg viewBox="0 0 24 22" width="17" height="15" fill="none"><path d="M4 9.5v5.8c0 2.2 3.6 3.8 8 3.8s8-1.6 8-3.8V9.5" fill="#c93636" stroke="#7d1c1c" stroke-width="1"/><ellipse cx="12" cy="9.5" rx="8" ry="3.2" fill="#f7efd4" stroke="#7d1c1c" stroke-width="1.1"/><path d="M6.5 11.8v4.6M10 12.6v4.8M14 12.6v4.8M17.5 11.8v4.6" stroke="#d5d8de" stroke-width="1.2"/><path d="M4 3.5l14.5 7M20 3.5l-14.5 7" stroke="#b5834d" stroke-width="1.6" stroke-linecap="round"/></svg>'

const SVG_FRIENDS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none"><circle cx="9" cy="7.5" r="3.4" fill="#2b78c6"/><path d="M3 19.5c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" fill="#2b78c6"/><circle cx="16.5" cy="8.5" r="2.7" fill="#4a9ae8"/><path d="M13.8 19.5c.6-2.5 2.4-4.2 4.7-4.2 1.8 0 3.2 1.1 3.5 4.2" fill="#4a9ae8"/></svg>'

function iconSpan(svg, extraClass = '') {
  return h('span', { class: `sched-ico ${extraClass}`.trim(), 'aria-hidden': 'true', html: svg })
}

function instrumentIcon(name) {
  const n = String(name || '').trim().toLowerCase()
  if (/piano|keys|teclado/.test(n)) return iconSpan(SVG_PIANO, 'sched-ico-piano')
  if (/\bbass\b|\bbajo\b/.test(n)) return iconSpan(SVG_BASS, 'sched-ico-bass')
  if (/drum|bater/.test(n)) return iconSpan(SVG_DRUMS, 'sched-ico-drums')
  return null
}

function foldPlain(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
}

function renderSubtitle(subtitle, color) {
  const raw = String(subtitle || '').trim()
  if (!raw) return null
  const folded = foldPlain(raw)
  const noParens = folded.includes('semana') || folded.includes('congreso') || (raw.startsWith('(') && raw.endsWith(')'))
  const friends = folded.includes('amigos') ? iconSpan(SVG_FRIENDS, 'sched-ico-friends') : null
  const content = noParens
    ? [raw, friends ? ' ' : null, friends]
    : ['(', raw, friends ? ' ' : null, friends, ')']
  return h('div', { class: 'sched-sub', style: color ? { color } : null }, ...content)
}

export function renderScheduleCard(svc, { onOpen } = {}) {
  const theme = cardTheme(svc)
  const header = scheduleHeader(svc.date) || svc.name || '—'
  const voices = (svc.voices || []).map((v) => String(v || '').trim()).filter(Boolean)
  const inst = svc.instruments || []

  let voicesBody = null
  if (voices.length > 2) {
    voicesBody = h('ul', { class: 'sched-list' }, h('li', {}, voices.join(', ')))
  } else if (voices.length > 0) {
    voicesBody = h('ul', { class: 'sched-list' }, ...voices.map((v) => h('li', {}, v)))
  }

  const card = h('article', {
    class: 'sched-card',
    style: { background: theme.bg, borderLeftColor: theme.accent, color: theme.ink },
    onclick: onOpen ? () => onOpen(svc) : null
  },
    h('h3', { style: theme.title ? { color: theme.title } : null }, header),
    renderSubtitle(svc.subtitle, theme.title),
    h('div', { class: 'sched-leader' },
      h('span', { class: 'sched-leader-k' }, 'LEADER'),
      iconSpan(SVG_MIC, 'sched-ico-mic'),
      h('span', { class: 'sched-leader-sep', 'aria-hidden': 'true' }, '|'),
      h('span', { class: 'sched-leader-v' }, svc.leader || '')
    ),
    h('div', { class: 'sched-section sched-voices' },
      h('div', { class: 'sched-voices-head' },
        h('span', {}, 'Voices'),
        iconSpan(SVG_CLEF, 'sched-ico-clef')
      ),
      voicesBody
    ),
    h('div', { class: 'sched-section sched-instruments' },
      h('div', { class: 'sched-inst-head' }, 'INSTRUMENTOS'),
      h('ul', { class: 'sched-list' },
        ...inst.map((i) => {
          const ico = instrumentIcon(i.name)
          const tail = i.player ? `: ${i.player}` : ':'
          if (!ico) return h('li', {}, `${i.name}${tail}`)
          return h('li', {},
            h('span', {}, i.name),
            ' ',
            ico,
            h('span', {}, tail)
          )
        })
      )
    ),
    h('div', { class: 'sched-ujier' },
      h('span', { class: 'sched-ujier-k' }, 'UJIER:'),
      svc.ujier ? h('span', { class: 'sched-ujier-v' }, svc.ujier) : null
    )
  )
  return card
}

export function buildPoster(svcList, { month, practiceNotes, banner, songsHref = '#/songs' }) {
  const poster = h('div', { class: 'sched-poster', id: 'schedule-poster' },
    h('div', { class: 'sched-title' }, posterMonthLabel(month, 'en')),
    h('div', { class: 'sched-poster-head' },
      h('a', { class: 'sched-songs-link', href: songsHref },
        iconSpan(SVG_LINK, 'sched-ico-link'),
        h('span', { class: 'sched-songs-text' }, 'LIST OF SONGS')
      ),
      h('div', { class: 'sched-practice' }, practiceNotes || ''),
      banner ? h('div', { class: 'banner-pill' }, banner) : null
    ),
    h('div', { class: 'sched-grid' },
      ...svcList.map((s) => renderScheduleCard(s))
    )
  )
  return poster
}

export function renderMonthCalendar({ month, services, weekdays, today, onDay }) {
  const cells = monthGrid(month)
  const todayVal = today || todayIso()
  return h('div', { class: 'cal' },
    h('div', { class: 'cal-weekdays' },
      ...weekdays.map((w) => h('span', {}, w))
    ),
    h('div', { class: 'cal-grid', role: 'grid' },
      ...cells.map((cell) => {
        const list = servicesOnDate(services, cell.iso)
        const isToday = cell.iso === todayVal
        const labelParts = [cell.iso, ...list.map((s) => [s.subtitle || s.name, s.leader].filter(Boolean).join(', '))]
        return h('button', {
          type: 'button',
          class: 'cal-cell' + (cell.inMonth ? '' : ' is-out') + (isToday ? ' is-today' : '') + (list.length ? ' has-svc' : ''),
          'data-date': cell.iso,
          'aria-label': labelParts.filter(Boolean).join('. '),
          'aria-current': isToday ? 'date' : undefined,
          onclick: onDay ? () => onDay(cell.iso, list) : null
        },
          h('span', { class: 'cal-num' }, String(cell.day)),
          h('span', { class: 'cal-chips' },
            ...list.map((svc) => {
              const theme = cardTheme(svc)
              const title = svc.subtitle || svc.name || ''
              return h('span', {
                class: 'cal-chip',
                style: { background: theme.bg, color: theme.ink, borderColor: theme.accent }
              },
                title ? h('span', { class: 'cal-chip-name' }, title) : null,
                svc.leader ? h('span', { class: 'cal-chip-lead' }, svc.leader) : (!title ? '·' : null)
              )
            })
          )
        )
      })
    )
  )
}

export { currentMonth, shiftMonth, monthLabel, posterMonthLabel, servicesForMonth, servicesOnDate, todayIso, monthGrid }

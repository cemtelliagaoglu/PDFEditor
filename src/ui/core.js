// Shared plumbing: engine calls, app state, small DOM helpers, dialogs.
import { icon } from './icons.js'
export { icon }
export const $ = s => document.querySelector(s)
export const native = (m, a) => window.native.call(m, a).catch(e => { throw new Error(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) })

export const S = { tabs: [], active: null, mode: 'view', tool: 'select', sel: null, style: { color: '#cf3f2b', width: 2, opacity: 1, size: 12 }, settings: {}, env: {}, recents: [] }
export const tab = () => S.active

let port, seq = 0; const waiting = new Map(), queue = []
export const onEvent = {}
window.addEventListener('message', e => {
  if (e.source !== window || e.data !== 'engine') return
  port = e.ports[0]
  port.onmessage = ({ data: m }) => {
    if (m.event) return onEvent[m.event]?.(m)
    const w = waiting.get(m.id); if (!w) return
    waiting.delete(m.id); m.error ? w[1](Object.assign(new Error(m.error), { code: m.code })) : w[0](m.result)
  }
  queue.splice(0).forEach(m => port.postMessage(m))
})
export const rpc = (method, args) => new Promise((ok, no) => { const m = { id: ++seq, method, args }; waiting.set(m.id, [ok, no]); port ? port.postMessage(m) : queue.push(m) })
export const failAll = msg => { for (const w of waiting.values()) w[1](new Error(msg)); waiting.clear(); port = null }
export const call = (method, ...args) => rpc('call', { id: tab().id, method, args })

export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else if (k === 'html') n.innerHTML = v // only ever used with icon()
    else if (k === 'style') Object.assign(n.style, v)
    else if (k in n && !['list', 'form'].includes(k) && typeof v !== 'string') n[k] = v
    else n.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v)
  }
  n.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false)); return n
}
export const btn = (ic, title, onclick, props = {}) => el('button', { type: 'button', title, 'aria-label': title, html: icon(ic), onclick, ...props })
export const svg = (tag, props) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); return n }

export function toast(text, { bad, action, run } = {}) {
  const t = el('div', { cls: 'toast' + (bad ? ' bad' : '') }, text, action && el('button', { onclick: () => { t.remove(); run() } }, action))
  $('#toasts').append(t); setTimeout(() => t.remove(), bad ? 7000 : 4500)
}
export const guard = fn => async (...a) => { try { return await fn(...a) } catch (e) { console.error(e); if (e.message) toast(e.message, { bad: true }) } }

const progress = { text: '', value: null, n: 0 }
export const drawStatus = { fn: () => {} }
export const getProgress = () => progress.n ? progress : null
onEvent.progress = m => { progress.text = m.text; progress.value = m.value; drawStatus.fn() }
export async function busy(text, promise) {
  progress.n++; progress.text = text; progress.value = null; drawStatus.fn()
  try { return await promise } finally { progress.n--; drawStatus.fn() }
}

// Declarative dialog. fields: { key, label, type, value, options, show, ... } -> values, or null when cancelled
export function form({ title, text, fields = [], ok = 'Apply', wide, check, body }) {
  return new Promise(resolve => {
    const v = Object.fromEntries(fields.filter(f => f.key).map(f => [f.key, f.value ?? (f.type === 'check' ? false : f.type === 'select' ? opts(f)[0][0] : '')])), rows = [], err = el('p', { cls: 'err', role: 'alert' })
    const sync = () => rows.forEach(([f, n]) => { n.hidden = f.show ? !f.show(v) : false })
    for (const f of fields) { const n = field(f, v, sync); rows.push([f, n]) }
    const go = el('button', { cls: 'btn go', type: 'submit' }, ok)
    const d = el('dialog', { cls: wide ? 'wide' : '' }, el('form', { method: 'dialog', onsubmit: async e => {
      e.preventDefault(); err.textContent = ''; go.disabled = true
      try { if (check) await check(v); done(v) } catch (x) { err.textContent = x.message } finally { go.disabled = false }
    } }, el('h2', {}, title), text && el('p', {}, text), body, rows.map(r => r[1]), err, el('div', { cls: 'end' }, el('button', { cls: 'btn', type: 'button', onclick: () => done(null) }, 'Cancel'), go)))
    const done = r => { d.close(); d.remove(); resolve(r) }
    d.addEventListener('cancel', e => { e.preventDefault(); done(null) })
    document.body.append(d); sync(); d.showModal(); d.querySelector('input:not([type=color]),select,textarea')?.focus()
  })
}
const opts = f => f.options.map(o => Array.isArray(o) ? o : [o, o])
export function field(f, v, sync = () => {}) {
  const set = x => { v[f.key] = x; f.change?.(x); sync() }
  if (f.type === 'note') return el('p', {}, f.label)
  if (f.type === 'check') return el('label', { cls: 'c' }, el('input', { type: 'checkbox', checked: !!v[f.key], onchange: e => set(e.target.checked) }), f.label)
  let n
  if (f.type === 'select') n = el('select', { onchange: e => set(e.target.value) }, opts(f).map(([k, l]) => el('option', { value: k, selected: k === v[f.key] }, l)))
  else if (f.type === 'textarea') n = el('textarea', { oninput: e => set(e.target.value), placeholder: f.placeholder }, v[f.key])
  else if (f.type === 'file') { const l = el('span', {}, v[f.key] ? base(v[f.key]) : 'No file chosen'); n = el('div', { cls: 'btns', style: { margin: 0, alignItems: 'center' } }, el('button', { type: 'button', cls: 'btn', onclick: guard(async () => { const p = await native('pick', { types: f.types, folder: f.folder }); if (p) { set(p); l.textContent = base(p) } }) }, 'Choose…'), l) }
  else if (f.type === 'range') { const o = el('output', {}, v[f.key]); n = el('span', { style: { display: 'flex', gap: '8px' } }, el('input', { type: 'range', min: String(f.min), max: String(f.max), step: String(f.step || 1), value: String(v[f.key]), style: { flex: 1 }, oninput: e => { o.textContent = e.target.value; set(+e.target.value) } }), o) }
  else n = el('input', { type: f.type || 'text', value: String(v[f.key]), min: f.min?.toString(), max: f.max?.toString(), step: f.step?.toString(), placeholder: f.placeholder, required: f.required, autocomplete: 'off', oninput: e => set(f.type === 'number' ? +e.target.value : e.target.value) })
  return el('label', { cls: 'f' }, f.label, n)
}
export const base = p => p.split(/[\\/]/).pop()
export const stem = n => n.replace(/\.[^.]+$/, '')
export const hex = c => { if (!c?.length) return '#000000'; if (c.length === 1) c = [c[0], c[0], c[0]]; if (c.length === 4) c = [0, 1, 2].map(i => (1 - c[i]) * (1 - c[3])); return '#' + c.map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('') }
export const unhex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)

export function drag(e, move, up) {
  e.preventDefault(); const x = e.clientX, y = e.clientY; let moved = false
  const m = ev => { if (!moved && Math.hypot(ev.clientX - x, ev.clientY - y) < 3) return; moved = true; move(ev.clientX - x, ev.clientY - y, ev) }
  const u = ev => { removeEventListener('pointermove', m); removeEventListener('pointerup', u); removeEventListener('pointercancel', u); up?.(moved, ev) }
  addEventListener('pointermove', m); addEventListener('pointerup', u); addEventListener('pointercancel', u)
}
// "1-3, 7" -> [0,1,2,6]; empty means every page
export function pageList(s, count) {
  if (!String(s || '').trim()) return null
  return [...new Set(String(s).split(/[,;]/).flatMap(p => { const m = /^\s*(\d*)\s*(-?)\s*(\d*)\s*$/.exec(p); if (!m || (!m[1] && !m[3])) throw new Error(`"${p.trim()}" is not a page range`); const a = +(m[1] || 1), b = m[2] ? +(m[3] || count) : a; if (a < 1 || b > count || a > b) throw new Error(`Pages ${p.trim()} do not exist (1-${count})`); return Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i) }))]
}

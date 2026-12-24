// The page view: rendering, selection, and every tool that works directly on a page.
import { $, S, tab, call, rpc, el, btn, svg, icon, toast, guard, drag, hex, unhex, native, form, busy, base } from './core.js'

const view = $('#view'), pagesEl = $('#pages'), dpr = () => window.devicePixelRatio || 1
export const hooks = { changed() {}, selection() {}, tool() {}, page() {} }
let io

// ---------- layout and rendering ----------

export function showDoc() {
  const t = tab(); io?.disconnect(); pagesEl.replaceChildren(); closeEditor(); select(null); if (!t) return
  pagesEl.className = (t.two ? 'two ' : '')
  view.className = t.theme || ''
  io = new IntersectionObserver(es => { for (const e of es) { e.target.near = e.isIntersecting; if (e.isIntersecting) paint(e.target); else if (e.target.painted) { e.target.querySelector('canvas')?.remove(); e.target.painted = null } } }, { root: view, rootMargin: '900px' })
  t.info.sizes.forEach((s, i) => { const p = el('div', { cls: 'page', 'data-page': String(i), 'aria-label': `Page ${i + 1}` }); p.i = i; p.append(svg('svg', { class: 'marks' }), el('div', { cls: 'layer' })); pagesEl.append(p); io.observe(p) })
  resize(); view.scrollTop = t.scroll?.[1] || 0; view.scrollLeft = t.scroll?.[0] || 0
}
function resize() {
  const t = tab()
  for (const p of pagesEl.children) { const s = t.info.sizes[p.i]; p.style.width = s[0] * t.zoom + 'px'; p.style.height = s[1] * t.zoom + 'px'; const m = p.querySelector('svg.marks'); m.setAttribute('viewBox', `0 0 ${s[0]} ${s[1]}`) }
  if (t.two) pagesEl.style.width = Math.max(...t.info.sizes.map(s => s[0])) * t.zoom * 2 + 80 + 'px'; else pagesEl.style.width = ''
}
export const pageEl = i => pagesEl.children[i]
const near = () => [...pagesEl.children].filter(p => p.near)

async function paint(p) {
  const t = tab(), key = `${t.ver}/${t.zoom}/${dpr()}`
  if (p.painted === key || p.painting === key) return
  p.painting = key
  const s = t.info.sizes[p.i], scale = Math.min(t.zoom * dpr(), Math.sqrt(24e6 / (s[0] * s[1])))
  try {
    const r = await call('render', p.i, scale)
    if (tab() !== t || !p.near || p.painting !== key) return
    const c = el('canvas', { width: r.w, height: r.h }); c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), r.w, r.h), 0, 0)
    p.querySelector('canvas')?.remove(); p.prepend(c); p.painted = key
    await layer(p)
  } catch (e) { if (tab() === t) console.error(e) } finally { if (p.painting === key) p.painting = null }
}
export const repaint = () => near().forEach(paint)
export const relayer = () => near().forEach(p => layer(p).catch(console.error))

// Run an engine method that changes the document, then bring the window up to date.
export async function change(method, ...args) {
  const r = await call(method, ...args); await changed(); return r
}
export async function changed() {
  const t = tab(), before = JSON.stringify(t.info.sizes)
  t.info = await rpc('call', { id: t.id, method: 'info' }); t.ver++
  if (tab() !== t) return
  if (JSON.stringify(t.info.sizes) !== before) { t.scroll = [view.scrollLeft, view.scrollTop]; showDoc() } else repaint()
  hooks.changed()
}

let zoomTimer
export function setZoom(z, at) {
  const t = tab(); if (!t) return
  z = Math.max(0.1, Math.min(8, z)); const r = view.getBoundingClientRect(), x = at ? at[0] - r.left : r.width / 2, y = at ? at[1] - r.top : r.height / 2
  const k = z / t.zoom, sx = view.scrollLeft, sy = view.scrollTop
  closeEditor(true); t.fitted = false; t.zoom = z; resize(); view.scrollLeft = (sx + x) * k - x; view.scrollTop = (sy + y) * k - y
  relayer(); clearTimeout(zoomTimer); zoomTimer = setTimeout(repaint, 120); hooks.page()
}
export function fit(page) {
  const t = tab(), s = t.info.sizes[current()], w = (view.clientWidth - 64) / (t.two ? 2 : 1) - (t.two ? 8 : 0)
  setZoom(page ? Math.min(w / s[0], (view.clientHeight - 48) / s[1]) : Math.min(w / s[0], 3)); t.fitted = !page; if (page) goto(current())
}
new ResizeObserver(() => { const t = tab(); if (t?.fitted && !editor && !S.sel && view.clientWidth) fit() }).observe(view) // panels and the window change the room we have
export function current() {
  const mid = view.getBoundingClientRect().top + view.clientHeight / 3; let c = 0
  for (const p of pagesEl.children) { if (p.getBoundingClientRect().top <= mid) c = p.i; else break }
  return c
}
export function goto(i, y = 0) { const p = pageEl(Math.max(0, Math.min(i, pagesEl.children.length - 1))); if (p) view.scrollTop += p.getBoundingClientRect().top - view.getBoundingClientRect().top - 16 + y * tab().zoom }
view.addEventListener('scroll', () => { hooks.page() }, { passive: true })
view.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); setZoom(tab().zoom * Math.exp(-e.deltaY * (Math.abs(e.deltaY) > 40 ? 0.002 : 0.01)), [e.clientX, e.clientY]) }, { passive: false })

// ---------- what lies on top of a page ----------

const place = (n, r) => { const z = tab().zoom; Object.assign(n.style, { left: r[0] * z + 'px', top: r[1] * z + 'px', width: (r[2] - r[0]) * z + 'px', height: (r[3] - r[1]) * z + 'px' }); return n }
async function layer(p) {
  const t = tab(), i = p.i, box = p.querySelector('.layer'), mode = S.mode, out = [], token = p.token = {}
  const edit = mode === 'edit', forms = mode === 'forms'
  const [annots, widgets, links, blocks, images] = await Promise.all([call('annots', i), t.info.hasForm ? call('widgets', i) : [], call('links', i), edit && S.tool === 'edit' ? call('blocks', i) : [], edit && ['edit', 'image'].includes(S.tool) ? call('images', i) : []])
  if (p.token !== token || tab() !== t) return
  for (const o of images) out.push(object('image', i, o, o.rect))
  for (const b of blocks) out.push(place(el('div', { cls: 'block', title: b.runs[0].family, onpointerdown: e => { e.stopPropagation(); if (e.button) return; editBlock(p, b) } }), b.bbox))
  for (const o of links) out.push(edit ? object('link', i, o, o.rect) : place(el('a', { cls: 'a', title: o.external ? o.uri : `Go to page ${o.page + 1}`, onclick: () => { if (S.tool === 'select') o.external ? native('external', o.uri) : goto(o.page) } }), o.rect))
  for (const o of widgets) out.push(forms ? object('widget', i, o, o.rect) : fieldInput(i, o))
  for (const o of annots) if (!edit || S.tool === 'edit') out.push(object('annot', i, o, o.quads ? bound(o.quads) : o.rect))
  box.replaceChildren(...out)
  if (S.sel?.page === i) { const again = out.find(n => n.key === S.sel.key); again ? select(again.obj) : select(null) }
  marks(p)
}
export const bound = q => [Math.min(...q.map(a => Math.min(a[0], a[4]))), Math.min(...q.map(a => Math.min(a[1], a[3]))), Math.max(...q.map(a => Math.max(a[2], a[6]))), Math.max(...q.map(a => Math.max(a[5], a[7])))]

const FIXED = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly']) // tied to text: cannot be moved
function object(kind, page, data, rect) {
  const key = kind + ':' + (data.id ?? data.index), obj = { kind, page, data, rect, key }
  const n = place(el('div', { cls: `obj ${kind}`, title: data.contents || data.uri || data.name || '' }), rect)
  n.key = key; n.obj = obj; obj.el = n
  n.addEventListener('pointerdown', e => {
    if (e.button || !['select', 'edit', 'image'].includes(S.tool)) { if (S.tool === 'erase' && kind === 'annot') { e.stopPropagation(); remove(obj) } return }
    e.stopPropagation(); view.focus({ preventScroll: true }); select(obj)
    if (FIXED.has(data.type)) return
    const z = tab().zoom, [x0, y0, x1, y1] = rect
    drag(e, (dx, dy) => place(n, [x0 + dx / z, y0 + dy / z, x1 + dx / z, y1 + dy / z]), (moved, ev) => { if (moved) setRect(obj, [x0 + (ev.clientX - e.clientX) / z, y0 + (ev.clientY - e.clientY) / z, x1 + (ev.clientX - e.clientX) / z, y1 + (ev.clientY - e.clientY) / z]) })
  })
  if (data.type === 'Text' || data.type === 'FreeText') n.addEventListener('dblclick', () => $('#inspector textarea')?.focus())
  return n
}
export function select(obj) {
  document.querySelectorAll('.obj.on').forEach(n => { n.classList.remove('on'); n.querySelectorAll('.h').forEach(h => h.remove()) })
  S.sel = obj
  if (obj && !obj.el.isConnected && !pagesEl.contains(obj.el)) obj.el = [...document.querySelectorAll('.obj')].find(n => n.key === obj.key && n.obj.page === obj.page) || obj.el
  if (obj) {
    const n = obj.el; n.classList.add('on')
    if (!FIXED.has(obj.data.type)) for (const [hx, hy] of [[0, 0], [1, 0], [0, 1], [1, 1], [.5, 0], [.5, 1], [0, .5], [1, .5]]) {
      const corner = hx !== .5 && hy !== .5
      n.append(el('div', { cls: 'h', style: { left: hx * 100 + '%', top: hy * 100 + '%', cursor: corner ? (hx === hy ? 'nwse-resize' : 'nesw-resize') : hx === .5 ? 'ns-resize' : 'ew-resize' }, onpointerdown: e => {
        e.stopPropagation(); const z = tab().zoom, r0 = obj.rect; let r = r0
        const lock = corner && (obj.kind === 'image' || obj.data.type === 'Stamp')
        drag(e, (dx, dy, ev) => {
          r = [...r0]; dx /= z; dy /= z
          if (lock !== ev.shiftKey && corner) { const w = r0[2] - r0[0], h = r0[3] - r0[1], k = Math.max(0.05, 1 + ((hx ? dx : -dx) / w + (hy ? dy : -dy) / h) / 2); dx = (hx ? 1 : -1) * w * (k - 1); dy = (hy ? 1 : -1) * h * (k - 1) }
          if (hx === 0) r[0] = Math.min(r0[2] - 4, r0[0] + dx); if (hx === 1) r[2] = Math.max(r0[0] + 4, r0[2] + dx)
          if (hy === 0) r[1] = Math.min(r0[3] - 4, r0[1] + dy); if (hy === 1) r[3] = Math.max(r0[1] + 4, r0[3] + dy)
          place(n, r)
        }, moved => { if (moved) setRect(obj, r) })
      } }))
    }
  }
  hooks.selection()
}
const setRect = guard(async (o, rect) => {
  const d = o.data; o.rect = rect
  if (o.kind === 'annot') await change('updateAnnot', o.page, d.id, { rect })
  else if (o.kind === 'image') await change('editImage', o.page, d.index, { rect })
  else if (o.kind === 'link') await change('updateLink', o.page, d.index, { rect })
  else await change('updateField', o.page, d.id, { rect })
})
export const remove = guard(async (o = S.sel) => {
  if (!o) return; const d = o.data; select(null)
  if (o.kind === 'annot') await change('deleteAnnot', o.page, d.id)
  else if (o.kind === 'image') await change('editImage', o.page, d.index, { remove: true })
  else if (o.kind === 'link') await change('deleteLink', o.page, d.index)
  else await change('deleteField', o.page, d.id)
})

function fieldInput(page, w) {
  const z = tab().zoom, h = (w.rect[3] - w.rect[1]) * z, set = guard(v => change('setField', page, w.id, v)), common = { cls: 'field', title: w.name, 'aria-label': w.name, disabled: w.readOnly }
  let n
  if (w.type === 'checkbox' || w.type === 'radiobutton') n = el('input', { ...common, type: w.type === 'checkbox' ? 'checkbox' : 'radio', checked: w.checked, onclick: e => { e.preventDefault(); set() } })
  else if (w.type === 'combobox' || w.type === 'listbox') n = el('select', { ...common, onchange: e => set(e.target.value) }, !w.options.includes(w.value) && el('option', { value: w.value }, w.value), w.options.map(o => el('option', { value: o, selected: o === w.value }, o)))
  else if (w.type === 'signature') n = el('button', { ...common, title: 'Click to sign', onclick: () => hooks.signField(page, w) })
  else if (w.type === 'text') { n = el(w.multiline ? 'textarea' : 'input', { ...common, maxLength: w.max > 0 ? w.max : undefined, onchange: e => set(e.target.value), onkeydown: e => { e.stopPropagation(); if (e.key === 'Enter' && !w.multiline) n.blur() } }); n.value = w.value }
  else return el('span')
  n.style.fontSize = Math.min(w.multiline ? 12 * z : h * 0.68, 16 * z) + 'px'
  // the page already shows the value; keep the control see-through until it is used
  if (['text', 'combobox', 'listbox'].includes(w.type)) { n.style.color = 'transparent'; n.addEventListener('focus', () => { n.style.color = '' }); n.addEventListener('blur', () => { n.style.color = 'transparent' }) }
  return place(n, w.rect)
}

// ---------- marks: text selection, search hits ----------

const poly = (q, cls) => svg('polygon', { class: cls, points: `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}` })
export function marks(p) {
  if (!p) return; const m = p.querySelector('svg.marks'), t = tab(); m.replaceChildren()
  t.hits?.forEach((h, k) => { if (h.page === p.i) h.quads.forEach(q => m.append(poly(q, 'hit' + (k === t.hit ? ' now' : '')))) })
  if (t.textSel?.page === p.i) t.textSel.quads.forEach(q => m.append(poly(q, 'sel')))
}
export const drawMarks = () => near().forEach(marks)
export function clearText() { const t = tab(); if (!t?.textSel) return; t.textSel = null; $('.pop')?.remove(); drawMarks() }

const at = (e, p) => { const r = p.getBoundingClientRect(), z = tab().zoom, s = tab().info.sizes[p.i]; return [Math.max(0, Math.min(s[0], (e.clientX - r.left) / z)), Math.max(0, Math.min(s[1], (e.clientY - r.top) / z))] }

function selectText(e, p, done) {
  const t = tab(), a = at(e, p); let busy = false, next = null
  clearText()
  const ask = async (b, mode) => { if (busy) { next = [b, mode]; return } busy = true; try { const r = await call('select', p.i, a, b, mode); t.textSel = r.quads.length ? { page: p.i, ...r } : null; marks(p) } finally { busy = false; if (next) { const n = next; next = null; await ask(...n) } } }
  if (e.detail > 1) { e.preventDefault(); ask(a, e.detail === 2 ? 'words' : 'lines').then(() => done(p)); return }
  drag(e, (dx, dy, ev) => { ask(at(ev, p)) }, async (moved, ev) => { if (!moved) return; await ask(at(ev, p)); while (busy) await new Promise(r => setTimeout(r, 10)); done(p) })
}
const MARKUP = { highlight: ['Highlight', '#ffd23f'], underline: ['Underline', '#2c7a51'], strike: ['StrikeOut', '#cf3f2b'], squiggly: ['Squiggly', '#cf3f2b'] }
export const markText = guard(async kind => { const s = tab().textSel; if (!s) return; clearText(); const [type, color] = MARKUP[kind]; await change('addAnnot', s.page, { type, quads: s.quads, color: S.style['c:' + kind] || color, opacity: S.style.opacity, author: S.settings.author }) })
export const markColor = kind => S.style['c:' + kind] || MARKUP[kind][1]
export const copyText = async () => { const s = tab()?.textSel; if (s) { await navigator.clipboard.writeText(s.text); toast('Copied') } }
function popover(p) {
  const s = tab().textSel; $('.pop')?.remove(); if (!s) return
  const b = bound(s.quads), z = tab().zoom
  p.append(el('div', { cls: 'pop', style: { left: (b[0] + b[2]) / 2 * z + 'px', top: b[3] * z + 'px' }, onpointerdown: e => e.stopPropagation() },
    btn('copy', 'Copy', () => { copyText(); clearText() }), btn('highlighter', 'Highlight', () => markText('highlight')), btn('underline', 'Underline', () => markText('underline')), btn('strikethrough', 'Strike through', () => markText('strike')),
    btn('link', 'Add link', () => linkOver(s.page, b)), btn('eye-off', 'Mark for redaction', guard(async () => { clearText(); await change('markRedactions', [{ page: s.page, quads: s.quads }]) }))))
}

// ---------- tools ----------

export const DRAW = { square: 'Square', circle: 'Circle', line: 'Line', arrow: 'Line', measure: 'Line', ink: 'Ink', polygon: 'Polygon', free: 'FreeText', note: 'Text', redact: 'Redact', link: 1, crop: 1, stamp: 1, signature: 1, image: 1, attach: 1 }
export function setTool(tool, data) {
  closeEditor(true); clearText(); if (S.sel) select(null)
  const relay = S.tool === 'edit' || tool === 'edit' || S.tool === 'image' || tool === 'image'
  S.tool = tool; S.toolData = data; cancelPoly()
  view.dataset.tool = tool === 'hand' ? 'hand' : tool === 'erase' ? 'erase' : MARKUP[tool] || tool === 'addtext' ? 'text' : DRAW[tool] || tool.startsWith('field:') ? 'draw' : ''
  view.classList.toggle('showblocks', tool === 'edit')
  ghost(tool === 'signature' || tool === 'stamp' ? data : null)
  if (relay) relayer(); hooks.tool()
}
let ghostEl
function ghost(d) {
  ghostEl?.remove(); ghostEl = null; if (!d) return
  ghostEl = d.url ? el('img', { cls: 'ghost', src: d.url }) : el('div', { cls: 'ghost', style: { border: `2px solid ${d.color}`, color: d.color, display: 'grid', placeItems: 'center', font: 'bold 14px Helvetica,Arial' } }, d.text)
}
view.addEventListener('pointermove', e => {
  if (!ghostEl) return; const p = e.target.closest?.('.page'); if (!p) { ghostEl.remove(); return }
  const d = S.toolData, z = tab().zoom, [x, y] = at(e, p); if (ghostEl.parentNode !== p) p.append(ghostEl)
  Object.assign(ghostEl.style, { position: 'absolute', left: (x - d.w / 2) * z + 'px', top: (y - d.h / 2) * z + 'px', width: d.w * z + 'px', height: d.h * z + 'px' })
})

let polyPts = null
function cancelPoly() { polyPts = null; document.querySelectorAll('.preview').forEach(n => n.remove()) }
const preview = (p, tag, props) => { document.querySelectorAll('.preview').forEach(n => n.remove()); const n = svg(tag, { ...props, class: 'preview ' + (props.class || '') }); p.querySelector('svg.marks').append(n); return n }
const units = pt => { const mm = pt * 25.4 / 72; return S.settings.inches ? `${(pt / 72).toFixed(2)} in` : mm >= 100 ? `${(mm / 10).toFixed(1)} cm` : `${mm.toFixed(1)} mm` }

view.addEventListener('pointerdown', e => {
  if (e.button === 1 || S.tool === 'hand') { const x = view.scrollLeft, y = view.scrollTop; drag(e, (dx, dy) => { view.scrollLeft = x - dx; view.scrollTop = y - dy }); return }
  if (e.button || !tab()) return
  const p = e.target.closest('.page')
  if (e.target.closest('.editor,.grip,.pop,.field')) return
  if (editor) { closeEditor(true); if (S.tool !== 'addtext') return }
  if (!p) { select(null); clearText(); return }
  view.focus({ preventScroll: true })
  const tool = S.tool, i = p.i, st = S.style, a = at(e, p), z = tab().zoom, add = guard(o => change('addAnnot', i, { author: S.settings.author, opacity: st.opacity, ...o }))
  if (tool === 'select' || tool === 'edit') { select(null); if (tool === 'select') selectText(e, p, popover); return }
  if (MARKUP[tool]) return selectText(e, p, () => markText(tool))
  if (tool === 'addtext') { e.preventDefault(); return newText(p, a) }
  if (tool === 'note') return form({ title: 'Add note', fields: [{ key: 'text', label: 'Note', type: 'textarea' }], ok: 'Add' }).then(v => v?.text && add({ type: 'Text', rect: [a[0], a[1], a[0] + 20, a[1] + 20], contents: v.text, color: st.color }))
  if (tool === 'stamp' || tool === 'signature') {
    const d = S.toolData, rect = [a[0] - d.w / 2, a[1] - d.h / 2, a[0] + d.w / 2, a[1] + d.h / 2]
    return add({ type: 'Stamp', kind: tool === 'stamp' ? 'Stamp' : 'Signature', rect, image: d.data, stamp: d.text, color: d.color, opacity: 1 }).then(id => { if (!id) return; setTool('select'); pick('annot:' + id, i) })
  }
  if (tool === 'attach') return guard(async () => { const f = await native('pick', {}); if (f) await add({ type: 'FileAttachment', rect: [a[0], a[1], a[0] + 16, a[1] + 20], file: { name: base(f), data: await native('readFile', f) } }) })()
  if (tool === 'ink') {
    const pts = [a]; const n = preview(p, 'polyline', { class: 'trace', stroke: st.color, 'stroke-width': st.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: st.opacity })
    return drag(e, (dx, dy, ev) => { for (const c of ev.getCoalescedEvents?.() || [ev]) pts.push(at(c, p)); n.setAttribute('points', pts.join(' ')) }, moved => { moved ? add({ type: 'Ink', ink: [thin(pts)], color: st.color, width: st.width }).then(() => n.remove()) : n.remove() })
  }
  if (tool === 'polygon') {
    if (!polyPts || polyPts.page !== i) polyPts = Object.assign([], { page: i })
    if (e.detail > 1 && polyPts.length > 2) { const v = [...polyPts]; cancelPoly(); return add({ type: 'Polygon', vertices: v, color: st.color, width: st.width, fill: st.fill }) }
    polyPts.push(a); preview(p, 'polyline', { class: 'trace', stroke: st.color, 'stroke-width': st.width, points: polyPts.join(' ') }); return
  }
  if (['line', 'arrow', 'measure'].includes(tool)) {
    const n = preview(p, 'line', { class: 'trace', stroke: st.color, 'stroke-width': st.width, x1: a[0], y1: a[1], x2: a[0], y2: a[1] }); let b = a
    return drag(e, (dx, dy, ev) => { b = at(ev, p); if (ev.shiftKey) { if (Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1])) b[1] = a[1]; else b[0] = a[0] } n.setAttribute('x2', b[0]); n.setAttribute('y2', b[1]) }, moved => { n.remove(); if (moved) add({ type: 'Line', line: [a, b], arrow: tool === 'arrow', color: st.color, width: st.width, ...(tool === 'measure' ? { contents: units(Math.hypot(b[0] - a[0], b[1] - a[1])), caption: true, kind: 'Measure' } : {}) }) })
  }
  if (tool === 'erase') return
  // everything else is a box
  const n = preview(p, 'rect', { class: 'rubber' }); let r = null
  drag(e, (dx, dy, ev) => { const b = at(ev, p); r = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; for (const [k, v] of Object.entries({ x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1] })) n.setAttribute(k, v) }, guard(async moved => {
    n.remove(); if (moved && (r[2] - r[0] < 3 || r[3] - r[1] < 3)) return
    const def = (w, h) => moved ? r : [a[0], a[1], a[0] + w, a[1] + h]
    if (tool === 'square' || tool === 'circle') { if (moved) await add({ type: DRAW[tool], rect: r, color: st.color, width: st.width, fill: st.fill }) }
    else if (tool === 'free') { const v = await form({ title: 'Add text comment', fields: [{ key: 'text', label: 'Text', type: 'textarea' }], ok: 'Add' }); if (v?.text) await add({ type: 'FreeText', rect: def(Math.max(80, v.text.length * st.size * .55), st.size * 1.7), contents: v.text, size: st.size, color: st.color }) }
    else if (tool === 'redact') { if (moved) await change('markRedactions', [{ page: i, rect: r }]) }
    else if (tool === 'link') await linkOver(i, def(120, 20))
    else if (tool === 'crop') { if (moved) await hooks.crop(i, r) }
    else if (tool === 'image') { const d = S.toolData, w = Math.min(d.w, tab().info.sizes[i][0] * .5), rect = moved ? contain(r, d.w / d.h) : [a[0], a[1], a[0] + w, a[1] + w * d.h / d.w]; await change('addImage', i, rect, d.data); setTool('edit') }
    else if (tool.startsWith('field:')) { const type = tool.slice(6), small = type === 'checkbox' || type === 'radiobutton', v = await hooks.fieldForm(type); if (v) { await change('addField', i, { type, rect: def(small ? 14 : 160, small ? 14 : type === 'listbox' ? 60 : type === 'signature' ? 48 : 22), ...v }) } }
  }))
  void z
})
const contain = (r, k) => { const w = r[2] - r[0], h = r[3] - r[1]; return w / h > k ? [r[0], r[1], r[0] + h * k, r[3]] : [r[0], r[1], r[2], r[1] + w / k] }
const thin = pts => pts.filter((p, i) => !i || i === pts.length - 1 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.4)
export function pick(key, page) { const n = [...pageEl(page).querySelectorAll('.obj')].find(n => n.key === key); if (n) select(n.obj); else S.sel = { kind: 'annot', key, page, el: el('i'), data: {}, rect: [0, 0, 0, 0] } }

export const linkOver = guard(async (page, rect, old) => {
  const n = tab().info.count, v = await form({ title: old ? 'Edit link' : 'Add link', fields: [{ key: 'to', label: 'Link to', type: 'select', options: [['web', 'Web page or e-mail'], ['page', 'Page in this document']], value: old && !old.external ? 'page' : 'web' }, { key: 'uri', label: 'Address', value: old?.external ? old.uri : '', placeholder: 'https://', show: v => v.to === 'web' }, { key: 'page', label: `Page (1-${n})`, type: 'number', min: 1, max: n, value: (old?.page ?? 0) + 1, show: v => v.to === 'page' }], ok: old ? 'Save' : 'Add', check: v => { if (v.to === 'web' && !v.uri.trim()) throw new Error('Enter an address'); if (v.to === 'page' && !(v.page >= 1 && v.page <= n)) throw new Error('This page does not exist') } })
  if (!v) return; clearText(); const to = v.to === 'web' ? { uri: v.uri.trim() } : { page: v.page - 1 }
  old ? await change('updateLink', page, old.index, to) : await change('addLink', page, rect, to)
})

// ---------- typing on the page, in the page's own font ----------

export let editor = null
const loadedFonts = new Map() // `${tab id}/${pdf font}` -> css family name
async function cssFont(name) {
  const t = tab(), key = t.id + '/' + name
  if (!loadedFonts.has(key)) {
    const id = 'pdf-' + loadedFonts.size
    loadedFonts.set(key, id)
    try { const d = await call('webFont', name); if (d) { const f = new FontFace(id, d); await f.load(); document.fonts.add(f) } } catch { /* the browser refuses some old fonts: the installed or a similar one is shown while typing */ }
  }
  const plain = name.replace(/^[A-Z]{6}\+/, ''), fam = plain.replace(/[-,].*$/, '').replace(/(PS)?MT$/, ''), low = plain.toLowerCase()
  const generic = /courier|mono|consol|menlo/.test(low) ? 'monospace' : /times|serif|georgia|garamond|roman|palatino|cambria/.test(low) && !/sans/.test(low) ? 'serif' : 'Helvetica,Arial,sans-serif'
  return `"${loadedFonts.get(key)}","${plain}","${fam}","${fam.replace(/([a-z])([A-Z])/g, '$1 $2')}",${generic}`
}
async function dress(n, r) {
  n.run = r; const z = tab().zoom, base = /bold|black|heavy|demi/i.test(r.font), it = /italic|oblique/i.test(r.font)
  Object.assign(n.style, { fontFamily: await cssFont(r.font), fontSize: r.size * z + 'px', color: hex(r.color), fontWeight: (r.bold ?? base) && !(base && r.font.includes('+')) ? 'bold' : 'normal', fontStyle: (r.italic ?? it) && !(it && r.font.includes('+')) ? 'italic' : 'normal' })
  return n
}
const paper = (p, r) => { // colour just outside the text, so the editor blends in
  const c = p.querySelector('canvas'), z = c.width / tab().info.sizes[p.i][0], d = c.getContext('2d').getImageData(Math.max(0, Math.round((r[0] - 2) * z)), Math.max(0, Math.round((r[1] - 1) * z)), 1, 1).data
  return `rgb(${d[0]},${d[1]},${d[2]})`
}
async function openEditor(p, b, origin, dirAngle, isNew) {
  closeEditor(true); select(null)
  const z = tab().zoom, box = el('div', { cls: 'editor' + (b.lines === 1 ? ' nowrap' : ''), contenteditable: 'plaintext-only', spellcheck: 'false', role: 'textbox', 'aria-label': 'Edit text' })
  const spans = await Promise.all(b.runs.map(r => dress(el('span', {}, r.text), r)))
  box.append(...spans); p.append(box)
  Object.assign(box.style, { position: 'absolute', lineHeight: b.leading * z + 'px', letterSpacing: b.spacing * z + 'px', textAlign: b.align, background: p.querySelector('canvas') ? paper(p, b.bbox) : '#fff', transformOrigin: '0 0', transform: dirAngle ? `rotate(${dirAngle}rad)` : '' })
  if (b.lines > 1) box.style.width = b.width * z + 2 + 'px'
  else if (b.align !== 'left') box.style.minWidth = b.width * z + 'px'
  const probe = el('i', { style: { display: 'inline-block', width: 0, height: 0 } }); box.prepend(probe); const baseline = probe.offsetTop + probe.offsetHeight; probe.remove() // line the first baseline up with the page
  box.style.left = origin[0] * z + 'px'; box.style.top = origin[1] * z - baseline + 'px'; if (dirAngle) box.style.transformOrigin = `0 ${baseline}px`
  const ed = editor = { page: p.i, box, block: b, isNew, origin, move: [0, 0], start: serialize(box), text: b.text }
  const g1 = el('div', { cls: 'grip', html: icon('move'), title: 'Move', onpointerdown: e => { e.stopPropagation(); const m0 = ed.move; drag(e, (dx, dy) => { ed.move = [m0[0] + dx / z, m0[1] + dy / z]; put() }) } })
  const g2 = !dirAngle && el('div', { cls: 'grip w', title: 'Change width', onpointerdown: e => { e.stopPropagation(); const w0 = box.offsetWidth; drag(e, dx => { ed.width = Math.max(20, w0 + dx) / z; box.classList.remove('nowrap'); box.style.width = ed.width * z + 'px'; put() }) } })
  const put = () => { const x = (origin[0] + ed.move[0]) * z, y = (origin[1] + ed.move[1]) * z - baseline; box.style.left = x + 'px'; box.style.top = y + 'px'; Object.assign(g1.style, { position: 'absolute', left: x - 30 + 'px', top: y + 'px' }); if (g2) Object.assign(g2.style, { position: 'absolute', left: x + box.offsetWidth + 6 + 'px', top: y + 'px' }) }
  ed.parts = [g1, g2].filter(Boolean); p.append(...ed.parts); put(); new ResizeObserver(() => editor === ed && put()).observe(box)
  box.addEventListener('pointerdown', e => e.stopPropagation())
  box.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); getSelection().modify(e.shiftKey ? 'extend' : 'move', e.key === 'End' ? 'forward' : 'backward', 'lineboundary') } if (e.key === 'Escape') { e.preventDefault(); closeEditor() } if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closeEditor(true) } })
  box.focus(); const s = getSelection(); s.selectAllChildren(box); s.collapseToEnd(); hooks.selection()
  return ed
}
const editBlock = guard((p, b) => { const a = Math.atan2(b.dir[1], b.dir[0]); return openEditor(p, b, b.origin, Math.abs(a) > 0.002 ? a : 0) })
const newText = guard((p, a) => {
  const st = S.style, r = { text: '', font: st.font || 'Helvetica', size: st.size, color: unhex(st.textColor || '#000000'), bold: st.bold, italic: st.italic }
  return openEditor(p, { runs: [r], text: '', lines: 1, align: st.align || 'left', leading: st.size * 1.2, spacing: 0, width: 10, bbox: [a[0], a[1], a[0], a[1]] }, [a[0], a[1] + st.size * .3], 0, true)
})
function serialize(box) {
  const out = []; const add = (t, r) => { if (!t) return; const l = out.at(-1); if (l && l.src === r) l.text += t; else out.push({ ...r, text: t, src: r }) }
  const first = [...box.querySelectorAll('span')].find(s => s.run)?.run || editor?.block.runs[0]
  const walk = (n, r) => { for (const c of n.childNodes) { if (c.nodeType === 3) add(c.data.replace(/\u200b/g, ''), r); else if (c.nodeName === 'BR') { if (c !== box.lastChild) add('\n', r) } else { if (/DIV|P/.test(c.nodeName) && out.length) add('\n', r); walk(c, c.run || r) } } }
  walk(box, first)
  const last = out.at(-1); if (last && last.text.endsWith('\n')) last.text = last.text.slice(0, -1) // the browser keeps a trailing line feed
  return out.map(({ src, ...r }) => r).filter(r => r.text)
}
export function closeEditor(save) {
  const ed = editor; if (!ed) return; const runs = serialize(ed.box); editor = null
  const moved = ed.move[0] || ed.move[1], same = JSON.stringify(runs) === JSON.stringify(ed.start) && !moved && !ed.width && !ed.align
  const gone = () => { ed.box.remove(); ed.parts.forEach(x => x.remove()) }
  hooks.selection()
  if (!save || same || (ed.isNew && !runs.some(r => r.text.trim()))) return gone()
  ed.box.contentEditable = 'false'
  guard(async () => {
    try {
      const r = ed.isNew ? await change('addText', ed.page, { x: ed.origin[0] + ed.move[0], y: ed.origin[1] + ed.move[1] - Math.max(...runs.map(r => r.size)) * .93, width: ed.width, runs, align: ed.align || ed.block.align }) : await change('editText', ed.page, { index: ed.block.index, text: ed.text }, runs, { move: moved ? ed.move : undefined, width: ed.width, align: ed.align })
      if (r.missing.length) toast(`No installed font can draw: ${r.missing.join(' ')}`, { bad: true })
      else if (!ed.isNew && r.sources.includes('similar')) toast(`${runs[0].font.replace(/^[A-Z]{6}\+/, '')} is not complete in this file or installed here, so a similar font filled the gaps`)
    } finally { gone() }
  })()
}
// style: { font, size, color, bold, italic } applied to the selected characters, or everything when nothing is selected
export async function styleText(patch) {
  const ed = editor; if (!ed) return
  if (patch.align) { ed.align = patch.align; ed.box.style.textAlign = patch.align; if (ed.block.lines === 1 && !ed.width) { ed.width = ed.block.width; ed.box.classList.remove('nowrap'); ed.box.style.width = ed.width * tab().zoom + 2 + 'px' } hooks.selection(); return }
  const s = getSelection(), range = s.rangeCount && ed.box.contains(s.anchorNode) && !s.isCollapsed ? s.getRangeAt(0) : null
  if (!range) { for (const n of ed.box.querySelectorAll('span')) if (n.run) await dress(n, { ...n.run, ...patch }) }
  else {
    const home = (range.startContainer.nodeType === 3 ? range.startContainer.parentNode : range.startContainer), src = home.run || home.closest?.('span')?.run || ed.block.runs[0], f = range.extractContents()
    const parts = []; for (const c of [...f.childNodes]) { const t = c.textContent; if (t) parts.push(await dress(el('span', {}, t), { ...(c.run || src), ...patch })) }
    const host = home.closest?.('span')
    if (host && ed.box.contains(host)) { const tail = document.createRange(); tail.setStart(range.startContainer, range.startOffset); tail.setEndAfter(host.lastChild || host); const rest = tail.toString(); tail.deleteContents(); host.after(...parts, ...(rest ? [await dress(el('span', {}, rest), host.run)] : [])); if (!host.textContent) host.remove() } else range.insertNode(parts[0] || document.createTextNode(''))
    if (parts.length) { const r = document.createRange(); r.setStartBefore(parts[0]); r.setEndAfter(parts.at(-1)); s.removeAllRanges(); s.addRange(r) }
  }
  hooks.selection()
}
export function currentRun() { const ed = editor; if (!ed) return null; const s = getSelection(), n = s.anchorNode && ed.box.contains(s.anchorNode) ? (s.anchorNode.nodeType === 3 ? s.anchorNode.parentNode : s.anchorNode) : null; return n?.run || n?.closest?.('span')?.run || ed.box.querySelector('span')?.run || ed.block.runs[0] }
document.addEventListener('selectionchange', () => { if (editor && document.activeElement === editor.box) hooks.selection() })

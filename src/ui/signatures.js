// Saved signatures: create, list, edit, delete. Each one is stored as a PNG with a transparent background plus what is needed to edit it again.
import { S, el, btn, native, toast, guard, form, field, base } from './core.js'

const INK = [['#111111', 'Black'], ['#1b3f94', 'Blue'], ['#a3201b', 'Red']]
const HANDS = ['Snell Roundhand', 'Segoe Script', 'Bradley Hand', 'Brush Script MT', 'Ink Free', 'Savoye LET', 'Lucida Handwriting', 'cursive']
const probe = el('canvas').getContext('2d'), width = f => { probe.font = `60px ${f}`; return probe.measureText('Signature').width }
const installed = f => f === 'cursive' || width(`"${f}",monospace`) !== width('monospace')
let list = null
export const signatures = async () => list ||= await native('signatures')
const store = () => native('saveSignatures', list)
export const urlOf = s => 'data:image/png;base64,' + s.png
export const pngBytes = s => Uint8Array.from(atob(s.png), c => c.charCodeAt(0))

const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('This image cannot be read')); i.src = src })
export function trim(c) { // cut away empty borders
  const g = c.getContext('2d', { willReadFrequently: true }), { data, width: w, height: h } = g.getImageData(0, 0, c.width, c.height); let a = w, b = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 12) { a = Math.min(a, x); b = Math.min(b, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  if (x1 < 0) return null
  const m = 4, out = el('canvas', { width: x1 - a + 1 + 2 * m, height: y1 - b + 1 + 2 * m }); out.getContext('2d').drawImage(c, m - a, m - b); return out
}
// Make the paper transparent: opacity follows how far a pixel is from the local paper colour, so soft pen edges stay soft.
export function removeBackground(img, { strength = 50, color = '' }) {
  const k = Math.min(1, 1400 / Math.max(img.width, img.height)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k)), c = el('canvas', { width: w, height: h }), g = c.getContext('2d', { willReadFrequently: true })
  g.drawImage(img, 0, 0, w, h); const im = g.getImageData(0, 0, w, h), d = im.data, N = 24, cell = Math.max(8, Math.ceil(Math.max(w, h) / N)), cw = Math.ceil(w / cell), ch = Math.ceil(h / cell), bg = new Float32Array(cw * ch * 3)
  let clear = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 200) clear++
  const already = clear > d.length / 4 * .05
  if (!already) {
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) { // paper = bright end of each cell, which also follows shadows
      const px = []; for (let y = cy * cell; y < Math.min(h, (cy + 1) * cell); y += 2) for (let x = cx * cell; x < Math.min(w, (cx + 1) * cell); x += 2) { const o = (y * w + x) * 4; px.push([d[o] + d[o + 1] + d[o + 2], o]) }
      px.sort((a, b) => a[0] - b[0]); const o = px[Math.floor(px.length * .85)][1]; for (let j = 0; j < 3; j++) bg[(cy * cw + cx) * 3 + j] = d[o + j]
    }
    const lo = 12 + (strength / 100) * 70, hi = lo + 60, sample = (x, y, j) => { const fx = Math.max(0, Math.min(cw - 1, x / cell - .5)), fy = Math.max(0, Math.min(ch - 1, y / cell - .5)), x0 = fx | 0, y0 = fy | 0, x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(ch - 1, y0 + 1), a = fx - x0, b = fy - y0, v = (p, q) => bg[(q * cw + p) * 3 + j]; return (v(x0, y0) * (1 - a) + v(x1, y0) * a) * (1 - b) + (v(x0, y1) * (1 - a) + v(x1, y1) * a) * b }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4; let dist = 0; const p = [0, 0, 0]
      for (let j = 0; j < 3; j++) { p[j] = sample(x, y, j); dist = Math.max(dist, Math.abs(p[j] - d[o + j])) }
      const a = Math.max(0, Math.min(1, (dist - lo) / (hi - lo))); d[o + 3] = Math.round(a * 255)
      if (a > 0 && a < 1) for (let j = 0; j < 3; j++) d[o + j] = Math.max(0, Math.min(255, (d[o + j] - p[j] * (1 - a)) / a)) // take the paper back out of the edge pixels
    }
  }
  if (color) { const [r, gg, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)); for (let i = 0; i < d.length; i += 4) { d[i] = r; d[i + 1] = gg; d[i + 2] = b } }
  g.putImageData(im, 0, 0); return c
}

function drawStrokes(c, strokes, color, width, k = 1) {
  const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); g.strokeStyle = g.fillStyle = color; g.lineCap = g.lineJoin = 'round'
  for (const s of strokes) {
    if (s.length === 1) { g.beginPath(); g.arc(s[0][0] * k, s[0][1] * k, width * k * .6, 0, 7); g.fill(); continue }
    let w = width; for (let i = 1; i < s.length; i++) { // faster strokes get thinner, like a pen
      const a = s[i - 1], b = s[i], z = s[i - 2] || a; w += (Math.max(.45, 1.35 - Math.hypot(b[0] - a[0], b[1] - a[1]) / 26) * width - w) * .3
      g.lineWidth = w * k; g.beginPath(); g.moveTo((z[0] + a[0]) / 2 * k, (z[1] + a[1]) / 2 * k); g.quadraticCurveTo(a[0] * k, a[1] * k, (a[0] + b[0]) / 2 * k, (a[1] + b[1]) / 2 * k); g.stroke()
    }
  }
}

export async function editSignature(old) {
  const v = { name: old?.name || '', kind: old?.kind || 'draw', strokes: structuredClone(old?.strokes || []), text: old?.text || S.settings.author || '', font: old?.font || HANDS.find(installed), color: old?.color ?? '#111111', width: old?.width || 3, src: old?.src || null, strength: old?.strength ?? 40 }
  const host = el('div'), tabs = el('div', { cls: 'seg' }); let result = null, img = v.src && await load(v.src)
  const inks = extra => field({ key: 'color', label: 'Ink', type: 'select', options: [...(extra ? [['', 'As in the picture']] : []), ...INK] }, v, refresh)
  let live
  function refresh() { live?.() }
  function draw() {
    tabs.replaceChildren(...[['draw', 'Draw'], ['type', 'Type'], ['image', 'Picture']].map(([k, l]) => el('button', { type: 'button', 'aria-pressed': String(v.kind === k), onclick: () => { v.kind = k; if (k !== 'image' && !v.color) v.color = '#111111'; draw() } }, l)))
    if (v.kind === 'draw') {
      const c = el('canvas', { cls: 'pad', 'aria-label': 'Drawing area' }), size = () => { const r = c.getBoundingClientRect(), k = devicePixelRatio; c.width = r.width * k; c.height = r.height * k; live() }
      live = () => drawStrokes(c, v.strokes, v.color, v.width, devicePixelRatio)
      result = () => { if (!v.strokes.length) return null; const pts = v.strokes.flat(), o = el('canvas', { width: (Math.max(...pts.map(p => p[0])) + 20) * 3, height: (Math.max(...pts.map(p => p[1])) + 20) * 3 }); drawStrokes(o, v.strokes, v.color, v.width, 3); return trim(o) }
      c.addEventListener('pointerdown', e => { e.preventDefault(); c.setPointerCapture(e.pointerId); const s = [[e.offsetX, e.offsetY]]; v.strokes.push(s); live(); const m = ev => { for (const q of ev.getCoalescedEvents()) s.push([q.offsetX, q.offsetY]); live() }; c.addEventListener('pointermove', m); c.addEventListener('pointerup', () => c.removeEventListener('pointermove', m), { once: true }) })
      host.replaceChildren(c, el('div', { cls: 'btns' }, el('button', { type: 'button', cls: 'btn', onclick: () => { v.strokes.pop(); live() } }, 'Undo stroke'), el('button', { type: 'button', cls: 'btn', onclick: () => { v.strokes.length = 0; live() } }, 'Clear')), inks(), field({ key: 'width', label: 'Pen width', type: 'range', min: 1, max: 8, step: .5 }, v, refresh)); requestAnimationFrame(size)
    } else if (v.kind === 'type') {
      const box = el('div', { cls: 'checker' })
      const render = () => { const c = el('canvas', { width: 2200, height: 520 }), g = c.getContext('2d'), face = v.font === 'cursive' ? 'cursive' : `"${v.font}"`; g.font = `200px ${face}`; const w = g.measureText(v.text).width; g.font = `${Math.min(200, 200 * 2000 / (w || 1))}px ${face}`; g.fillStyle = v.color; g.textBaseline = 'middle'; g.fillText(v.text, 90, 260); return v.text.trim() ? trim(c) : null }
      live = () => { box.replaceChildren(render() || '') }; result = render
      host.replaceChildren(box, el('div', { style: { height: '10px' } }), field({ key: 'text', label: 'Name or initials' }, v, refresh), field({ key: 'font', label: 'Handwriting', type: 'select', options: HANDS.filter(installed).map(f => [f, f === 'cursive' ? 'System script' : f]) }, v, refresh), inks()); live()
    } else {
      const box = el('div', { cls: 'checker' }), render = () => img && trim(removeBackground(img, v))
      live = () => box.replaceChildren(render() || el('span', { style: { color: '#555' } }, 'Choose a photo or scan of your signature')); result = render
      host.replaceChildren(box, el('div', { cls: 'btns' }, el('button', { type: 'button', cls: 'btn', onclick: guard(async () => { const p = await native('pick', { types: ['image'] }); if (!p) return; const d = await native('readFile', p), i = await load(URL.createObjectURL(new Blob([d]))), k = Math.min(1, 1400 / Math.max(i.width, i.height)), c = el('canvas', { width: i.width * k, height: i.height * k }); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); v.src = c.toDataURL('image/png'); img = await load(v.src); if (!v.name) v.name = base(p).replace(/\.\w+$/, ''); live() }) }, img ? 'Change picture…' : 'Choose picture…')), field({ key: 'strength', label: 'Background removal', type: 'range', min: 0, max: 100 }, v, refresh), inks(true)); live()
    }
  }
  draw()
  let made
  const r = await form({ title: old ? 'Edit signature' : 'New signature', wide: true, ok: 'Save', body: el('div', {}, tabs, host), fields: [{ key: 'name', label: 'Label', value: v.name, placeholder: 'Full signature, initials…' }], check: () => { made = result(); if (!made) throw new Error({ draw: 'Draw your signature first', type: 'Type a name first', image: 'Choose a picture first' }[v.kind]) } })
  if (!r) return null
  const rec = { id: old?.id || crypto.randomUUID(), created: old?.created || Date.now(), ...v, name: r.name.trim() || { draw: 'Drawn signature', type: v.text, image: 'Signature' }[v.kind], png: made.toDataURL('image/png').split(',')[1], w: made.width, h: made.height }
  if (rec.kind !== 'draw') delete rec.strokes; if (rec.kind !== 'image') delete rec.src
  const l = await signatures(), i = l.findIndex(s => s.id === rec.id); i < 0 ? l.push(rec) : l[i] = rec
  await store(); return rec
}
export async function signaturePanel(place, redraw) {
  const l = await signatures()
  return el('div', {}, el('h2', {}, 'Signatures'), el('button', { cls: 'btn go', onclick: guard(async () => { const s = await editSignature(); if (s) { redraw(); place(s) } }) }, 'New signature'), el('div', { style: { height: '12px' } }),
    l.length ? l.map(s => el('div', { cls: 'sig' }, el('button', { cls: 'p', title: 'Click, then click on the page', onclick: () => place(s) }, el('img', { src: urlOf(s), alt: s.name })), el('div', { cls: 'm' }, el('span', { title: s.name }, s.name), btn('pencil', 'Edit', guard(async () => { if (await editSignature(s)) redraw() })), btn('trash-2', 'Delete', guard(async () => { if (await native('ask', { message: `Delete "${s.name}"?`, detail: 'Documents you already signed keep it.', buttons: ['Cancel', 'Delete'] }) !== 1) return; list.splice(list.indexOf(s), 1); await store(); redraw(); toast('Signature deleted') })))))
      : el('p', { cls: 'none' }, 'Draw, type or photograph your signature once, then place it on any page. The paper behind it becomes transparent.'))
}

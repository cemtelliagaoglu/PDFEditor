import { $, S, tab, call, rpc, native, el, btn, icon, toast, guard, busy, form, hex, unhex, drawStatus, getProgress, onEvent, failAll, stem, base } from './core.js'
import * as V from './view.js'
import { cmds, save } from './tools.js'
import { signaturePanel, pngBytes, urlOf } from './signatures.js'

const command = guard(async (id, ...a) => {
  if (needsDoc(id) && !tab()) return
  if (id === 'undo' || id === 'redo') return undo(id)
  if (id in ui) return ui[id](...a)
  if (V.editor) V.closeEditor(true)
  return cmds[id](...a)
})
const FREE = ['open', 'new', 'merge', 'web', 'fromImages', 'batch', 'settings', 'certificate'], needsDoc = id => !FREE.includes(id)

async function undo(id) {
  const a = document.activeElement; if (V.editor || (a && /INPUT|TEXTAREA/.test(a.tagName))) return document.execCommand(id)
  const t = tab(); if (!t || !t.info[id === 'undo' ? 'canUndo' : 'canRedo']) return
  V.select(null); await V.change(id); if (S.mode === 'pages') organise()
}
const ui = {
  zoomIn: () => V.setZoom(tab().zoom * 1.2), zoomOut: () => V.setZoom(tab().zoom / 1.2), zoom100: () => V.setZoom(4 / 3), fitWidth: () => V.fit(), fitPage: () => V.fit(true),
  twoUp() { const t = tab(), c = V.current(); t.two = !t.two; V.showDoc(); V.goto(c); ribbon() },
  theme() { const t = tab(); t.theme = { '': 'sepia', sepia: 'night', night: '' }[t.theme || '']; $('#view').className = t.theme; toast({ '': 'Day', sepia: 'Sepia', night: 'Night' }[t.theme]) },
  find: () => find(false), replace: () => find(true), closeTab: () => closeTab(tab()),
  present, speak() { const s = speechSynthesis; if (s.speaking) return s.cancel(); guard(async () => { const x = await call('text', V.current()); if (!x.trim()) return toast('No text on this page'); s.speak(new SpeechSynthesisUtterance(x)); toast('Reading this page', { action: 'Stop', run: () => s.cancel() }) })() },
  compare: () => compare(), side() { $('#side').classList.toggle('off') }
}

// ---------- tabs ----------

export function openTab({ id, info }) { const t = { id, info, zoom: 1, ver: 0, picked: new Set(), theme: '' }; S.tabs.push(t); activate(t); requestAnimationFrame(() => { if (tab() === t) V.fit() }); return t }
export const openPath = guard(async path => {
  const old = S.tabs.find(t => t.info.path === path); if (old) return activate(old)
  if (/\.html?$/i.test(path)) return openTab(await rpc('openBytes', { data: await busy('Converting…', native('webToPdf', { file: path })), name: stem(base(path)) + '.pdf' }))
  let password
  for (;;) try { const r = await busy('Opening…', rpc('open', { path, password })); openTab(r); S.recents = await native('recent', path); if (r.info.repaired) toast('This file was damaged. It has been repaired; save it to keep the repair.'); return } catch (e) {
    if (e.code !== 'PASSWORD') throw e
    const v = await form({ title: 'Password needed', text: password === undefined ? base(path) : 'That password did not work. Try again.', ok: 'Open', fields: [{ key: 'pw', label: 'Password', type: 'password' }] }); if (!v) return; password = v.pw
  }
})
function activate(t) {
  if (V.editor) V.closeEditor(true)
  if (S.active) S.active.scroll = [$('#view').scrollLeft, $('#view').scrollTop]
  S.active = t; S.sel = null; $('#find').hidden = true; altOff(); if (S.mode === 'pages' && !t) S.mode = 'view'
  $('#home').hidden = !!t; $('#view').hidden = !t; V.showDoc(); drawTabs(); modes(); side(); if (t && S.mode === 'pages') organise(); if (!t) home()
}
async function closeTab(t) {
  if (!t) return true; if (V.editor) V.closeEditor(true)
  if (t.info.dirty && (t.info.canUndo || t.info.path)) {
    activate(t); const r = await native('ask', { message: `Save changes to "${t.info.name}"?`, detail: 'Your changes will be lost if you do not save them.', buttons: ['Cancel', 'Don’t Save', 'Save'] })
    if (r === 0 || (r === 2 && !await save())) return false
  }
  rpc('close', { id: t.id }); const i = S.tabs.indexOf(t); S.tabs.splice(i, 1); if (S.active === t) { S.active = null; activate(S.tabs[Math.min(i, S.tabs.length - 1)] || null) } else drawTabs(); return true
}
function drawTabs() {
  $('#tabs').replaceChildren(...S.tabs.map(t => el('div', { cls: 'tab' + (t.info.dirty ? ' dirty' : ''), role: 'tab', tabindex: '0', 'aria-selected': String(t === tab()), title: t.info.path || t.info.name, onclick: () => t !== tab() && activate(t), onkeydown: e => { if (e.key === 'Enter') activate(t) }, onauxclick: e => e.button === 1 && closeTab(t) }, el('span', {}, t.info.name), btn('x', 'Close', e => { e.stopPropagation(); guard(closeTab)(t) }, { cls: 'x' }))), btn('plus', 'Open a file', () => command('open'), { cls: 'add' }))
  native('title', tab() ? (tab().info.dirty ? '• ' : '') + tab().info.name : 'PDFEditor')
}

// ---------- sections and their tools ----------

const T = (icon, label, id, o) => ({ icon, label, run: () => command(id), ...o }), tool = (icon, label, name, o) => ({ icon, label, tool: name, run: () => V.setTool(S.tool === name && name !== 'select' ? 'select' : name), ...o }), _ = null
const SEL = tool('mouse-pointer-2', 'Select', 'select'), COLOR = { opt: 'color' }, WIDTH = { opt: 'width' }, OPAC = { opt: 'opacity' }
const MODES = {
  view: ['View', [SEL, tool('hand', 'Hand', 'hand'), _, T('search', 'Find', 'find'), T('zoom-out', 'Zoom out', 'zoomOut'), T('zoom-in', 'Zoom in', 'zoomIn'), T('move', 'Fit width', 'fitWidth'), T('file-text', 'Fit page', 'fitPage'), T('book-open', 'Two pages', 'twoUp', { on: () => tab()?.two }), T('sun', 'Day / night', 'theme'), _, T('presentation', 'Present', 'present'), T('volume-2', 'Read aloud', 'speak'), T('file-diff', 'Compare', 'compare'), T('info', 'Properties', 'properties'), T('printer', 'Print', 'print')]],
  edit: ['Edit', [tool('text-cursor-input', 'Edit text', 'edit'), tool('type', 'Add text', 'addtext'), T('image-plus', 'Add picture', 'addImage'), tool('link', 'Link', 'link'), T('replace', 'Replace', 'replace'), _, T('droplet', 'Watermark', 'watermark'), T('file-text', 'Header, footer', 'header'), T('hash', 'Page numbers', 'numbers'), T('list', 'Bates', 'bates'), T('paintbrush', 'Background', 'background'), T('layers', 'Overlay', 'overlay')]],
  annotate: ['Comment', [SEL, tool('highlighter', 'Highlight', 'highlight'), tool('underline', 'Underline', 'underline'), tool('strikethrough', 'Strike', 'strike'), tool('waves', 'Squiggly', 'squiggly'), _, tool('message-square', 'Note', 'note'), tool('type-outline', 'Text', 'free'), tool('pen-line', 'Draw', 'ink'), tool('eraser', 'Eraser', 'erase'), tool('square', 'Box', 'square'), tool('circle', 'Ellipse', 'circle'), tool('minus', 'Line', 'line'), tool('arrow-up-right', 'Arrow', 'arrow'), tool('pentagon', 'Polygon', 'polygon'), tool('ruler', 'Measure', 'measure'), T('stamp', 'Stamp', 'stamp'), tool('paperclip', 'Attach file', 'attach'), _, COLOR, WIDTH, OPAC, _, T('trash-2', 'Remove all', 'clearAnnots'), T('layers', 'Flatten', 'flatten')]],
  sign: ['Sign', [SEL, T('signature', 'New signature', 'newSignature'), T('calendar', 'Date', 'signDate'), T('check', 'Check mark', 'signCheck'), _, T('badge-check', 'Certificate', 'signDigital'), T('plus', 'Create digital ID', 'certificate'), T('shield-check', 'Check signatures', 'verify'), _, T('layers', 'Flatten', 'flatten')]],
  forms: ['Forms', [SEL, _, tool('text-cursor-input', 'Text field', 'field:text'), tool('square-check', 'Checkbox', 'field:checkbox'), tool('circle-dot', 'Radio', 'field:radiobutton'), tool('chevron-down', 'Dropdown', 'field:combobox'), tool('list', 'List', 'field:listbox'), tool('signature', 'Signature', 'field:signature'), _, T('download', 'Import data', 'formImport'), T('upload', 'Export data', 'formExport'), T('undo-2', 'Clear', 'formReset'), T('layers', 'Flatten', 'flatten')]],
  pages: ['Pages', [T('file-plus', 'Blank page', 'insertBlank'), T('file-input', 'Insert file', 'insertFile'), T('copy', 'Duplicate', 'duplicate'), T('rotate-ccw', 'Rotate left', 'rotateL'), T('rotate-cw', 'Rotate right', 'rotateR'), T('trash-2', 'Delete', 'deletePages'), _, T('file-output', 'Extract', 'extract'), T('split', 'Split', 'split'), T('combine', 'Combine', 'merge'), T('files', 'Mix two files', 'mix'), _, T('crop', 'Crop', 'crop'), T('minimize-2', 'Resize', 'resize'), T('grid-2x2', 'Per sheet', 'nup'), T('scissors', 'Halve', 'halves'), T('flip-horizontal-2', 'Flip', 'flip'), T('align-horizontal-distribute-center', 'Straighten', 'deskew')]],
  convert: ['Convert', [T('scan-text', 'OCR', 'ocr'), _, T('file-text', 'Word', 'export:docx'), T('table', 'Excel', 'export:xlsx'), T('presentation', 'PowerPoint', 'export:pptx'), T('image', 'Images', 'export:png'), T('globe', 'HTML', 'export:html'), T('type', 'Text', 'export:txt'), T('hash', 'Markdown', 'export:md'), T('list', 'CSV', 'export:csv'), T('image', 'Get pictures', 'extractImages'), _, T('folder-open', 'From file', 'open'), T('image-plus', 'From images', 'fromImages'), T('globe', 'From web', 'web')]],
  protect: ['Protect', [SEL, T('lock', 'Password', 'protect'), T('lock-open', 'Remove password', 'unprotect', { off: () => !tab()?.info.encrypted }), _, tool('eye-off', 'Mark area', 'redact'), T('search', 'Mark text', 'redactText'), T('check', 'Apply redactions', 'redactApply'), _, T('eraser', 'Remove hidden info', 'sanitize'), T('shield-check', 'Check signatures', 'verify')]],
  tools: ['Tools', [T('workflow', 'Batch', 'batch'), T('minimize-2', 'Compress', 'compress'), T('contrast', 'Grayscale', 'grayscale'), T('wrench', 'Repair', 'repair'), T('file-diff', 'Compare', 'compare'), T('bookmark-plus', 'Auto bookmarks', 'autoOutline'), T('crop', 'Crop', 'crop'), tool('crop', 'Crop by hand', 'crop'), T('info', 'Properties', 'properties'), T('settings', 'Settings', 'settings')]],
  ai: ['AI', [T('settings', 'Settings', 'settings')]]
}
ui.newSignature = async () => { const { editSignature } = await import('./signatures.js'); const s = await editSignature(); if (s) { await inspector(); placeSignature(s) } }
ui.signDate = () => V.setTool('stamp', textImage(new Date().toLocaleDateString(), 14)); ui.signCheck = () => V.setTool('stamp', textImage('✓', 18))
function textImage(text, size) { const c = el('canvas'), g = c.getContext('2d'), k = 6, f = `${size * k}px Helvetica,Arial,sans-serif`; g.font = f; c.width = g.measureText(text).width + 4 * k; c.height = size * 1.3 * k; g.font = f; g.textBaseline = 'middle'; g.fillText(text, 2 * k, c.height / 2); const url = c.toDataURL(); return { url, data: Uint8Array.from(atob(url.split(',')[1]), x => x.charCodeAt(0)), w: c.width / k, h: c.height / k } }
const placeSignature = s => { const w = Math.min(170, s.w / 3); V.setTool('signature', { url: urlOf(s), data: pngBytes(s), w, h: w * s.h / s.w }) }

function setMode(m) {
  if (V.editor) V.closeEditor(true); const was = S.mode; S.mode = m
  if (was === 'pages' || S.alt) altOff()
  S.tool = ''; V.setTool(m === 'edit' ? 'edit' : 'select'); if (m === 'pages') organise(); modes(); if (tab() && m !== 'pages') V.relayer()
}
function modes() { $('#modes').replaceChildren(...Object.entries(MODES).map(([k, [l]]) => el('button', { 'data-mode': k, 'aria-pressed': String(k === S.mode), onclick: () => setMode(k) }, l))); ribbon(); inspector() }
function ribbon() {
  const has = !!tab(), st = S.style
  $('#ribbon').replaceChildren(btn('panel-left', 'Show or hide the sidebar', () => command('side'), { cls: 't', disabled: !has }), btn('save', 'Save', () => command('save'), { cls: 't', disabled: !has }), btn('undo-2', 'Undo', () => command('undo'), { cls: 't', disabled: !tab()?.info.canUndo }), btn('redo-2', 'Redo', () => command('redo'), { cls: 't', disabled: !tab()?.info.canRedo }), el('i', { cls: 'sep' }),
    ...MODES[S.mode][1].map(d => {
      if (!d) return el('i', { cls: 'sep' })
      if (d.opt === 'color') { const k = 'c:' + S.tool, mark = ['highlight', 'underline', 'strike', 'squiggly'].includes(S.tool); return el('label', { cls: 'opt', title: 'Colour' }, el('input', { type: 'color', value: mark ? V.markColor(S.tool) : st.color, onchange: e => { mark ? st[k] = e.target.value : st.color = e.target.value } })) }
      if (d.opt === 'width') return el('label', { cls: 'opt' }, 'Width', el('input', { type: 'range', min: '0.5', max: '16', step: '0.5', value: String(st.width), oninput: e => st.width = +e.target.value }))
      if (d.opt === 'opacity') return el('label', { cls: 'opt' }, 'Opacity', el('input', { type: 'range', min: '0.1', max: '1', step: '0.05', value: String(st.opacity), oninput: e => st.opacity = +e.target.value }))
      const free = ['open', 'fromImages', 'web', 'merge', 'batch', 'settings', 'certificate'].some(id => MODES[S.mode][1].includes(d) && d.id === id)
      return el('button', { cls: 't', type: 'button', title: d.label, 'aria-pressed': d.tool ? String(S.tool === d.tool) : d.on ? String(!!d.on()) : undefined, disabled: (!has && !free && !/^(From|Combine|Batch|Settings|Create digital)/.test(d.label)) || d.off?.(), html: icon(d.icon), onclick: d.run })
    }))
  $('#ribbon').querySelectorAll('.t').forEach(b => { if (b.title && !['Show or hide the sidebar', 'Save', 'Undo', 'Redo'].includes(b.title)) b.append(b.title) })
}

// ---------- left side ----------

let sideTab = 'thumbs'
const SIDES = { thumbs: ['files', 'Pages'], marks: ['bookmark', 'Bookmarks'], notes: ['message-square', 'Comments'], files: ['paperclip', 'Attachments'], layers: ['layers', 'Layers'] }
let sideRun = 0
async function side() {
  const run = ++sideRun, b = $('#sideBody'); $('#side').hidden = !tab() || S.mode === 'pages'; if ($('#side').hidden) return
  $('#sideTabs').replaceChildren(...Object.entries(SIDES).map(([k, [i, l]]) => btn(i, l, () => { sideTab = k; side() }, { role: 'tab', 'aria-selected': String(k === sideTab) })))
  const put = (...n) => { if (run === sideRun) b.replaceChildren(...n.flat()) }, t = tab()
  if (sideTab === 'thumbs') { const s = b.scrollTop; put(t.info.sizes.map((_, i) => thumb(i, 150, () => V.goto(i)))); b.scrollTop = s; markCurrent() }
  else if (sideTab === 'marks') put(el('div', { cls: 'btns', style: { marginTop: 0 } }, el('button', { cls: 'btn', onclick: guard(async () => { const v = await form({ title: 'Add bookmark', ok: 'Add', fields: [{ key: 'title', label: 'Title for page ' + (V.current() + 1) }] }); if (v?.title) await V.change('setOutline', [...t.info.outline, { title: v.title, page: V.current(), down: [] }]) }) }, 'Add'), el('button', { cls: 'btn', onclick: () => command('autoOutline') }, 'From headings')), outline(t.info.outline, 0), !t.info.outline.length ? el('p', { cls: 'none' }, 'No bookmarks yet.') : '')
  else if (sideTab === 'notes') { const all = []; for (let i = 0; i < t.info.count; i++) for (const a of await call('annots', i)) all.push(a); put(all.length ? all.map(a => el('button', { cls: 'row', onclick: async () => { V.goto(a.page, Math.max(0, (a.quads ? V.bound(a.quads) : a.rect)[1] - 80)); setTimeout(() => V.pick('annot:' + a.id, a.page), 250) } }, el('span', {}, a.contents || a.file || a.name || a.type), el('small', {}, `p. ${a.page + 1}`))) : el('p', { cls: 'none' }, 'No comments, stamps or signatures.')) }
  else if (sideTab === 'files') { const l = await call('attachments'); put(el('div', { cls: 'btns', style: { marginTop: 0 } }, el('button', { cls: 'btn', onclick: guard(async () => { const p = await native('pick', {}); if (p) { await rpc('attachPath', { id: t.id, path: p }); await V.changed() } }) }, 'Attach file…')), l.map(f => el('div', { cls: 'row' }, el('span', {}, f.name), btn('download', 'Save', guard(async () => { const p = await native('saveTo', { name: f.name, type: f.name.split('.').pop() }); if (p) { await rpc('saveAttachment', { id: t.id, key: f.key, path: p }); toast('Saved') } })), btn('trash-2', 'Remove', guard(() => V.change('detach', f.key))))), !l.length ? el('p', { cls: 'none' }, 'No attachments.') : '') }
  else put(t.info.layers.length ? t.info.layers.map((l, i) => el('label', { cls: 'c row' }, el('input', { type: 'checkbox', checked: l.visible, onchange: guard(async e => { await call('setLayer', i, e.target.checked); await V.changed() }) }), l.name)) : el('p', { cls: 'none' }, 'This document has no layers.'))
}
function outline(items, depth, path = []) {
  const t = tab(), edit = fn => guard(async () => { const o = structuredClone(t.info.outline); let l = o; path.forEach(i => l = l[i].down); if (await fn(l) !== false) await V.change('setOutline', o) })
  return items.flatMap((o, i) => [el('div', { cls: 'row', style: { paddingLeft: 8 + depth * 14 + 'px' }, tabindex: '0', onclick: () => V.goto(o.page), ondblclick: edit(async l => { const v = await form({ title: 'Rename bookmark', ok: 'Save', fields: [{ key: 'title', label: 'Title', value: o.title }] }); if (!v?.title) return false; l[i].title = v.title }) }, el('span', { title: o.title }, o.title), el('small', {}, String(o.page + 1)), btn('trash-2', 'Delete bookmark', e => { e.stopPropagation(); edit(l => { l.splice(i, 1) })() })), ...outline(o.down, depth + 1, [...path, i])])
}
const thumbIO = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting && e.target.draw) { const d = e.target.draw; e.target.draw = null; guard(d)() } }), { rootMargin: '300px' })
function thumb(i, width, onclick) {
  const t = tab(), s = t.info.sizes[i], k = Math.min(width / s[0], width * 1.4 / s[1]), c = el('canvas', { width: 1, height: 1, style: { width: s[0] * k + 'px', height: s[1] * k + 'px' } }), n = el('button', { cls: 'thumb', 'data-page': String(i), onclick }, c, el('small', {}, t.info.labels?.[i] && t.info.labels[i] !== String(i + 1) ? `${i + 1} (${t.info.labels[i]})` : String(i + 1)))
  n.draw = async () => { if (tab() !== t) return; const r = await call('render', i, k * devicePixelRatio); c.width = r.w; c.height = r.h; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), r.w, r.h), 0, 0) }
  thumbIO.observe(n); return n
}
function markCurrent() { if (sideTab !== 'thumbs' || !tab()) return; const c = V.current(); $('#sideBody').querySelectorAll('.thumb').forEach((n, i) => { const on = i === c; if (on && !n.classList.contains('on')) n.scrollIntoView({ block: 'nearest' }); n.classList.toggle('on', on) }) }

// ---------- page organiser ----------

export const selectedPages = () => S.mode === 'pages' ? [...tab().picked].filter(i => i < tab().info.count).sort((a, b) => a - b) : []
export function organise() {
  if (S.mode !== 'pages' || !tab()) return; const t = tab(), a = $('#alt'), sc = a.scrollTop; S.alt = 'pages'; a.hidden = false; $('#side').hidden = true
  const g = el('div', { cls: 'grid' }); let anchor = null
  const clear = () => g.querySelectorAll('.before,.after').forEach(n => n.classList.remove('before', 'after')), show = () => { [...g.children].forEach((n, i) => n.classList.toggle('on', t.picked.has(i))); status() }
  t.info.sizes.forEach((_, i) => {
    const n = thumb(i, 150, e => { if (e.shiftKey && anchor !== null) for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) t.picked.add(k); else if (e.metaKey || e.ctrlKey) t.picked.has(i) ? t.picked.delete(i) : t.picked.add(i); else { const only = t.picked.size === 1 && t.picked.has(i); t.picked.clear(); if (!only) t.picked.add(i) } anchor = i; show() })
    n.draggable = true; n.addEventListener('dblclick', () => { setMode('view'); V.goto(i) })
    n.addEventListener('dragstart', e => { if (!t.picked.has(i)) { t.picked.clear(); t.picked.add(i); show() } e.dataTransfer.setData('text/x-pages', '1'); e.dataTransfer.effectAllowed = 'move' })
    const side = e => { const r = n.getBoundingClientRect(); return e.clientX > r.left + r.width / 2 }
    n.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); clear(); n.classList.add(side(e) ? 'after' : 'before') }); n.addEventListener('dragleave', clear)
    n.addEventListener('drop', guard(async e => {
      e.preventDefault(); e.stopPropagation(); clear(); document.body.classList.remove('over'); const at = i + (side(e) ? 1 : 0)
      if (e.dataTransfer.files.length) { let k = at; for (const f of e.dataTransfer.files) k += await busy('Inserting…', rpc('insert', { id: t.id, at: k, path: window.native.pathOf(f) })); return V.changed() }
      const mv = [...t.picked].sort((a, b) => a - b), all = t.info.sizes.map((_, k) => k), order = [...all.slice(0, at).filter(k => !t.picked.has(k)), ...mv, ...all.slice(at).filter(k => !t.picked.has(k))]
      if (order.every((v, k) => v === k)) return; const first = order.indexOf(mv[0]); t.picked = new Set(mv.map((_, k) => first + k)); await V.change('arrange', order)
    })); g.append(n)
  })
  a.replaceChildren(g); show(); a.scrollTop = sc
}
function altOff() { S.alt = null; $('#alt').hidden = true; $('#alt').replaceChildren(); side() }

// ---------- right side ----------

let fontsCache, insRun = 0
async function inspector() {
  const box = $('#inspector'), run = ++insRun, o = S.sel, put = (...n) => { if (run !== insRun) return; box.replaceChildren(...n.flat().filter(Boolean)); box.hidden = false }
  if (!tab() && S.mode !== 'sign') { box.hidden = true; return }
  if (V.editor || S.tool === 'addtext') return put(await textPanel())
  const sign = S.mode === 'sign' && await signaturePanel(s => { if (tab()) placeSignature(s); else toast('Open a document first') }, inspector)
  if (o || sign) return put(o ? objectPanel(o) : '', sign)
  if (S.mode === 'ai') return put(aiPanel())
  if (S.mode === 'edit') return put(el('h2', {}, 'Edit'), el('p', { cls: 'none', style: { padding: 0 } }, 'Click any text to change it, or a picture to move, resize or replace it.'))
  box.hidden = true
}
const labels = f => f.replace(/^[A-Z]{6}\+/, '')
async function textPanel() {
  const r = V.currentRun() || { font: S.style.font || 'Helvetica', size: S.style.size, color: unhex(S.style.textColor || '#000000'), bold: S.style.bold, italic: S.style.italic }
  fontsCache ||= rpc('systemFonts'); const [sys, own] = await Promise.all([fontsCache, call('fonts')])
  const set = guard(async p => { if (V.editor) await V.styleText(p); else { Object.assign(S.style, p.color ? { textColor: hex(p.color) } : p); inspector() } }), v = { size: Math.round(r.size * 10) / 10 }
  const cur = r.font, bold = r.bold ?? /bold|black/i.test(cur), it = r.italic ?? /italic|oblique/i.test(cur), align = V.editor ? V.editor.align || V.editor.block.align : S.style.align || 'left'
  const opt = (name, l) => el('option', { value: name, selected: name === cur }, l), hold = e => e.preventDefault() // keep the text selection while clicking buttons
  return [el('h2', {}, 'Text'), el('label', { cls: 'f' }, 'Font', el('select', { 'aria-label': 'Font', onchange: e => set({ font: e.target.value, bold: undefined, italic: undefined }) }, opt(cur, labels(cur)), el('optgroup', { label: 'In this document' }, own.filter(f => f.name !== labels(cur)).map(f => opt(f.name, f.name))), el('optgroup', { label: 'Installed' }, sys.map(f => el('option', { value: f.name }, f.family))))),
    el('label', { cls: 'f' }, 'Size', el('input', { type: 'number', min: '1', max: '400', step: '0.5', value: String(v.size), onchange: e => e.target.value > 0 && set({ size: +e.target.value }) })),
    el('div', { cls: 'btns' }, el('div', { cls: 'seg', style: { margin: 0 } }, btn('bold', 'Bold', () => set({ bold: !bold }), { 'aria-pressed': String(!!bold), onpointerdown: hold }), btn('italic', 'Italic', () => set({ italic: !it }), { 'aria-pressed': String(!!it), onpointerdown: hold })), el('div', { cls: 'seg', style: { margin: 0 } }, ['left', 'center', 'right', 'justify'].map(a => btn('align-' + a, `Align ${a}`, () => V.editor ? set({ align: a }) : (S.style.align = a, inspector()), { 'aria-pressed': String(align === a), onpointerdown: hold })))),
    el('label', { cls: 'f' }, 'Colour', el('input', { type: 'color', value: hex(r.color), onchange: e => set({ color: unhex(e.target.value) }) })),
    V.editor && el('div', { cls: 'btns' }, el('button', { cls: 'btn go', onclick: () => V.closeEditor(true) }, 'Done'), el('button', { cls: 'btn', onclick: () => V.closeEditor() }, 'Cancel'), !V.editor.isNew && el('button', { cls: 'btn', onclick: () => { V.editor.box.textContent = ''; V.closeEditor(true) } }, 'Delete')),
    el('p', { cls: 'none', style: { padding: 0 } }, V.editor ? 'New text uses the document’s own font. Esc cancels, clicking outside keeps the change.' : 'Click where the text should start.')]
}
function objectPanel(o) {
  const d = o.data, upd = guard(p => V.change('updateAnnot', o.page, d.id, p)), del = el('button', { cls: 'btn', onclick: () => V.remove(o) }, 'Delete')
  if (o.kind === 'image') return [el('h2', {}, 'Picture'), el('p', { cls: 'none', style: { padding: 0 } }, `${d.w} × ${d.h} pixels`), el('div', { cls: 'btns' }, el('button', { cls: 'btn', onclick: guard(async () => { const p = await native('pick', { types: ['image'] }); if (p) await V.change('editImage', o.page, d.index, { data: await native('readFile', p) }) }) }, 'Replace…'), del)]
  if (o.kind === 'link') return [el('h2', {}, 'Link'), el('p', { cls: 'none', style: { padding: 0, overflowWrap: 'anywhere' } }, d.external ? d.uri : `Page ${d.page + 1}`), el('div', { cls: 'btns' }, el('button', { cls: 'btn', onclick: () => V.linkOver(o.page, null, d) }, 'Edit…'), del)]
  if (o.kind === 'widget') return [el('h2', {}, 'Form field'), el('p', { cls: 'none', style: { padding: 0 } }, `${d.name} (${d.type})`), el('div', { cls: 'btns' }, del)]
  if (!d.type) return []
  const names = { StrikeOut: 'Strike through', Square: 'Box', Circle: 'Ellipse', Ink: 'Drawing', FreeText: 'Text', Text: 'Note', Stamp: d.name || 'Stamp', FileAttachment: 'Attached file', Redact: 'Marked for redaction' }, markup = !['Stamp', 'Redact', 'FileAttachment'].includes(d.type)
  return [el('h2', {}, names[d.type] || d.type), d.author && el('p', { cls: 'none', style: { padding: 0 } }, d.author),
    markup && el('label', { cls: 'f' }, 'Colour', el('input', { type: 'color', value: hex(d.color), onchange: e => upd({ color: e.target.value }) })),
    ['Square', 'Circle', 'Polygon'].includes(d.type) && el('label', { cls: 'c' }, el('input', { type: 'checkbox', checked: !!d.fill?.length, onchange: e => upd({ fill: e.target.checked ? '#fff2b3' : null }) }), 'Fill', d.fill?.length ? el('input', { type: 'color', value: hex(d.fill), onchange: e => upd({ fill: e.target.value }) }) : ''),
    ['Square', 'Circle', 'Polygon', 'Line', 'Ink'].includes(d.type) && el('label', { cls: 'f' }, 'Line width', el('input', { type: 'range', min: '0.5', max: '16', step: '0.5', value: String(d.width || 1), onchange: e => upd({ width: +e.target.value }) })),
    markup && el('label', { cls: 'f' }, 'Opacity', el('input', { type: 'range', min: '0.1', max: '1', step: '0.05', value: String(d.opacity ?? 1), onchange: e => upd({ opacity: +e.target.value }) })),
    d.type !== 'Redact' && d.type !== 'Stamp' && el('label', { cls: 'f' }, 'Comment', el('textarea', { onchange: e => upd({ contents: e.target.value }) }, d.contents || '')),
    d.type === 'Stamp' && d.name === 'Signature' && el('p', { cls: 'none', style: { padding: 0 } }, 'Drag to move, drag a corner to resize. Flatten to make it permanent.'),
    el('div', { cls: 'btns' }, del)]
}

// ---------- AI ----------

function aiPanel() {
  const t = tab(), log = el('div'), q = el('textarea', { cls: 'in', placeholder: 'Ask about this document', 'aria-label': 'Question', onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask({ question: q.value.trim() }); q.value = '' } } }); t.chat ||= []
  if (!S.settings.hasKey) return [el('h2', {}, 'AI'), el('p', { cls: 'none', style: { padding: 0 } }, 'Summarise, translate and ask questions with Claude. You need your own Anthropic API key; usage is billed to it.'), el('button', { cls: 'btn go', onclick: () => command('settings') }, 'Add API key')]
  const bubble = (r, x) => { const n = el('div', { cls: 'chat' + (r === 'user' ? ' me' : '') }, x); log.append(n); return n }; t.chat.forEach(m => bubble(m.role, m.content))
  const ask = guard(async o => {
    if (t.asking || (o.question !== undefined && !o.question)) return
    if (!S.settings.aiOk) { if (await native('ask', { message: 'Send this document to Anthropic?', detail: 'The text of the document is sent to the Claude API to answer you. This is asked once.', buttons: ['Cancel', 'Send'] }) !== 1) return; S.settings.aiOk = true; await native('saveSettings', { aiOk: true }) }
    const reqId = crypto.randomUUID(); t.asking = reqId; bubble('user', o.question || o.label); const n = bubble('assistant', '…'); let text = ''; stop.hidden = false
    onEvent.ai = m => { if (m.reqId === reqId) { text += m.text; n.textContent = text; n.scrollIntoView({ block: 'end' }) } }
    try { const r = await rpc('ai', { id: t.id, reqId, apiKey: await native('apiKey'), history: t.chat, ...o }); if (r.text) { t.chat.push({ role: 'user', content: r.prompt }, { role: 'assistant', content: r.text }); n.textContent = r.text + (r.cut ? '\n[The answer was cut off at its maximum length]' : '') } else n.textContent = text || 'Stopped' } catch (e) { n.textContent = e.message } finally { t.asking = null; stop.hidden = true }
  }), stop = el('button', { cls: 'btn', hidden: true, onclick: () => rpc('aiStop', { reqId: t.asking }) }, 'Stop'), b = (label, o) => el('button', { cls: 'btn', onclick: () => ask({ label, ...o }) }, label)
  return [el('h2', {}, 'Ask about this document'), el('div', { cls: 'btns' }, b('Summarise', { task: 'summary' }), b('Explain', { task: 'explain' }), b('Proofread', { task: 'proofread' }), el('button', { cls: 'btn', onclick: guard(async () => { const v = await form({ title: 'Translate', ok: 'Translate', fields: [{ key: 'l', label: 'Into', value: S.settings.lang || 'Turkish' }] }); if (v?.l) ask({ label: `Translate into ${v.l}`, task: 'translate', language: v.l }) }) }, 'Translate…')), log, stop, q]
}

// ---------- find and replace ----------

function find(withReplace) {
  const f = $('#find'), t = tab(); f.hidden = false; const v = { q: t.query || t.textSel?.text?.split('\n')[0] || '', opt: {} }; let timer
  const count = el('small'), q = el('input', { type: 'text', placeholder: 'Find', 'aria-label': 'Find', value: v.q }), r = el('input', { type: 'text', placeholder: 'Replace with', 'aria-label': 'Replace with' })
  const show = () => { count.textContent = t.hits?.length ? `${t.hit + 1} / ${t.hits.length}` : q.value ? 'Not found' : ''; V.drawMarks() }
  const go = d => { if (!t.hits?.length) return; t.hit = (t.hit + d + t.hits.length) % t.hits.length; const h = t.hits[t.hit]; V.goto(h.page, Math.max(0, h.quads[0][1] - 120)); show() }
  const search = guard(async () => { t.query = q.value; t.hits = q.value ? await call('search', q.value, v.opt) : []; const c = V.current(); t.hit = Math.max(0, t.hits.findIndex(h => h.page >= c)); show(); if (t.hits.length) go(0) })
  const chk = (k, l) => el('label', {}, el('input', { type: 'checkbox', onchange: e => { v.opt[k] = e.target.checked; search() } }), l)
  const close = () => { f.hidden = true; t.hits = null; V.drawMarks(); $('#view').focus() }
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 200) }
  f.onsubmit = e => { e.preventDefault(); t.query === q.value ? go(1) : search() }; f.onkeydown = e => { if (e.key === 'Escape') close(); if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); go(-1) } }
  f.replaceChildren(el('div', { cls: 'l' }, q, count, btn('chevron-up', 'Previous', () => go(-1)), btn('chevron-down', 'Next', () => go(1)), btn('x', 'Close', close)), withReplace ? el('div', { cls: 'l' }, r, el('button', { type: 'button', cls: 'btn', onclick: guard(async () => { if (!q.value) return; const x = await busy('Replacing…', V.change('replaceAll', q.value, r.value, v.opt)); toast(`${x.count} replaced`); search() }) }, 'Replace all')) : '', el('div', { cls: 'l' }, chk('matchCase', 'Match case'), chk('word', 'Whole words'), chk('regex', 'Regex')), el('div', { cls: 'l' }, el('button', { type: 'button', cls: 'btn', onclick: guard(async () => { if (t.hits?.length) { await V.change('markRedactions', t.hits.map(({ page, quads }) => ({ page, quads }))); toast('Marked. Apply them under Protect.') } }) }, 'Mark all for redaction')))
  q.focus(); q.select(); if (q.value) search()
}

// ---------- compare and present ----------

async function compare() {
  const others = S.tabs.filter(t => t !== tab()), v = await form({ title: 'Compare with', ok: 'Compare', text: `"${tab().info.name}" is treated as the older version.`, fields: [{ key: 'b', label: 'Newer version', type: 'select', options: [...others.map(t => [String(t.id), t.info.name]), ['', 'Choose a file…']] }] }); if (!v) return
  const A = tab(), path = v.b ? null : await native('pick', { types: ['any'] }); if (!v.b && !path) return
  const r = await busy('Comparing…', rpc('compare', { a: A.id, b: v.b ? +v.b : undefined, path })), B = r.other || { id: +v.b, info: S.tabs.find(t => t.id === +v.b).info }, a = $('#alt'), n = r.result.filter(p => p.visual > 0.0005 || p.removed.length || p.added.length).length
  const pane = (doc, i, quads, cls) => { const s = doc.info.sizes[i]; if (!s) return el('p', { cls: 'none' }, 'No such page in this version'); const p = el('div', { cls: 'page', style: { aspectRatio: `${s[0]} / ${s[1]}` } }), m = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); m.setAttribute('class', 'marks'); m.setAttribute('viewBox', `0 0 ${s[0]} ${s[1]}`); quads.forEach(q => { const g = document.createElementNS('http://www.w3.org/2000/svg', 'polygon'); g.setAttribute('class', cls); g.setAttribute('points', `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}`); m.append(g) }); p.append(m); p.draw = async () => { const r = await rpc('call', { id: doc.id, method: 'render', args: [i, Math.min(3, (p.clientWidth || 500) * devicePixelRatio / s[0])] }), c = el('canvas', { width: r.w, height: r.h }); c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), r.w, r.h), 0, 0); p.prepend(c) }; thumbIO.observe(p); return p }
  S.alt = 'compare'; a.hidden = false; $('#side').hidden = true
  a.replaceChildren(el('div', { cls: 'bar' }, el('b', {}, n ? `${n} of ${r.result.length} pages differ` : 'The documents are identical'), el('button', { cls: 'btn', onclick: () => { altOff(); if (r.other) rpc('close', { id: r.other.id }) } }, 'Close')), ...r.result.map(p => el('div', { cls: 'cmp' }, pane(A, p.page, p.removed, 'del'), pane(B, p.page, p.added, 'ins'), el('div', { cls: 'side' }, el('b', {}, `Page ${p.page + 1}`), p.only ? el('p', {}, p.only === 'a' ? 'Removed' : 'Added') : [p.removedText && el('p', {}, el('del', {}, p.removedText)), p.addedText && el('p', {}, el('ins', {}, p.addedText)), !p.removedText && !p.addedText && el('p', {}, p.visual > 0.0005 ? 'Same words, looks different' : 'No changes')]))))
}
function present() {
  let i = V.current(); const t = tab(), c = el('canvas'), box = el('div', { cls: 'show', tabindex: '0' }, c)
  const draw = guard(async () => { const s = t.info.sizes[i], r = await call('render', i, Math.min(innerWidth / s[0], innerHeight / s[1]) * devicePixelRatio); c.width = r.w; c.height = r.h; c.style.width = r.w / devicePixelRatio + 'px'; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.data.buffer, r.data.byteOffset, r.data.byteLength), r.w, r.h), 0, 0) }), go = d => { i = Math.max(0, Math.min(t.info.count - 1, i + d)); draw() }
  const end = () => { box.remove(); if (document.fullscreenElement) document.exitFullscreen(); V.goto(i) }
  box.onkeydown = e => { e.stopPropagation(); if (['ArrowRight', 'ArrowDown', ' ', 'PageDown'].includes(e.key)) go(1); else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) go(-1); else if (e.key === 'Escape') end() }
  box.onclick = e => go(e.clientX < innerWidth / 3 ? -1 : 1); document.body.append(box); box.focus()
  document.documentElement.requestFullscreen().catch(() => {}).then(() => setTimeout(draw, 150)); document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && box.isConnected) end() })
}

// ---------- status bar, home, wiring ----------

function status() {
  const s = $('#status'), t = tab(), p = getProgress(), n = []
  if (p) n.push(el('progress', p.value === null ? {} : { value: p.value, max: 1 }), p.text)
  n.push(el('span', { cls: 'g' }))
  if (t) {
    if (S.mode === 'pages' && t.picked.size) n.push(el('span', {}, `${t.picked.size} selected`))
    n.push('Page', el('input', { value: String(V.current() + 1), 'aria-label': 'Page number', onkeydown: e => e.stopPropagation(), onchange: e => V.goto((parseInt(e.target.value) || 1) - 1) }), `of ${t.info.count}`, btn('minus', 'Zoom out', () => command('zoomOut')), el('span', {}, Math.round(t.zoom * 75) + '%'), btn('plus', 'Zoom in', () => command('zoomIn')))
  }
  s.replaceChildren(...n)
}
drawStatus.fn = status
function home() {
  $('#home').replaceChildren(el('div', { cls: 'home' }, el('h1', {}, 'Open a PDF and start typing in its own font'), el('p', {}, 'Edit, sign, fill in, combine and convert. Files stay on this computer.'), el('div', { cls: 'big' }, el('button', { cls: 'btn go', onclick: () => command('open') }, 'Open file…'), el('button', { cls: 'btn', onclick: () => command('new') }, 'Blank PDF'), el('button', { cls: 'btn', onclick: () => command('merge') }, 'Combine files'), el('button', { cls: 'btn', onclick: () => command('batch') }, 'Batch')), S.recents.length ? el('h3', {}, 'Recent') : '', S.recents.map(p => el('button', { cls: 'row', title: p, onclick: () => openPath(p) }, el('span', {}, base(p)), el('small', {}, p.split(/[\\/]/).slice(-2, -1)[0])))))
}
V.hooks.changed = () => { drawTabs(); ribbon(); side(); if (S.mode === 'pages') organise(); status() }
V.hooks.selection = () => inspector(); V.hooks.tool = () => { ribbon(); inspector() }
let tick; V.hooks.page = () => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; if (!tab()) return; status(); markCurrent() }) }
V.hooks.signField = async (page, w) => { const v = await form({ title: 'Sign this field', ok: 'Continue', fields: [{ key: 'k', label: 'With', type: 'select', options: [['pic', 'A saved signature'], ['cert', 'A digital certificate']] }] }); if (!v) return; if (v.k === 'cert') command('signDigital', w.rect, page); else { setMode('sign'); toast('Pick a signature on the right, then click on the field') } }
V.hooks.crop = async (i, r) => { const s = tab().info.sizes[i], v = await form({ title: 'Crop to this area?', ok: 'Crop', fields: [{ key: 'all', label: 'Apply to every page', type: 'check' }] }); if (v) await V.change('crop', v.all ? null : [i], [r[0], r[1], s[0] - r[2], s[1] - r[3]]) }
V.hooks.fieldForm = async type => { const choice = type === 'combobox' || type === 'listbox', radio = type === 'radiobutton', v = await form({ title: 'Form field', ok: 'Add', fields: [{ key: radio ? 'group' : 'name', label: radio ? 'Group (buttons that belong together)' : 'Name', value: radio ? 'Choice' : '' }, ...(radio ? [{ key: 'value', label: 'Value' }] : []), ...(choice ? [{ key: 'options', label: 'Options, one per line', type: 'textarea' }] : []), ...(type === 'text' ? [{ key: 'multiline', label: 'Several lines', type: 'check' }] : []), ...(['text', 'checkbox'].includes(type) ? [{ key: 'required', label: 'Required', type: 'check' }] : [])], check: v => { if (choice && !v.options.trim()) throw new Error('Enter at least one option') } }); if (v && choice) v.options = v.options.split('\n').map(x => x.trim()).filter(Boolean); return v }

window.native.on('command', id => { if (document.querySelector('dialog[open]')) return; command(id) })
window.native.on('open-file', p => openPath(p))
window.native.on('close-request', guard(async () => { for (const t of [...S.tabs]) if (!await closeTab(t)) return; native('close') }))
window.native.on('engine-crashed', guard(async () => { failAll('The PDF engine stopped unexpectedly'); await native('restartEngine'); const paths = S.tabs.map(t => t.info.path).filter(Boolean); S.tabs = []; S.active = null; activate(null); for (const p of paths) await openPath(p); toast('The engine had to be restarted. Unsaved changes were lost.', { bad: true }) }))
addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || !tab() || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || V.editor) return
  if ((e.key === 'Delete' || e.key === 'Backspace')) { if (S.mode === 'pages' && tab().picked.size) command('deletePages'); else if (S.sel) V.remove() }
  else if (e.key === 'Escape') { if (S.sel) V.select(null); else if (tab().textSel) V.clearText(); else V.setTool(S.mode === 'edit' ? 'edit' : 'select') }
  else if (S.sel && e.key.startsWith('Arrow') && S.sel.kind === 'annot') { e.preventDefault(); const d = e.shiftKey ? 10 : 1, x = { ArrowLeft: -d, ArrowRight: d }[e.key] || 0, y = { ArrowUp: -d, ArrowDown: d }[e.key] || 0, r = S.sel.rect; guard(() => V.change('updateAnnot', S.sel.page, S.sel.data.id, { rect: [r[0] + x, r[1] + y, r[2] + x, r[3] + y] }))() }
  else if (e.key === 'ArrowRight' && !S.sel) V.goto(V.current() + 1); else if (e.key === 'ArrowLeft' && !S.sel) V.goto(V.current() - 1)
})
document.addEventListener('copy', e => { if (tab()?.textSel && !V.editor && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); e.clipboardData.setData('text/plain', tab().textSel.text) } })
const files = e => [...e.dataTransfer?.types || []].includes('Files')
addEventListener('dragover', e => { e.preventDefault(); if (files(e)) document.body.classList.add('over') }); addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('over') })
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('over'); for (const f of e.dataTransfer.files) openPath(window.native.pathOf(f)) })
addEventListener('resize', () => tab() && V.repaint())

guard(async () => {
  S.settings = await native('settings'); S.env = await native('ready'); S.recents = S.env.recents
  document.body.classList.toggle('mac', S.env.platform === 'darwin'); activate(null); for (const p of S.env.files) await openPath(p)
})()
if (new URLSearchParams(location.search).has('test')) Object.assign(window, { S, V, command, setMode })

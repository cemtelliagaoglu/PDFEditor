// One open document and every operation that can be applied to it.
import * as mupdf from 'mupdf'
import fs from 'node:fs'
import path from 'node:path'
import { FontBook, restyle, builtinName } from './fonts.js'
import * as T from './text.js'
import * as C from './content.js'

const M = mupdf.Matrix, RGB = mupdf.ColorSpace.DeviceRGB, Gray = mupdf.ColorSpace.DeviceGray
export const bytes = b => new Uint8Array(b.asUint8Array()) // copy out of wasm memory
export const PAPER = { A3: [842, 1191], A4: [595, 842], A5: [420, 595], Letter: [612, 792], Legal: [612, 1008] }
const PERMS = { print: 4 | 2048, edit: 8, copy: 16 | 512, annotate: 32, form: 256, assemble: 1024 }

export function openPdf(data, password) {
  const doc = mupdf.Document.openDocument(data, 'application/pdf')
  if (!doc.isPDF()) throw new Error('Not a PDF file')
  let auth = 1
  if (doc.needsPassword()) {
    auth = password === undefined ? 0 : doc.authenticatePassword(password)
    if (!auth) throw Object.assign(new Error(password === undefined ? 'This file is password protected' : 'Wrong password'), { code: 'PASSWORD' })
  }
  return { doc: doc.asPDF(), auth }
}
export const saveBytes = (doc, opt = {}) => bytes(doc.saveToBuffer({ compress: true, garbage: 'deduplicate', ...opt }))

// Interactive form fields live in a document-wide list that page copying does not maintain.
function rebuildForm(doc) {
  const root = doc.getTrailer().get('Root'), have = new Set(), fields = []
  for (let i = 0; i < doc.countPages(); i++) doc.findPage(i).get('Annots').forEach(a => {
    if (!a.get('Subtype').isName() || a.get('Subtype').asName() !== 'Widget') return
    while (a.get('Parent').isDictionary()) a = a.get('Parent')
    if (a.isIndirect() && !have.has(a.asIndirect())) { have.add(a.asIndirect()); fields.push(a) }
  })
  if (!fields.length) return
  if (!root.get('AcroForm').isDictionary()) root.put('AcroForm', doc.addObject({ DA: doc.newString('/Helv 0 Tf 0 g'), DR: { Font: {} } }))
  const arr = doc.newArray(); fields.forEach(f => arr.push(f)); root.get('AcroForm').put('Fields', arr)
}

export function blankPdf([w, h]) { const d = new mupdf.PDFDocument(); d.insertPage(-1, d.addPage([0, 0, w, h], 0, {}, '')); return saveBytes(d) }

// Copy pages with their annotations, links and fields (MuPDF's own graftPage drops those). `src` is consumed.
function graftPages(dst, at, src, list) {
  const refs = Array.from({ length: src.countPages() }, (_, i) => src.findPage(i))
  for (const p of refs) for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) { const v = p.getInheritable(k); if (!v.isNull()) p.put(k, v) }
  for (const p of refs) { p.delete('Parent'); p.delete('StructParents'); p.delete('B') } // otherwise every page drags the whole file along
  const map = dst.newGraftMap()
  for (const i of list) dst.insertPage(at < 0 ? -1 : at++, map.graftObject(refs[i]))
}
const range = n => Array.from({ length: n }, (_, i) => i)

export function mergeDocs(list) { // [{ data, name, password }]
  const out = new mupdf.PDFDocument(), marks = []
  for (const { data, name, password } of list) {
    const { doc } = openPdf(data, password)
    marks.push({ title: name.replace(/\.pdf$/i, ''), page: out.countPages(), open: true, down: shiftOutline(doc, doc.loadOutline(), out.countPages()) })
    graftPages(out, -1, doc, range(doc.countPages()))
  }
  rebuildForm(out); setOutline(out, marks)
  return saveBytes(out)
}
const shiftOutline = (doc, items, by) => (items || []).map(o => ({ title: o.title || '', open: o.open, page: (o.page ?? doc.resolveLink(o.uri || '')) + by, down: shiftOutline(doc, o.down, by) }))

export function interleave(a, b, reverseB) {
  const out = new mupdf.PDFDocument(), A = openPdf(a).doc, B = openPdf(b).doc, na = A.countPages(), nb = B.countPages()
  graftPages(out, -1, A, range(na)); graftPages(out, -1, B, range(nb))
  const order = []
  for (let i = 0; i < Math.max(na, nb); i++) { if (i < na) order.push(i); if (i < nb) order.push(na + (reverseB ? nb - 1 - i : i)) }
  out.rearrangePages(order)
  rebuildForm(out)
  return saveBytes(out)
}

export function setOutline(doc, items) {
  doc.getTrailer().get('Root').delete('Outlines')
  const it = doc.outlineIterator()
  const add = list => {
    for (const o of list) {
      it.insert({ title: o.title, uri: doc.formatLinkURI({ type: 'Fit', chapter: 0, page: o.page || 0, x: 0, y: 0, width: 0, height: 0, zoom: 0 }), open: o.open !== false })
      if (o.down?.length) { it.prev(); it.down(); add(o.down); it.up(); it.next() }
    }
  }
  add(items)
}

// Draw a source page as a reusable form, positioned in top-left page coordinates.
function pageForm(dst, map, src, i) {
  const page = src.loadPage(i), obj = page.getObject(), b = page.getBounds()
  const res = obj.getInheritable('Resources')
  const box = obj.getInheritable('CropBox').isArray() ? obj.getInheritable('CropBox') : obj.getInheritable('MediaBox')
  const ref = dst.addStream(Buffer.from(C.readContents(page), 'latin1'), {
    Type: 'XObject', Subtype: 'Form', BBox: box.asJS(), Resources: res.isDictionary() ? map.graftObject(res) : {}, Matrix: M.concat(page.getTransform(), [1, 0, 0, 1, -b[0], -b[1]])
  })
  return { ref, w: b[2] - b[0], h: b[3] - b[1] }
}

// n pages per sheet; 1x1 with a paper size doubles as "resize pages" and "add margins"
export function nup(data, { cols = 1, rows = 1, paper, margin = 0, gap = 0, border = false }) {
  const src = openPdf(data).doc; src.bake()
  const dst = new mupdf.PDFDocument(), map = dst.newGraftMap(), n = src.countPages()
  for (let i = 0; i < n; i += cols * rows) {
    const forms = []; for (let k = i; k < Math.min(n, i + cols * rows); k++) forms.push(pageForm(dst, map, src, k))
    let [W, H] = PAPER[paper] || (cols * rows === 1 ? [forms[0].w + 2 * margin, forms[0].h + 2 * margin] : [forms[0].w, forms[0].h])
    if ((forms[0].w * cols > forms[0].h * rows) !== (W > H)) [W, H] = [H, W]
    const cw = (W - 2 * margin - gap * (cols - 1)) / cols, ch = (H - 2 * margin - gap * (rows - 1)) / rows
    const xo = {}; let s = `1 0 0 -1 0 ${C.num(H)} cm\n`
    forms.forEach((f, k) => {
      const z = Math.min(cw / f.w, ch / f.h), x = margin + (k % cols) * (cw + gap) + (cw - f.w * z) / 2, y = margin + Math.floor(k / cols) * (ch + gap) + (ch - f.h * z) / 2
      xo['P' + k] = f.ref
      s += `q ${C.mat([z, 0, 0, z, x, y])} cm /P${k} Do Q\n` + (border ? `q 0.5 w ${C.mat([x, y, f.w * z, f.h * z])} re S Q\n` : '')
    })
    dst.insertPage(-1, dst.addPage([0, 0, W, H], 0, { XObject: xo }, s))
  }
  return saveBytes(dst)
}

const hexColor = c => typeof c === 'string' ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255) : c

export class Session {
  constructor(data, { password, path: p, name } = {}) {
    const { doc, auth } = openPdf(data, password)
    Object.assign(this, { doc, auth, path: p, name: name || (p ? path.basename(p) : 'Untitled.pdf'), password, security: null })
    this.encrypted = doc.getTrailer().get('Encrypt').isDictionary()
    this.owner = !this.encrypted || (auth & 4) !== 0
    this.repaired = doc.wasRepaired()
    this.book = new FontBook(doc)
    this.states = [0]; this.pos = 0; this.uid = 0; this.saved = 0; this.open = new Map()
    doc.enableJournal()
  }
  // MuPDF shares one native page between all handles to it, so stale handles must be dropped after structural changes.
  page(i) { if (!this.open.has(i)) this.open.set(i, this.doc.loadPage(i)); return this.open.get(i) }
  dropPages() { for (const p of this.open.values()) p.destroy(); this.open.clear() }
  pages(list) { return list?.length ? list : Array.from({ length: this.doc.countPages() }, (_, i) => i) }

  mutate(name, fn, perm = 'edit') {
    if (!this.owner && !this.doc.hasPermission(perm)) throw new Error('The author restricted this file. Reopen it with the owner password to change it.')
    this.doc.beginOperation(name)
    try { const r = fn(); this.doc.endOperation(); this.book.inDoc = null; this.touch(); return r } catch (e) { this.doc.abandonOperation(); this.book.reset(); throw e } finally { this.dropPages() }
  }
  touch() { this.states.length = ++this.pos; this.states.push(++this.uid) }
  undo() { if (this.doc.canUndo()) { this.dropPages(); this.doc.undo(); this.book.reset(); this.pos-- } }
  redo() { if (this.doc.canRedo()) { this.dropPages(); this.doc.redo(); this.book.reset(); this.pos++ } }

  info() {
    const d = this.doc, meta = {}
    for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate']) meta[k] = d.getMetaData('info:' + k) || ''
    return {
      name: this.name, path: this.path, count: d.countPages(), sizes: this.pages().map(i => { const b = this.page(i).getBounds(); return [b[2] - b[0], b[3] - b[1]] }),
      labels: this.pages().map(i => this.page(i).getLabel()),
      meta, encrypted: this.security ? this.security.on : this.encrypted, owner: this.owner, repaired: this.repaired, canUndo: d.canUndo(), canRedo: d.canRedo(), dirty: this.states[this.pos] !== this.saved || !this.path,
      outline: this.outline(), hasForm: d.getTrailer().get('Root').get('AcroForm').get('Fields').length > 0, version: d.getVersion() / 10,
      layers: Array.from({ length: d.countLayers() }, (_, i) => ({ name: d.getLayerName(i), visible: d.isLayerVisible(i) }))
    }
  }
  outline() { return shiftOutline(this.doc, this.doc.loadOutline(), 0) }

  // A detached copy, so that writing (renumbering, subsetting, encrypting) never disturbs the open document.
  // Deep-copying the object graph matters: saving the live document would silently break its undo history.
  snapshot() {
    const d = new mupdf.PDFDocument(), map = d.newGraftMap(), from = this.doc.getTrailer(), to = d.getTrailer()
    to.put('Root', map.graftObject(from.get('Root')))
    if (from.get('Info').isDictionary()) to.put('Info', map.graftObject(from.get('Info')))
    return bytes(d.saveToBuffer({ compress: false }))
  }
  copy() { return openPdf(this.snapshot()).doc }
  export(opt = {}) {
    if (!this.owner) return this.saveLive({ encrypt: 'keep' })
    // an incremental save is the only kind that leaves existing digital signatures valid
    if (this.hasSignature() && !this.security && !opt.garbage && this.doc.canBeSavedIncrementally()) return this.saveLive({ incremental: true })
    const d = this.copy()
    if (this.book.added.size) d.subsetFonts()
    const o = { objstms: true, 'compress-images': true, 'compress-fonts': true, ...opt }
    const s = this.security || (this.encrypted && this.password ? { on: true, user: this.password, owner: this.password, allow: Object.keys(PERMS) } : null)
    if (s?.on) Object.assign(o, { encrypt: 'aes-256', 'user-password': s.user || '', 'owner-password': s.owner || s.user, permissions: s.allow.reduce((v, k) => v | (PERMS[k] || 0), -3904) })
    return saveBytes(d, o)
  }
  save(p, opt) {
    const data = this.export(opt), tmp = p + '.tmp' + process.pid
    fs.writeFileSync(tmp, data); fs.renameSync(tmp, p) // never leave a half written file behind
    this.path = p; this.name = path.basename(p); this.saved = this.states[this.pos]
    return data.length
  }
  // Some saves must write the live document itself. That spoils the undo history, so carry on from the saved bytes.
  saveLive(opt) {
    const data = bytes(this.doc.saveToBuffer(opt))
    this.dropPages(); this.doc = openPdf(data, this.password).doc; this.doc.enableJournal(); this.book = new FontBook(this.doc)
    this.states = [++this.uid]; this.pos = 0
    return data
  }
  setSecurity(s) { if (!this.owner) throw new Error('The owner password is needed to change security'); this.security = s; this.saved = -1 }

  render(i, scale) {
    const p = this.page(i), pix = p.toPixmap(M.scale(scale, scale), RGB, false, true)
    const w = pix.getWidth(), h = pix.getHeight(), st = pix.getStride(), s = pix.getPixels(), out = new Uint8Array(w * h * 4)
    for (let y = 0, o = 0; y < h; y++) for (let x = 0, k = y * st; x < w; x++, k += 3, o += 4) { out[o] = s[k]; out[o + 1] = s[k + 1]; out[o + 2] = s[k + 2]; out[o + 3] = 255 }
    pix.destroy()
    return { w, h, data: out }
  }
  image(i, dpi, format = 'png', quality = 90) {
    const pix = this.page(i).toPixmap(M.scale(dpi / 72, dpi / 72), RGB, false, true); pix.setResolution(dpi, dpi)
    const r = new Uint8Array(format === 'jpg' ? pix.asJPEG(quality) : pix.asPNG()); pix.destroy(); return r
  }

  // ---- text ----
  blocks(i) { return T.readBlocks(this.page(i), this.doc) }
  text(i) { return this.page(i).toStructuredText('preserve-whitespace,dehyphenate').asText() }
  select(i, p, q, mode) {
    const st = this.page(i).toStructuredText('preserve-whitespace')
    if (mode === 'words' || mode === 'lines') { const s = st.snap(p, q, mode); p = [s[0], (s[1] + s[5]) / 2]; q = [s[2], (s[3] + s[7]) / 2] }
    return { quads: st.highlight(p, q, 2000), text: st.copy(p, q) }
  }
  webFont(name) { return T.webFontFor(this.book, name) }
  fonts() { return T.describeFonts(this.book) }
  current(i, block) { // the block as it is now: the UI's copy may be stale after an undo
    const b = this.blocks(i)[block.index]
    if (!b || b.text !== block.text) throw new Error('The text changed in the meantime, please try again')
    return b
  }
  editText(i, block, runs, opt) { return this.mutate('Edit text', () => { const b = this.current(i, block); return T.replaceBlock(this.doc, this.book, this.page(i), b, runs, opt) }) }
  addText(i, opt) { return this.mutate('Add text', () => T.addText(this.doc, this.book, this.page(i), opt)) }

  pattern(q, { regex, word, matchCase } = {}) {
    let s = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    if (word) s = `(?<![\\p{L}\\p{N}_])(?:${s})(?![\\p{L}\\p{N}_])`
    return new RegExp(s, 'gu' + (matchCase ? '' : 'i'))
  }
  search(q, opt = {}) {
    const re = this.pattern(q, opt), out = []
    for (const i of this.pages(opt.pages)) {
      let text = '', map = []
      const flush = () => {
        for (const m of text.matchAll(re)) {
          if (!m[0].trim()) continue
          const quads = []; let run = null
          for (const c of map.slice(m.index, m.index + m[0].length)) {
            if (!c) { run = null; continue }
            if (run) { run[2] = c[2]; run[3] = c[3]; run[6] = c[6]; run[7] = c[7] } else quads.push(run = [...c])
          }
          out.push({ page: i, text: m[0], before: text.slice(Math.max(0, m.index - 30), m.index), after: text.slice(m.index + m[0].length, m.index + m[0].length + 40), quads })
        }
        text = ''; map = []
      }
      this.page(i).toStructuredText('preserve-whitespace').walk({
        beginTextBlock() { flush() }, onChar(c, o, f, s, quad) { text += c; map.push(quad) }, endLine() { text += ' '; map.push(null) }, endTextBlock: flush
      })
      if (out.length > 5000) break
    }
    return out
  }
  replaceAll(q, to, opt = {}) {
    const re = this.pattern(q, opt)
    return this.mutate('Replace text', () => {
      let count = 0; const missing = new Set()
      for (const i of this.pages(opt.pages)) for (let k = 0, bs = this.blocks(i); k < bs.length; k++) {
        const r = T.replaceInRuns(bs[k].runs, re, to)
        if (!r.count) continue
        T.replaceBlock(this.doc, this.book, this.page(i), bs[k], r.runs).missing.forEach(c => missing.add(c)); count += r.count
      }
      return { count, missing: [...missing] }
    })
  }

  // ---- images ----
  images(i) { return C.listImages(this.page(i)).map(({ index, rect, w, h }) => ({ index, rect, w, h })) }
  editImage(i, index, { rect, data, remove }) { return this.mutate(remove ? 'Delete image' : 'Edit image', () => C.editImage(this.doc, this.page(i), index, { rect, remove, imageRef: data && this.doc.addImage(new mupdf.Image(data)) })) }
  addImage(i, rect, data, opacity = 1) { return this.mutate('Add image', () => this.drawImage(this.page(i), rect, this.doc.addImage(new mupdf.Image(data)), opacity)) }
  drawImage(page, [x0, y0, x1, y1], ref, opacity = 1, angle = 0, behind = false) {
    const n = C.addResource(this.doc, page, 'XObject', ref), g = this.alpha(page, opacity), w = x1 - x0, h = y1 - y0
    const a = angle * Math.PI / 180, m = M.concat([w, 0, 0, -h, -w / 2, h / 2], M.concat([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0], [1, 0, 0, 1, (x0 + x1) / 2, (y0 + y1) / 2]))
    C.appendContent(this.doc, page, `${g}${C.mat(m)} cm /${n} Do`, { behind })
  }
  alpha(page, v) { return v >= 1 ? '' : `/${C.addResource(this.doc, page, 'ExtGState', this.doc.addObject({ Type: 'ExtGState', ca: v, CA: v }))} gs ` }
  allImages() {
    const seen = new Map()
    const visit = res => res.get('XObject').forEach(x => {
      if (!x.isIndirect() || seen.has(x.asIndirect())) return
      seen.set(x.asIndirect(), x)
      if (x.get('Subtype').asName() === 'Form') visit(x.get('Resources'))
    })
    this.pages().forEach(i => visit(this.doc.findPage(i).getInheritable('Resources')))
    return [...seen.values()].filter(x => x.get('Subtype').asName() === 'Image')
  }
  extractImages(dir) {
    let n = 0
    for (const x of this.allImages()) {
      if (x.get('Width').asNumber() < 8) continue
      const f = x.get('Filter'), jpg = f.isName() && f.asName() === 'DCTDecode' && !x.get('SMask').isStream()
      const base = path.join(dir, `${path.parse(this.name).name}-${String(++n).padStart(3, '0')}`)
      if (jpg) { fs.writeFileSync(base + '.jpg', bytes(x.readRawStream())); continue }
      let pix = this.doc.loadImage(x).toPixmap()
      if (pix.getColorSpace() && !pix.getColorSpace().isRGB() && !pix.getColorSpace().isGray()) pix = pix.convertToColorSpace(RGB)
      fs.writeFileSync(base + '.png', pix.asPNG())
    }
    return n
  }

  // ---- annotations, stamps and placed signatures ----
  annots(i) {
    return this.page(i).getAnnotations().map(a => {
      const t = a.getType(), o = { id: a.getObject().asIndirect(), type: t, rect: a.hasRect() ? a.getRect() : a.getBounds(), contents: a.getContents(), page: i }
      try { o.color = a.getColor() } catch { /* type without colour */ }
      if (a.hasInteriorColor()) o.fill = a.getInteriorColor()
      if (a.hasBorder()) o.width = a.getBorderWidth()
      o.opacity = a.getOpacity(); if (a.hasAuthor()) o.author = a.getAuthor()
      if (a.hasQuadPoints()) o.quads = a.getQuadPoints()
      if (t === 'Stamp') o.name = a.getObject().get('PEKind').isName() ? a.getObject().get('PEKind').asName() : 'Stamp'
      if (t === 'FileAttachment') { const f = a.getObject().get('FS').get('UF'); o.file = f.isString() ? f.asString() : '' }
      return o
    }).filter(a => a.type !== 'Popup')
  }
  findAnnot(page, id) { const a = page.getAnnotations().find(a => a.getObject().asIndirect() === id); if (!a) throw new Error('Annotation not found'); return a }
  addAnnot(i, o) {
    return this.mutate('Add ' + (o.kind || o.type).toLowerCase(), () => {
      const page = this.page(i), a = page.createAnnotation(o.type), color = o.color && hexColor(o.color)
      if (o.quads) a.setQuadPoints(o.quads)
      if (o.type === 'Line') { a.setLine(...o.line); a.setLineEndingStyles('None', o.arrow ? 'ClosedArrow' : 'None') }
      if (o.ink) a.setInkList(o.ink)
      if (o.vertices) a.setVertices(o.vertices)
      if (o.rect && (a.hasRect() || o.type === 'Stamp')) a.setRect(o.rect)
      if (o.type === 'FreeText') { a.setDefaultAppearance(o.font || 'Helv', o.size || 12, color || [0, 0, 0]); a.setBorderWidth(o.width || 0) } else if (color && !o.image && !o.stamp) a.setColor(color)
      if (o.width !== undefined && o.type !== 'FreeText' && a.hasBorder()) a.setBorderWidth(o.width)
      if (o.caption) a.setLineCaption(true)
      if (o.fill && a.hasInteriorColor()) a.setInteriorColor(hexColor(o.fill))
      if (o.contents) a.setContents(o.contents)
      if (o.opacity !== undefined && o.opacity < 1) a.setOpacity(o.opacity)
      if (o.author && a.hasAuthor()) a.setAuthor(o.author)
      if (o.file) a.setFileSpec(this.doc.addEmbeddedFile(o.file.name, 'application/octet-stream', o.file.data, new Date(), new Date(), true))
      a.setModificationDate(new Date()); a.setCreationDate(new Date())
      if (o.image) this.stampImage(a, o.rect, this.doc.addImage(new mupdf.Image(o.image)))
      else if (o.stamp) this.stampText(a, o.rect, o.stamp, color || [0.8, 0.1, 0.1])
      else a.update()
      if (o.kind) a.getObject().put('PEKind', this.doc.newName(o.kind))
      return a.getObject().asIndirect()
    }, 'annotate')
  }
  stampImage(a, [x0, y0, x1, y1], ref) { const res = this.doc.addObject({ XObject: { I: ref } }); a.setAppearance('N', null, M.identity, [0, 0, x1 - x0, y1 - y0], res, `q ${C.num(x1 - x0)} 0 0 ${C.num(y1 - y0)} 0 0 cm /I Do Q`) }
  stampText(a, [x0, y0, x1, y1], text, color) {
    const w = x1 - x0, h = y1 - y0, font = new mupdf.Font('Helvetica-Bold')
    const tw = [...text].reduce((s, c) => s + font.advanceGlyph(font.encodeCharacter(c)), 0), size = Math.min(h * 0.6, (w - 14) / tw)
    const code = [...text].map(c => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('')
    const res = this.doc.addObject({ Font: { F: this.doc.addFont(font) } })
    a.setAppearance('N', null, M.identity, [0, 0, w, h], res,
      `${C.rgb(color)} RG ${C.rgb(color)} rg 2 w 1.5 1.5 ${C.num(w - 3)} ${C.num(h - 3)} re S BT /F ${C.num(size)} Tf ${C.num((w - tw * size) / 2)} ${C.num((h - size * 0.72) / 2)} Td <${code}> Tj ET`)
  }
  updateAnnot(i, id, o) {
    return this.mutate('Change annotation', () => {
      const page = this.page(i), a = this.findAnnot(page, id), t = a.getType()
      if (o.rect) {
        const r = a.hasRect() ? a.getRect() : a.getBounds(), move = p => [o.rect[0] + (p[0] - r[0]) * (o.rect[2] - o.rect[0]) / (r[2] - r[0] || 1), o.rect[1] + (p[1] - r[1]) * (o.rect[3] - o.rect[1]) / (r[3] - r[1] || 1)]
        if (t === 'Ink') a.setInkList(a.getInkList().map(s => s.map(move)))
        else if (t === 'Line') a.setLine(...a.getLine().map(move))
        else if (a.hasVertices()) a.setVertices(a.getVertices().map(move))
        else if (t === 'Stamp') { // write the box directly: the viewer stretches the existing appearance into it
          const q = mupdf.Rect.transform(o.rect, M.invert(page.getTransform())); a.getObject().put('Rect', q)
        } else a.setRect(o.rect)
      }
      if (o.contents !== undefined) a.setContents(o.contents)
      if (o.color) { if (t === 'FreeText') { const d = a.getObject().get('DA').asString().split(/\s+/); a.setDefaultAppearance(d[0]?.slice(1) || 'Helv', parseFloat(d[1]) || 12, hexColor(o.color)) } else a.setColor(hexColor(o.color)) }
      if (o.fill !== undefined && a.hasInteriorColor()) a.setInteriorColor(o.fill ? hexColor(o.fill) : [])
      if (o.width !== undefined && a.hasBorder()) a.setBorderWidth(o.width)
      if (o.opacity !== undefined) a.setOpacity(o.opacity)
      if (t !== 'Stamp') a.update()
    }, 'annotate')
  }
  deleteAnnot(i, id) { return this.mutate('Delete annotation', () => { const p = this.page(i); p.deleteAnnotation(this.findAnnot(p, id)) }, 'annotate') }
  clearAnnots(pages) { return this.mutate('Remove annotations', () => { let n = 0; for (const i of this.pages(pages)) { const p = this.page(i); for (const a of [...p.getAnnotations()]) { p.deleteAnnotation(a); n++ } } return n }, 'annotate') }
  flatten({ annots = true, forms = true } = {}) { return this.mutate('Flatten', () => this.doc.bake(annots, forms)) }

  // ---- links ----
  links(i) { return this.page(i).getLinks().map((l, index) => ({ index, rect: l.getBounds(), uri: l.getURI(), external: l.isExternal(), page: l.isExternal() ? null : this.doc.resolveLink(l) })) }
  linkUri({ uri, page }) { return uri ? safeUri(uri) : this.doc.formatLinkURI({ type: 'Fit', chapter: 0, page, x: 0, y: 0, width: 0, height: 0, zoom: 0 }) }
  addLink(i, rect, to) { return this.mutate('Add link', () => { this.page(i).createLink(rect, this.linkUri(to)) }) }
  updateLink(i, index, { rect, ...to }) { return this.mutate('Edit link', () => { const l = this.page(i).getLinks()[index]; if (rect) l.setBounds(rect); if (to.uri || to.page !== undefined) l.setURI(this.linkUri(to)) }) }
  deleteLink(i, index) { return this.mutate('Delete link', () => { const p = this.page(i); p.deleteLink(p.getLinks()[index]) }) }

  // ---- forms ----
  widgets(i) {
    return this.page(i).getWidgets().map(w => ({
      id: w.getObject().asIndirect(), rect: w.getBounds(), type: w.getFieldType(), name: w.getName(), value: w.getValue(), page: i, readOnly: w.isReadOnly(),
      multiline: w.isText() && w.isMultiline(), max: w.isText() ? w.getMaxLen() : 0, options: w.isChoice() ? w.getOptions() : undefined,
      checked: w.isCheckbox() || w.isRadioButton() ? (w.getObject().get('AS').isName() && w.getObject().get('AS').asName() !== 'Off') : undefined
    }))
  }
  findWidget(page, id) { const w = page.getWidgets().find(w => w.getObject().asIndirect() === id); if (!w) throw new Error('Field not found'); return w }
  setField(i, id, value) {
    return this.mutate('Fill form', () => {
      const w = this.findWidget(this.page(i), id)
      if (w.isReadOnly()) throw new Error('This field is read only')
      if (w.isCheckbox() || w.isRadioButton()) w.toggle(); else if (w.isChoice()) w.setChoiceValue(value); else w.setTextValue(value)
      w.update()
    }, 'form')
  }
  exportForm() { const o = {}; for (const i of this.pages()) for (const w of this.widgets(i)) if (w.type === 'checkbox') o[w.name] = w.checked; else if (w.type === 'radiobutton') { if (w.checked) o[w.name] = w.value } else if (!['button', 'signature'].includes(w.type)) o[w.name] = w.value; return o }
  importForm(data) {
    return this.mutate('Import form data', () => {
      let n = 0
      for (const i of this.pages()) for (const w of this.page(i).getWidgets()) {
        const v = data[w.getName()]; if (v === undefined || w.isReadOnly()) continue
        const as = w.getObject().get('AS'), on = as.isName() && as.asName() !== 'Off'
        if (w.isCheckbox()) { if (on !== !!v) w.toggle() } else if (w.isRadioButton()) { let state; w.getObject().get('AP').get('N').forEach((_, k) => { if (k !== 'Off') state = k }); if (state === v && !on) w.toggle() } else if (w.isChoice()) w.setChoiceValue(String(v)); else if (w.isText()) w.setTextValue(String(v)); else continue
        w.update(); n++
      }
      return n
    }, 'form')
  }
  resetForm() { return this.mutate('Reset form', () => { this.doc.resetForm(this.doc.newArray(), true) }, 'form') }
  acroForm() {
    const d = this.doc, root = d.getTrailer().get('Root')
    if (!root.get('AcroForm').isDictionary()) root.put('AcroForm', d.addObject({ Fields: [], DA: d.newString('/Helv 0 Tf 0 g'), DR: { Font: { Helv: d.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }) } } }))
    const f = root.get('AcroForm'); if (!f.get('Fields').isArray()) f.put('Fields', d.newArray())
    return f
  }
  addField(i, { type, rect, name, options = [], multiline, required, value, group }) {
    return this.mutate('Add form field', () => {
      const d = this.doc, page = this.page(i), form = this.acroForm(), taken = new Set()
      form.get('Fields').forEach(f => { const t = f.get('T'); if (t.isString()) taken.add(t.asString()) })
      const base = name || type; let n = base
      if (type !== 'radiobutton') for (let k = 2; taken.has(n); k++) n = `${base} ${k}`
      const r = mupdf.Rect.transform(rect, M.invert(page.getTransform())), w = r[2] - r[0], h = r[3] - r[1]
      const o = d.addObject({ Type: 'Annot', Subtype: 'Widget', Rect: r, F: 4, P: page.getObject(), MK: { BC: [0.4, 0.45, 0.55] }, BS: { W: 1, S: d.newName('S') }, DA: d.newString('/Helv 0 Tf 0 g') })
      let field = o
      const set = (k, v) => field.put(k, v)
      const box = `0.4 0.45 0.55 RG 1 w `
      const look = (on, off) => o.put('AP', { N: { ...Object.fromEntries([on]), Off: off } })
      const form1 = s => d.addStream(s, { Type: d.newName('XObject'), Subtype: d.newName('Form'), BBox: [0, 0, w, h] })
      if (type === 'text') { set('FT', d.newName('Tx')); set('Ff', (multiline ? 4096 : 0) | (required ? 2 : 0)); if (value) set('V', d.newString(value)); if (multiline) o.put('DA', d.newString('/Helv 11 Tf 0 g')) }
      else if (type === 'checkbox') {
        const sq = `${box}0.5 0.5 ${C.num(w - 1)} ${C.num(h - 1)} re S `
        set('FT', d.newName('Btn')); set('Ff', required ? 2 : 0); set('V', d.newName('Off')); o.put('AS', d.newName('Off'))
        look(['Yes', form1(`${sq}0 0 0 RG ${C.num(Math.min(w, h) / 9)} w ${C.num(w * .22)} ${C.num(h * .5)} m ${C.num(w * .42)} ${C.num(h * .25)} l ${C.num(w * .8)} ${C.num(h * .78)} l S`)], form1(sq))
      } else if (type === 'radiobutton') {
        const circle = (rad, op) => { const x = w / 2, y = h / 2, k = rad * 0.5523, f = (...a) => a.map(C.num).join(' '); return `${f(x + rad, y)} m ${f(x + rad, y + k, x + k, y + rad, x, y + rad)} c ${f(x - k, y + rad, x - rad, y + k, x - rad, y)} c ${f(x - rad, y - k, x - k, y - rad, x, y - rad)} c ${f(x + k, y - rad, x + rad, y - k, x + rad, y)} c ${op} ` }
        const R = Math.min(w, h) / 2 - 1; group = group || name || 'Choice'
        let parent; form.get('Fields').forEach(f => { if (f.get('T').isString() && f.get('T').asString() === group && f.get('Kids').isArray()) parent = f })
        if (!parent) { parent = d.addObject({ FT: d.newName('Btn'), Ff: 32768 | 16384, T: d.newString(group), Kids: [], V: d.newName('Off') }); form.get('Fields').push(parent) }
        o.put('Parent', parent); o.put('AS', d.newName('Off')); parent.get('Kids').push(o); field = null
        look([(value || 'Option' + parent.get('Kids').length).replace(/[^\w-]/g, '_'), form1(box + circle(R, 'S') + '0 g ' + circle(R * 0.5, 'f'))], form1(box + circle(R, 'S')))
      } else if (type === 'combobox' || type === 'listbox') { set('FT', d.newName('Ch')); set('Ff', type === 'combobox' ? 131072 : 0); const a = d.newArray(); options.forEach(x => a.push(d.newString(x))); set('Opt', a); set('V', d.newString(options[0] || '')) }
      else if (type === 'signature') set('FT', d.newName('Sig'))
      else throw new Error('Unknown field type')
      if (field) { field.put('T', d.newString(n)); form.get('Fields').push(field) }
      const po = page.getObject(); if (!po.get('Annots').isArray()) po.put('Annots', d.newArray()); po.get('Annots').push(o)
      this.dropPages()
      const id = o.asIndirect(), wd = this.page(i).getWidgets().find(x => x.getObject().asIndirect() === id)
      if (['text', 'combobox', 'listbox'].includes(type)) { wd?.isChoice() ? wd.setChoiceValue(options[0] || '') : value && wd?.setTextValue(value); wd?.update() }
      return id
    })
  }
  updateField(i, id, { rect }) { return this.mutate('Move form field', () => { const p = this.page(i), w = this.findWidget(p, id); w.getObject().put('Rect', mupdf.Rect.transform(rect, M.invert(p.getTransform()))); if (w.isText() || w.isChoice()) w.update() }) }
  deleteField(i, id) {
    return this.mutate('Delete form field', () => {
      const p = this.page(i), w = this.findWidget(p, id), o = w.getObject(), drop = (arr, ref) => { for (let k = arr.length - 1; k >= 0; k--) if (arr.get(k).isIndirect() && arr.get(k).asIndirect() === ref) arr.delete(k) }
      const parent = o.get('Parent')
      if (parent.isDictionary()) { drop(parent.get('Kids'), id); if (!parent.get('Kids').length) drop(this.acroForm().get('Fields'), parent.asIndirect()) } else drop(this.acroForm().get('Fields'), id)
      drop(p.getObject().get('Annots'), id)
    })
  }
  hasSignature() { let yes = false; this.doc.getTrailer().get('Root').get('AcroForm').get('Fields').forEach(f => { if (f.get('V').isDictionary() && f.get('V').get('ByteRange').isArray()) yes = true }); return yes }

  // ---- redaction and clean-up ----
  markRedactions(hits) { return this.mutate('Mark for redaction', () => { for (const h of hits) { const a = this.page(h.page).createAnnotation('Redact'); h.quads ? a.setQuadPoints(h.quads) : a.setRect(h.rect); a.update() } return hits.length }) }
  applyRedactions(pages) {
    return this.mutate('Apply redactions', () => {
      let n = 0
      for (const i of this.pages(pages)) { const p = this.page(i), c = p.getAnnotations().filter(a => a.getType() === 'Redact').length; if (c) { p.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED, mupdf.PDFPage.REDACT_TEXT_REMOVE); n += c } }
      return n
    })
  }
  sanitize() {
    return this.mutate('Remove hidden information', () => {
      const t = this.doc.getTrailer(), root = t.get('Root')
      { const info = t.get('Info'), keys = []; info.forEach((_, k) => keys.push(k)); keys.forEach(k => info.delete(k)) } // emptied in place: replacing it in the trailer does not stick
      for (const k of ['Metadata', 'OpenAction', 'AA', 'PieceInfo', 'SpiderInfo', 'StructTreeRoot', 'MarkInfo', 'Collection']) root.delete(k)
      root.get('Names').isDictionary() && ['JavaScript', 'EmbeddedFiles'].forEach(k => root.get('Names').delete(k))
      root.get('AcroForm').isDictionary() && root.get('AcroForm').delete('XFA')
      for (const i of this.pages()) { const p = this.page(i); for (const a of [...p.getAnnotations()]) if (['FileAttachment', 'Text', 'Popup'].includes(a.getType())) p.deleteAnnotation(a); ['Metadata', 'AA', 'PieceInfo', 'Thumb'].forEach(k => p.getObject().delete(k)); p.getObject().get('Annots').forEach(a => { a.delete('AA'); if (a.get('A').get('S').isName() && ['JavaScript', 'Launch', 'SubmitForm'].includes(a.get('A').get('S').asName())) a.delete('A') }) }
      this.allImages().forEach(x => x.delete('Metadata'))
    })
  }

  // ---- pages ----
  arrange(order) { return this.mutate('Arrange pages', () => { if (!order.length) throw new Error('A document needs at least one page'); const all = new Set(); const dup = order.some(p => all.size === all.add(p).size); if (dup) order = this.expandDuplicates(order); this.doc.rearrangePages(order) }, 'assemble') }
  expandDuplicates(order) { // the same page twice would share one object, so edits would show up in both
    const seen = new Set()
    return order.map(p => { if (!seen.has(p)) { seen.add(p); return p } const o = this.doc.findPage(p), c = this.doc.newDictionary(); o.forEach((v, k) => { if (!['Parent', 'Annots', 'PEOwn', 'Resources'].includes(k)) c.put(k, v) }); for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) { const v = o.getInheritable(k); if (!v.isNull()) c.put(k, v) } this.copyAnnots(o, c); this.doc.insertPage(-1, this.doc.addObject(c)); return this.doc.countPages() - 1 })
  }
  copyAnnots(from, to) { // form fields are left out: two boxes with one name would mirror each other
    const list = this.doc.newArray()
    from.get('Annots').forEach(a => { if (a.get('Subtype').asName() === 'Widget' || a.get('Subtype').asName() === 'Popup') return; const d = this.doc.newDictionary(); a.forEach((v, k) => { if (!['P', 'Popup', 'IRT'].includes(k)) d.put(k, v) }); list.push(this.doc.addObject(d)) })
    if (list.length) to.put('Annots', list)
  }
  rotate(pages, by) { return this.mutate('Rotate pages', () => { for (const i of this.pages(pages)) { const o = this.doc.findPage(i), r = o.getInheritable('Rotate'); o.put('Rotate', (((r.isNumber() ? r.asNumber() : 0) + by) % 360 + 360) % 360) } }, 'assemble') }
  insertBlank(at, size) { return this.mutate('Insert page', () => { const b = size ? [0, 0, ...size] : this.page(Math.max(0, Math.min(at, this.doc.countPages()) - 1)).getBounds(); this.doc.insertPage(at >= this.doc.countPages() ? -1 : at, this.doc.addPage([0, 0, b[2] - b[0], b[3] - b[1]], 0, {}, '')) }, 'assemble') }
  insertFrom(at, data, pages, password) {
    return this.mutate('Insert pages', () => { const src = openPdf(data, password).doc, list = pages?.length ? pages : range(src.countPages()); graftPages(this.doc, at >= this.doc.countPages() ? -1 : at, src, list); rebuildForm(this.doc); return list.length }, 'assemble')
  }
  extract(pages) { const d = this.copy(); d.rearrangePages(pages); return saveBytes(d) }
  splitPlan({ by, n = 1, ranges, mb = 5, text }) {
    const c = this.doc.countPages(), all = this.pages(), chunk = starts => { const s = [...new Set([0, ...starts])].filter(x => x >= 0 && x < c).sort((a, b) => a - b); return s.map((a, i) => all.slice(a, s[i + 1] ?? c)) }
    if (by === 'every') return chunk(all.filter(i => i % Math.max(1, n) === 0))
    if (by === 'ranges') return parseRanges(ranges, c)
    if (by === 'bookmarks') return chunk(this.outline().map(o => o.page))
    if (by === 'text') { const re = this.pattern(text); return chunk(all.filter(i => new RegExp(re.source, re.flags).test(this.text(i)))) }
    if (by === 'size') { const out = []; let cur = []; for (const i of all) { cur.push(i); if (cur.length > 1 && this.extract(cur).length > mb * 1048576) { cur.pop(); out.push(cur); cur = [i] } } out.push(cur); return out }
    throw new Error('Unknown split mode')
  }
  split(dir, opt) { const b = path.parse(this.name).name; return this.splitPlan(opt).filter(p => p.length).map((p, i) => { const f = uniquePath(path.join(dir, `${b}-${String(i + 1).padStart(2, '0')}.pdf`)); fs.writeFileSync(f, this.extract(p)); return f }) }
  crop(pages, [l, t, r, b]) { return this.mutate('Crop pages', () => { for (const i of this.pages(pages)) { const p = this.page(i), B = p.getBounds(), box = [B[0] + l, B[1] + t, B[2] - r, B[3] - b]; if (box[2] - box[0] < 10 || box[3] - box[1] < 10) throw new Error('Crop margins are larger than the page'); p.getObject().put('CropBox', mupdf.Rect.transform(box, M.invert(p.getTransform()))) } }) }
  splitHalf(horizontal) {
    return this.mutate('Split pages in half', () => {
      const n = this.doc.countPages(); this.doc.rearrangePages(this.expandDuplicates(this.pages().flatMap(i => [i, i]))); this.dropPages()
      for (let i = 0; i < n * 2; i++) { const p = this.page(i), b = p.getBounds(), h = [...b], second = i % 2; if (horizontal) h[second ? 1 : 3] = (b[1] + b[3]) / 2; else h[second ? 0 : 2] = (b[0] + b[2]) / 2; p.getObject().put('CropBox', mupdf.Rect.transform(h, M.invert(p.getTransform()))) }
    })
  }
  transform(page, m) { // m works in top-left page coordinates
    const t = page.getTransform()
    C.writeContents(this.doc, page, `q ${C.mat(M.concat(M.concat(t, m), M.invert(t)))} cm\n${C.readContents(page)}\nQ\n`)
  }
  flip(pages, vertical) { return this.mutate('Flip pages', () => { for (const i of this.pages(pages)) { const p = this.page(i), b = p.getBounds(); this.transform(p, vertical ? [1, 0, 0, -1, 0, b[1] + b[3]] : [-1, 0, 0, 1, b[0] + b[2], 0]) } }) }
  deskew(pages) {
    return this.mutate('Straighten pages', () => {
      const out = []
      for (const i of this.pages(pages)) { const p = this.page(i), a = skewAngle(p); if (Math.abs(a) < 0.1) continue; const b = p.getBounds(), x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2, r = -a * Math.PI / 180; this.transform(p, M.concat(M.concat([1, 0, 0, 1, -x, -y], [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, x, y])); out.push({ page: i, angle: a }) }
      return out
    })
  }

  // ---- watermark, background, header/footer, numbering ----
  label(page, text, { x, y, size, color = '#888888', opacity = 1, angle = 0, font, bold, align = 'center', behind }) {
    const name = font ? (bold ? restyle(font, { bold }) : font) : builtinName({ bold }), cache = new Map(), c = hexColor(color)
    const g = [...text].map(ch => this.book.pick(name, ch.codePointAt(0), cache)).filter(Boolean), w = g.reduce((s, q) => s + q.width * size, 0)
    const a = angle * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a), k = align === 'center' ? w / 2 : align === 'right' ? w : 0
    let px = x - k * dx, py = y - k * dy, s = ''
    for (const q of g) { s += `/${C.addResource(this.doc, page, 'Font', q.face.ref())} ${C.num(size)} Tf ${C.mat([dx, dy, dy, -dx, px, py])} Tm <${q.hex}> Tj\n`; px += q.width * size * dx; py += q.width * size * dy }
    C.appendContent(this.doc, page, `${this.alpha(page, opacity)}BT ${C.rgb(c)} rg\n${s}ET`, { behind })
  }
  watermark({ pages, text, image, size = 60, color = '#ff0000', opacity = 0.2, angle = -45, behind = false, scale = 0.5, tile = false }) {
    return this.mutate('Add watermark', () => {
      const im = image && new mupdf.Image(image), ref = im && this.doc.addImage(im)
      for (const i of this.pages(pages)) {
        const p = this.page(i), b = p.getBounds(), W = b[2] - b[0], H = b[3] - b[1], spots = tile ? [1, 3, 5].flatMap(y => [1, 3].map(x => [b[0] + W * x / 4, b[1] + H * y / 6])) : [[b[0] + W / 2, b[1] + H / 2]]
        for (const [x, y] of spots) if (ref) { const w = W * scale * (tile ? 0.5 : 1), h = w * im.getHeight() / im.getWidth(); this.drawImage(p, [x - w / 2, y - h / 2, x + w / 2, y + h / 2], ref, opacity, angle, behind) } else this.label(p, text, { x, y: y + size * 0.35, size: tile ? size / 2 : size, color, opacity, angle, behind, bold: true })
      }
    })
  }
  background({ pages, color, image, opacity = 1 }) {
    return this.mutate('Add background', () => {
      const ref = image && this.doc.addImage(new mupdf.Image(image))
      for (const i of this.pages(pages)) { const p = this.page(i), b = p.getBounds(); ref ? this.drawImage(p, b, ref, opacity, 0, true) : C.appendContent(this.doc, p, `${this.alpha(p, opacity)}${C.rgb(hexColor(color))} rg ${C.mat([b[0], b[1], b[2] - b[0], b[3] - b[1]])} re f`, { behind: true }) }
    })
  }
  // slots: { tl, tc, tr, bl, bc, br } with {page} {pages} {date} {file} {bates}
  headerFooter({ pages, slots, size = 10, color = '#333333', margin = 28, start = 1, bates = {}, font }) {
    return this.mutate('Add header and footer', () => {
      const list = this.pages(pages)
      list.forEach((i, k) => {
        const p = this.page(i), b = p.getBounds()
        const v = { page: k + start, pages: list.length + start - 1, date: new Date().toLocaleDateString(), file: this.name, bates: (bates.prefix || '') + String((bates.start ?? 1) + k).padStart(bates.digits || 6, '0') + (bates.suffix || '') }
        for (const [s, t] of Object.entries(slots)) if (t) this.label(p, t.replace(/\{(\w+)\}/g, (m, key) => v[key] ?? m), { size, color, font, align: { l: 'left', c: 'center', r: 'right' }[s[1]], x: s[1] === 'l' ? b[0] + margin : s[1] === 'r' ? b[2] - margin : (b[0] + b[2]) / 2, y: s[0] === 't' ? b[1] + margin + size * 0.3 : b[3] - margin + size * 0.4 })
      })
      return list.length
    })
  }
  overlay(data, { behind = false, repeat = true } = {}) {
    return this.mutate('Overlay PDF', () => { const src = openPdf(data).doc, map = this.doc.newGraftMap(), n = src.countPages(), forms = []; for (const i of this.pages()) { if (i >= n && !repeat) break; const k = i % n, f = forms[k] ||= pageForm(this.doc, map, src, k), p = this.page(i), b = p.getBounds(); C.appendContent(this.doc, p, `${C.mat([(b[2] - b[0]) / f.w, 0, 0, (b[3] - b[1]) / f.h, b[0], b[1]])} cm /${C.addResource(this.doc, p, 'XObject', f.ref)} Do`, { behind }) } })
  }

  // ---- document ----
  setOutline(items) { return this.mutate('Edit bookmarks', () => setOutline(this.doc, items)) }
  autoOutline() {
    const lines = []
    for (const i of this.pages()) for (const b of this.blocks(i)) lines.push({ page: i, size: b.size, bold: b.runs[0].bold, text: b.text.replace(/\s+/g, ' ').trim(), len: b.text.length })
    const weight = new Map(); lines.forEach(l => { const k = Math.round(l.size); weight.set(k, (weight.get(k) || 0) + l.len) })
    const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] || 12
    const heads = lines.filter(l => l.len < 120 && /\p{L}/u.test(l.text) && (l.size > body * 1.15 || (l.bold && l.size >= body && l.len < 80)))
    const sizes = [...new Set(heads.map(h => Math.round(h.size)))].sort((a, b) => b - a).slice(0, 3), root = [], stack = []
    for (const h of heads) { const lv = Math.max(0, sizes.indexOf(Math.round(h.size)) < 0 ? 2 : sizes.indexOf(Math.round(h.size))), o = { title: h.text, page: h.page, open: true, down: [] }; while (stack.length && stack.at(-1).lv >= lv) stack.pop(); (stack.at(-1)?.o.down || root).push(o); stack.push({ lv, o }) }
    this.setOutline(root); return heads.length
  }
  setMeta(meta) { return this.mutate('Edit properties', () => { for (const [k, v] of Object.entries(meta)) this.doc.setMetaData('info:' + k, v); this.doc.getTrailer().get('Root').delete('Metadata') }) }
  attachments() { return Object.entries(this.doc.getEmbeddedFiles()).map(([key, f]) => ({ key, name: f.get('UF').isString() ? f.get('UF').asString() : key })) }
  attach(name, data) { return this.mutate('Attach file', () => { let k = name; for (let i = 2; this.doc.getEmbeddedFiles()[k]; i++) k = `${i} ${name}`; this.doc.insertEmbeddedFile(k, this.doc.addEmbeddedFile(name, 'application/octet-stream', data, new Date(), new Date(), true)) }) }
  detach(key) { return this.mutate('Remove attachment', () => this.doc.deleteEmbeddedFile(key)) }
  attachment(key) { return bytes(this.doc.getEmbeddedFileContents(this.doc.getEmbeddedFiles()[key])) }
  setLayer(i, on) { this.doc.setLayerVisible(i, on) }

  grayscale() {
    return this.mutate('Convert to grayscale', () => {
      for (const x of this.allImages()) this.swapImage(x, p => p.getNumberOfComponents() - (p.getAlpha() ? 1 : 0) > 1 ? p.convertToColorSpace(Gray) : null)
      const seen = new Set(), forms = res => res.get('XObject').forEach(x => { if (!x.isIndirect() || seen.has(x.asIndirect()) || x.get('Subtype').asName() !== 'Form') return; seen.add(x.asIndirect()); x.writeStream(Buffer.from(C.grayContent(Buffer.from(x.readStream().asUint8Array()).toString('latin1')), 'latin1')); forms(x.get('Resources')) })
      for (const i of this.pages()) { const p = this.page(i); C.writeContents(this.doc, p, C.grayContent(C.readContents(p))); forms(p.getObject().getInheritable('Resources')) }
    })
  }
  swapImage(x, fn, quality) { // replace the pixels of an image in place, keeping its transparency mask
    if (x.get('ImageMask').isBoolean() && x.get('ImageMask').asBoolean()) return false
    let pix; try { pix = this.doc.loadImage(x).toPixmap() } catch { return false } // unsupported codec: leave it alone
    const res = fn(pix); if (!res) return false
    const ref = this.doc.addImage(new mupdf.Image(quality ? res.asJPEG(quality) : res))
    if (quality && ref.readRawStream().getLength() >= x.readRawStream().getLength()) return false
    for (const k of ['Filter', 'DecodeParms', 'ColorSpace', 'BitsPerComponent', 'Width', 'Height', 'Decode']) { const v = ref.get(k); v.isNull() ? x.delete(k) : x.put(k, v) }
    x.writeRawStream(ref.readRawStream()); return true
  }
  compress({ dpi = 150, quality = 70 } = {}) {
    return this.mutate('Compress images', () => {
      const biggest = new Map() // largest size each image is shown at, in points
      for (const i of this.pages()) for (const im of C.listImages(this.page(i))) { const k = im.ref.asIndirect(); biggest.set(k, Math.max(biggest.get(k) || 0, Math.hypot(im.ctm[0], im.ctm[1]))) }
      let n = 0
      for (const x of this.allImages()) {
        if (x.get('BitsPerComponent').isNumber() && x.get('BitsPerComponent').asNumber() === 1) continue
        const pts = biggest.get(x.asIndirect())
        if (this.swapImage(x, p => {
          if (p.getWidth() * p.getHeight() < 64 * 64) return null
          if (p.getAlpha() || !(p.getColorSpace()?.isRGB() || p.getColorSpace()?.isGray())) p = p.convertToColorSpace(RGB, false)
          const z = pts ? Math.min(1, (pts / 72 * dpi) / p.getWidth()) : 1; if (z > 0.9) return p
          const w = Math.max(1, Math.round(p.getWidth() * z)), h = Math.max(1, Math.round(p.getHeight() * z))
          const out = new mupdf.Pixmap(p.getColorSpace(), [0, 0, w, h], false); out.clear(255)
          const dev = new mupdf.DrawDevice(M.identity, out); dev.fillImage(new mupdf.Image(p), [w, 0, 0, h, 0, 0], 1); dev.close(); return out
        }, quality)) n++
      }
      return n
    })
  }

  // ---- OCR ----  words: [{ text, bbox: [x0,y0,x1,y1] in page points, line }]
  applyOcr(i, words, { editable, bg } = {}) {
    return this.mutate('Recognise text', () => {
      const page = this.page(i), inv = M.invert(page.getTransform()), font = new mupdf.Font('Helvetica'), F = this.book.fromFile(font, 'similar'), cache = new Map(), covers = []
      let s = ''
      for (const w of words) {
        const g = [...w.text + ' '].map(ch => this.book.pick('Helvetica', ch.codePointAt(0), cache)).filter(Boolean), [x0, y0, x1, y1] = w.bbox
        const h = (w.line ? w.line[3] - w.line[1] : y1 - y0), size = Math.max(4, h * (editable ? 0.92 : 1)), ww = g.slice(0, -1).reduce((a, q) => a + q.width, 0) * size
        if (!ww) continue
        const hs = editable ? Math.min(1.15, Math.max(0.8, (x1 - x0) / ww)) : (x1 - x0) / ww
        if (editable) covers.push(`${C.rgb(w.bg || bg || [1, 1, 1])} rg ${C.mat([x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2])} re f`)
        let px = x0; const base = (w.base ?? y1 - (y1 - y0) * 0.2)
        for (const q of g) { s += `/${C.addResource(this.doc, page, 'Font', q.face.ref())} ${C.num(size)} Tf ${C.mat(M.concat([hs, 0, 0, -1, px, base], inv))} Tm <${q.hex}> Tj\n`; px += q.width * size * hs }
      }
      if (covers.length) C.appendContent(this.doc, page, covers.join('\n'))
      if (s) C.appendContent(this.doc, page, `BT ${editable ? '0 Tr 0 g' : '3 Tr'}\n${s}ET`, { flip: false })
      void F
    })
  }
}

export const safeUri = u => { if (/^(https?|mailto|tel):/i.test(u)) return u; if (/^[^\s@]+@[^\s@]+\.\w+$/.test(u)) return 'mailto:' + u; if (/^[a-z][\w+.-]*:/i.test(u)) throw new Error('Only web, e-mail and phone links are supported'); return 'https://' + u }

export function parseRanges(s, count) { // "1-3, 5, 8-" -> one list of page indexes per part
  const out = String(s).split(/[,;]/).map(x => x.trim()).filter(Boolean).map(part => {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part); if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" is not a page range`)
    const a = +(m[1] || 1), b = m[2] ? +(m[3] || count) : a
    if (a < 1 || b > count || a > b) throw new Error(`Pages ${part} do not exist (1-${count})`)
    return Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i)
  })
  if (!out.length) throw new Error('Enter a page range such as 1-3, 5')
  return out
}
export function uniquePath(p) { const { dir, name, ext } = path.parse(p); for (let i = 1, q = p; ; q = path.join(dir, `${name} (${++i})${ext}`)) if (!fs.existsSync(q)) return q }

// Skew = the shear that makes horizontal ink rows sharpest. Returns degrees clockwise, limited to ±7.
export function skewAngle(page) {
  const b = page.getBounds(), z = 600 / (b[2] - b[0]), pix = page.toPixmap(M.scale(z, z), Gray, false), w = pix.getWidth(), h = pix.getHeight(), px = pix.getPixels(), st = pix.getStride(), pts = []
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x += 2) if (px[y * st + x] < 128) pts.push(x - w / 2, y)
  if (pts.length < 400) return 0
  const score = deg => { const t = Math.tan(deg * Math.PI / 180), rows = new Float64Array(h + 200); for (let i = 0; i < pts.length; i += 2) rows[Math.max(0, Math.min(h + 199, Math.round(pts[i + 1] - pts[i] * t) + 100))]++; let s = 0; for (const v of rows) s += v * v; return s }
  let best = 0, top = score(0) * 1.02 // needs a clear win over "already straight"
  for (const [range, step] of [[7, 0.5], [0.5, 0.1]]) { const c = best; for (let d = c - range; d <= c + range + 1e-9; d += step) { const s = score(d); if (s > top) { top = s; best = d } } }
  return Math.round(best * 100) / 100
}

// Font analysis: which characters can a PDF font actually draw, and what is the closest font for the rest.
import * as mupdf from 'mupdf'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const I = mupdf.Matrix.identity
// Looking something up inside a missing object should give "missing", not a crash.
const Null = mupdf.PDFObject.Null
Null.get = Null.getInheritable = () => Null
Null.forEach = () => {}
export const stripPrefix = n => n.replace(/^[A-Z]{6}\+/, '')
export const hex = (n, len) => n.toString(16).padStart(len, '0')
const isSpace = u => u === 32 || u === 0xa0

// ---------- fonts already inside the PDF ----------

// Draw every code of a font on a scratch page and read back what MuPDF made of it. That handles every
// encoding (WinAnsi, Differences, ToUnicode, Identity-H, Type3) without reimplementing any of them.
export function probeFont(fontObj) {
  const type0 = fontObj.get('Subtype').asName() === 'Type0'
  const enc = fontObj.get('Encoding')
  if (type0 && !(enc.isName() && enc.asName() === 'Identity-H')) return null // vertical / legacy CJK CMaps
  const codes = type0 ? cidCodes(fontObj) : Array.from({ length: 256 }, (_, i) => i)
  if (!codes.length) return null
  const type3 = fontObj.get('Subtype').asName() === 'Type3'
  const fm = type3 ? fontObj.get('FontMatrix').asJS() : null
  const len = type0 ? 4 : 2

  const scratch = new mupdf.PDFDocument()
  const res = { Font: { F: scratch.graftObject(fontObj) } }
  const COLS = 64, CELL = 16
  const rows = Math.ceil(codes.length / COLS)
  const w = COLS * CELL, h = rows * CELL
  let content = `BT /F ${CELL * 0.6} Tf\n`
  codes.forEach((c, i) => {
    content += `1 0 0 1 ${(i % COLS) * CELL + 3} ${h - Math.floor(i / COLS) * CELL - 11} Tm <${hex(c, len)}> Tj\n`
  })
  scratch.insertPage(-1, scratch.addPage([0, 0, w, h], 0, res, content + 'ET'))
  const page = scratch.loadPage(0)
  const pix = page.toPixmap(I, mupdf.ColorSpace.DeviceGray, false)
  const px = pix.getPixels(), stride = pix.getStride()
  const inked = i => {
    const x0 = (i % COLS) * CELL, y0 = Math.floor(i / COLS) * CELL
    for (let y = y0; y < y0 + CELL; y++) for (let x = x0; x < x0 + CELL; x++) if (px[y * stride + x] < 250) return true
    return false
  }
  const glyphs = new Map()
  let last = -1
  const seen = new Map()
  const walker = {
    showGlyph(font, trm, gid, uni) {
      const col = Math.round((trm[4] - 3) / CELL), row = Math.round((h - 11 - trm[5]) / CELL) // trm is y-up
      const i = row * COLS + col
      if (gid < 0) { seen.delete(last); return } // second half of a ligature: not usable for a single character
      last = i
      seen.set(i, { gid, uni })
    }
  }
  const dev = new mupdf.Device({ fillText: t => t.walk(walker) })
  page.runPageContents(dev, I)
  dev.close()
  const widths = fontWidths(fontObj, type0, type3 ? fm[0] : 0.001)
  for (const [i, { gid, uni }] of seen) {
    const code = codes[i]
    if (code === undefined || uni <= 0 || uni === 0xfffd || glyphs.has(uni)) continue
    if (gid === 0 && !type3 && !isSpace(uni)) continue
    if (!isSpace(uni) && !inked(i)) continue // blanked out by subsetting
    const width = widths(code)
    if (width === undefined) continue
    glyphs.set(uni, { code, gid, width, hex: hex(code, len) })
  }
  return glyphs
}

// ponytail: only the simple bfchar/bfrange forms every producer emits; without ToUnicode we try all glyph ids
function cidCodes(fontObj) {
  const tu = fontObj.get('ToUnicode')
  if (!tu.isStream()) return Array.from({ length: 4096 }, (_, i) => i)
  const s = tu.readStream().asString(), out = new Set()
  for (const [, body] of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, c] of body.matchAll(/<([0-9a-fA-F]+)>\s*<[0-9a-fA-F\s]*>/g)) out.add(parseInt(c, 16))
  for (const [, body] of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const [, a, b] of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<[0-9a-fA-F\s]*>|\[[^\]]*\])/g))
      for (let c = parseInt(a, 16), e = Math.min(parseInt(b, 16), 65535); c <= e; c++) out.add(c)
  return [...out]
}

function fontWidths(f, type0, unit) {
  if (type0) {
    const d = f.get('DescendantFonts').get(0), w = new Map()
    const dw = d.get('DW').isNull() ? 1000 : d.get('DW').asNumber()
    const arr = d.get('W')
    for (let i = 0; i + 1 < arr.length;) {
      const first = arr.get(i).asNumber(), next = arr.get(i + 1)
      if (next.isArray()) { for (let k = 0; k < next.length; k++) w.set(first + k, next.get(k).asNumber()); i += 2 }
      else { const v = arr.get(i + 2).asNumber(); for (let c = first; c <= next.asNumber(); c++) w.set(c, v); i += 3 }
    }
    return c => (w.get(c) ?? dw) * unit
  }
  const first = f.get('FirstChar'), arr = f.get('Widths')
  if (!arr.isArray()) { // un-embedded base 14 font
    let std; try { std = new mupdf.Font(stripPrefix(f.get('BaseFont').asName())) } catch { return () => undefined }
    const e = scratchAdvance(std)
    return c => e(c)
  }
  return c => { const v = arr.get(c - first.asNumber()); return v.isNumber() && v.asNumber() > 0 ? v.asNumber() * unit : undefined }
}
const scratchAdvance = font => c => { const g = font.encodeCharacter(c); return g > 0 || c === 32 ? font.advanceGlyph(g) : undefined }

export const fontName = obj => {
  const b = obj.get('BaseFont')
  if (b.isName()) return b.asName()
  const d = obj.get('FontDescriptor').get('FontName')
  return d.isName() ? d.asName() : obj.get('Name').isName() ? obj.get('Name').asName() : 'Type3'
}

// ---------- fonts installed on this computer ----------

const FONT_DIRS = {
  darwin: ['/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library/Fonts')],
  win32: [path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'), path.join(process.env.LOCALAPPDATA || '', 'Microsoft\\Windows\\Fonts')]
}[process.platform] || ['/usr/share/fonts', '/usr/local/share/fonts', path.join(os.homedir(), '.fonts')]

export const norm = s => stripPrefix(s).toLowerCase().replace(/psmt|ps(?=-|,|$)|mt(?=-|,|$)|[^a-z0-9]/g, '').replace(/regular$|roman$|(?<=.)book$/, '')
let sysIndex
export function systemFonts() {
  if (sysIndex) return sysIndex
  sysIndex = new Map()
  const walk = dir => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of list) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ttf|otf|ttc|otc)$/i.test(e.name)) try { readNames(p) } catch { /* unreadable font: ignore */ }
    }
  }
  FONT_DIRS.forEach(walk)
  return sysIndex
}

function readNames(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const rd = (pos, n) => { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, pos); return b }
    const head = rd(0, 12)
    const offs = head.toString('latin1', 0, 4) === 'ttcf'
      ? (n => { const b = rd(12, n * 4); return Array.from({ length: n }, (_, i) => b.readUInt32BE(i * 4)) })(Math.min(head.readUInt32BE(8), 64))
      : [0]
    offs.forEach((off, sub) => {
      const n = rd(off, 12).readUInt16BE(4), dir = rd(off + 12, n * 16)
      let name, variable = false
      for (let i = 0; i < n; i++) {
        const tag = dir.toString('latin1', i * 16, i * 16 + 4)
        if (tag === 'name') name = rd(dir.readUInt32BE(i * 16 + 8), Math.min(dir.readUInt32BE(i * 16 + 12), 1 << 18))
        if (tag === 'fvar') variable = true
      }
      if (!name) return
      const got = {}
      for (let i = 0, c = name.readUInt16BE(2), so = name.readUInt16BE(4); i < c; i++) {
        const r = 6 + i * 12, pid = name.readUInt16BE(r), lang = name.readUInt16BE(r + 4), id = name.readUInt16BE(r + 6)
        if (![1, 2, 4, 6].includes(id) || !((pid === 3 && lang === 0x409) || (pid === 1 && lang === 0))) continue
        const s = name.subarray(so + name.readUInt16BE(r + 10), so + name.readUInt16BE(r + 10) + name.readUInt16BE(r + 8))
        got[id] = pid === 3 ? Buffer.from(s).swap16().toString('utf16le') : s.toString('latin1')
      }
      const rec = { file, sub, family: got[1] || '', style: got[2] || 'Regular', name: got[6] || got[4] || '', variable }
      if (!rec.name || rec.family.startsWith('.')) return
      for (const k of [got[6], got[4], `${got[1]}${got[2]}`]) if (k && !sysIndex.has(norm(k))) sysIndex.set(norm(k), rec)
    })
  } finally { fs.closeSync(fd) }
}

const loaded = new Map()
export function loadSystemFont(name) {
  const key = norm(name)
  if (loaded.has(key)) return loaded.get(key)
  const rec = systemFonts().get(key)
  let font = null
  if (rec) try { font = new mupdf.Font(rec.name, fs.readFileSync(rec.file), rec.sub) } catch { font = null }
  loaded.set(key, font)
  return font
}

export const traits = name => ({
  bold: /bold|black|heavy|semibold|demi/i.test(name),
  italic: /italic|oblique/i.test(name),
  mono: /mono|courier|consol|menlo|code/i.test(name),
  serif: /times|serif|roman|georgia|garamond|palatino|book|cambria|minion|baskerville|caslon|didot|bodoni|cmr|charter/i.test(name) && !/sans/i.test(name)
})

// Same family, different weight/slant. Falls back to the original name if the machine has no such face.
export function restyle(name, { bold, italic }) {
  const base = stripPrefix(name).replace(/PSMT|PS(?=-|,|$)|MT(?=-|,|$)/g, '').replace(/[-, ]?(bold|italic|oblique|regular|-roman)+$/gi, '')
  const t = [bold && 'Bold', italic && 'Italic'].filter(Boolean).join('') || ''
  for (const cand of [base + '-' + t, base + '-' + t.replace('Italic', 'Oblique'), base]) if ((t === '' || cand !== base) && systemFonts().has(norm(cand))) return systemFonts().get(norm(cand)).name
  const f = traits(name)
  return builtinName({ ...f, bold, italic })
}
export function builtinName({ bold, italic, mono, serif }) {
  if (serif && !mono) return 'Times-' + (bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Roman')
  return (mono ? 'Courier' : 'Helvetica') + (bold || italic ? '-' + (bold ? 'Bold' : '') + (italic ? 'Oblique' : '') : '')
}
const builtins = new Map()
function builtin(name) { if (!builtins.has(name)) { let f = null; try { f = new mupdf.Font(name) } catch { /* not built in */ } builtins.set(name, f) } return builtins.get(name) }

// ---------- choosing a font per character ----------

export class FontBook {
  constructor(doc) { this.doc = doc; this.probed = new Map(); this.added = new Map(); this.inDoc = null }

  // every font dictionary in the file, grouped by name without subset prefix
  collect() {
    if (this.inDoc) return this.inDoc
    this.inDoc = new Map()
    const seen = new Set()
    const visit = res => {
      if (!res.isDictionary()) return
      const key = res.isIndirect() ? res.asIndirect() : 0
      if (key) { if (seen.has(key)) return; seen.add(key) }
      res.get('Font').forEach(f => {
        if (!f.isIndirect() || seen.has(f.asIndirect())) return
        seen.add(f.asIndirect())
        const n = fontName(f)
        const l = this.inDoc.get(stripPrefix(n)) || this.inDoc.set(stripPrefix(n), []).get(stripPrefix(n))
        l.push({ ref: f, full: n })
      })
      res.get('XObject').forEach(x => { if (x.isIndirect() && !seen.has(x.asIndirect()) && x.get('Subtype').isName() && x.get('Subtype').asName() === 'Form') { seen.add(x.asIndirect()); visit(x.get('Resources')) } })
    }
    for (let i = 0, n = this.doc.countPages(); i < n; i++) visit(this.doc.findPage(i).getInheritable('Resources'))
    return this.inDoc
  }
  reset() { this.probed.clear(); this.added.clear(); this.inDoc = null }

  glyphs(ref) {
    const id = ref.asIndirect()
    if (!this.probed.has(id)) { let g = null; try { g = probeFont(ref) } catch { /* broken font: fall through to a system font */ } this.probed.set(id, g) }
    return this.probed.get(id)
  }

  fromFile(font, label) {
    return {
      source: label,
      encode: u => {
        const gid = font.encodeCharacter(u)
        if (gid <= 0) return null
        return { gid, width: font.advanceGlyph(gid), hex: hex(gid, 4) }
      },
      ref: () => { if (!this.added.has(font)) this.added.set(font, this.doc.addFont(font)); return this.added.get(font) }
    }
  }

  // Ordered candidates: the exact font, other subsets of it, the installed original, then look-alikes.
  faces(name) {
    const base = stripPrefix(name), out = []
    const inDoc = [...(this.collect().get(base) || [])].sort((a, b) => (b.full === name) - (a.full === name))
    for (const { ref } of inDoc) {
      const g = this.glyphs(ref)
      if (g) out.push({ source: 'embedded', encode: u => g.get(u) || null, ref: () => ref })
    }
    const sys = loadSystemFont(base)
    if (sys) out.push(this.fromFile(sys, 'installed'))
    const b = builtin(base) || builtin(builtinName(traits(base)))
    out.push(this.fromFile(b, 'similar'))
    for (const n of ['ArialMT', 'ArialUnicodeMS', 'SegoeUI', 'SegoeUISymbol', 'AppleSymbols', 'MicrosoftYaHei', 'MalgunGothic', 'Meiryo', 'NotoSans']) { const f = LAZY(() => loadSystemFont(n)); out.push({ source: 'similar', lazy: f, book: this }) }
    return out
  }

  // -> { ref, hex, width, source } for one character
  pick(name, u, cache) {
    let faces = cache.get(name)
    if (!faces) cache.set(name, faces = this.faces(name))
    for (let i = 0; i < faces.length; i++) {
      let f = faces[i]
      if (f.lazy) { const font = f.lazy(); if (!font) continue; f = faces[i] = this.fromFile(font, 'similar') }
      const g = f.encode(u) || (u === 0xa0 ? f.encode(32) : null)
      if (g) return { face: f, ...g, source: f.source }
    }
    return null
  }
}
const LAZY = fn => { let v, done; return () => done ? v : (done = true, v = fn()) }

// ---------- the embedded font as a web font, so the on-screen editor types in it too ----------

const pad4 = b => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)])
function cmapTable(map) {
  const e = [...map].filter(([u]) => u > 0).sort((a, b) => a[0] - b[0])
  const b = Buffer.alloc(12 + 16 + e.length * 12)
  b.writeUInt16BE(1, 2); b.writeUInt16BE(3, 4); b.writeUInt16BE(10, 6); b.writeUInt32BE(12, 8)
  b.writeUInt16BE(12, 12); b.writeUInt32BE(16 + e.length * 12, 16); b.writeUInt32BE(e.length, 24)
  e.forEach(([u, g], i) => { const o = 28 + i * 12; b.writeUInt32BE(u, o); b.writeUInt32BE(u, o + 4); b.writeUInt32BE(g, o + 8) })
  return b
}
const nameTable = () => { const s = Buffer.from([0, 80, 0, 68, 0, 70]), ids = [1, 2, 4, 6], b = Buffer.alloc(6 + 48); b.writeUInt16BE(4, 2); b.writeUInt16BE(54, 4); ids.forEach((id, i) => { const o = 6 + i * 12; b.writeUInt16BE(3, o); b.writeUInt16BE(1, o + 2); b.writeUInt16BE(0x409, o + 4); b.writeUInt16BE(id, o + 6); b.writeUInt16BE(6, o + 8) }); return Buffer.concat([b, s]) }
const postTable = () => { const b = Buffer.alloc(32); b.writeUInt32BE(0x30000); return b }
function os2Table(asc, desc) {
  const b = Buffer.alloc(96); b.writeUInt16BE(4); b.writeInt16BE(500, 2); b.writeUInt16BE(400, 4); b.writeUInt16BE(5, 6)
  b.write('NONE', 58, 'latin1'); b.writeUInt16BE(0x40, 62); b.writeUInt16BE(32, 64); b.writeUInt16BE(0xffff, 66)
  b.writeInt16BE(asc, 68); b.writeInt16BE(desc, 70); b.writeUInt16BE(Math.max(asc, 0), 74); b.writeUInt16BE(Math.max(-desc, 0), 76)
  return b
}
function sfnt(flavor, tables) {
  const tags = Object.keys(tables).sort(), n = tags.length
  const pw = 2 ** Math.floor(Math.log2(n)), head = Buffer.alloc(12 + 16 * n)
  head.writeUInt32BE(flavor); head.writeUInt16BE(n, 4); head.writeUInt16BE(pw * 16, 6); head.writeUInt16BE(Math.log2(pw), 8); head.writeUInt16BE((n - pw) * 16, 10)
  let off = head.length; const parts = [head]
  tags.forEach((t, i) => {
    const d = pad4(tables[t]); let sum = 0
    for (let k = 0; k < d.length; k += 4) sum = (sum + d.readUInt32BE(k)) >>> 0
    const o = 12 + i * 16; head.write(t, o, 'latin1'); head.writeUInt32BE(sum, o + 4); head.writeUInt32BE(off, o + 8); head.writeUInt32BE(tables[t].length, o + 12)
    parts.push(d); off += d.length
  })
  return Buffer.concat(parts)
}

export function webFont(ref, glyphs) {
  const type0 = ref.get('Subtype').asName() === 'Type0'
  const d = (type0 ? ref.get('DescendantFonts').get(0) : ref).get('FontDescriptor')
  const map = new Map([...glyphs].map(([u, g]) => [u, g.gid]))
  if (d.get('FontFile2').isStream()) {
    const src = Buffer.from(d.get('FontFile2').readStream().asUint8Array()), t = {}
    for (let i = 0, n = src.readUInt16BE(4); i < n; i++) {
      const o = 12 + i * 16, tag = src.toString('latin1', o, o + 4)
      if (['glyf', 'loca', 'head', 'hhea', 'hmtx', 'maxp', 'cvt ', 'fpgm', 'prep'].includes(tag)) t[tag] = src.subarray(src.readUInt32BE(o + 8), src.readUInt32BE(o + 8) + src.readUInt32BE(o + 12))
    }
    if (!t.glyf || !t.hhea) return null
    return sfnt(0x10000, { ...t, cmap: cmapTable(map), name: nameTable(), post: postTable(), 'OS/2': os2Table(t.hhea.readInt16BE(4), t.hhea.readInt16BE(6)) })
  }
  const f3 = d.get('FontFile3')
  if (!f3.isStream()) return null
  const cff = Buffer.from(f3.readStream().asUint8Array())
  if (cff.toString('latin1', 0, 4) === 'OTTO') return cff
  // bare CFF: count glyphs from the CharStrings INDEX, then synthesise the sfnt tables around it
  const index = o => { const n = cff.readUInt16BE(o); if (!n) return { n, end: o + 2 }; const s = cff[o + 2], at = i => cff.readUIntBE(o + 3 + i * s, s); return { n, start: i => o + 2 + (n + 1) * s + at(i), end: o + 2 + (n + 1) * s + at(n) } }
  const top = index(index(cff[2]).end)
  let cs = 0
  for (let p = top.start(0), e = top.start(1), st = []; p < e;) {
    const b = cff[p++]
    if (b >= 32 && b <= 246) st.push(b - 139)
    else if (b >= 247 && b <= 250) st.push((b - 247) * 256 + cff[p++] + 108)
    else if (b >= 251 && b <= 254) st.push(-(b - 251) * 256 - cff[p++] - 108)
    else if (b === 28) { st.push(cff.readInt16BE(p)); p += 2 }
    else if (b === 29) { st.push(cff.readInt32BE(p)); p += 4 }
    else if (b === 30) { while ((cff[p] & 15) !== 15 && cff[p] >> 4 !== 15) p++; p++; st.push(0) }
    else { if (b === 12) p++; else if (b === 17) cs = st.at(-1); st = [] }
  }
  const n = index(cs).n
  const asc = Math.round(d.get('Ascent').asNumber?.() || 800), desc = Math.round(d.get('Descent').asNumber?.() || -200)
  const head = Buffer.alloc(54); head.writeUInt32BE(0x10000); head.writeUInt32BE(0x5f0f3cf5, 12); head.writeUInt16BE(1000, 18); head.writeInt16BE(-200, 38); head.writeInt16BE(1000, 40); head.writeInt16BE(1000, 42); head.writeUInt16BE(8, 46); head.writeInt16BE(2, 48)
  const hhea = Buffer.alloc(36); hhea.writeUInt32BE(0x10000); hhea.writeInt16BE(asc, 4); hhea.writeInt16BE(desc, 6); hhea.writeUInt16BE(1000, 10); hhea.writeUInt16BE(n, 34)
  const hmtx = Buffer.alloc(n * 4); for (const g of glyphs.values()) if (g.gid < n) hmtx.writeUInt16BE(Math.max(0, Math.round(g.width * 1000)), g.gid * 4)
  const maxp = Buffer.alloc(6); maxp.writeUInt32BE(0x5000); maxp.writeUInt16BE(n, 4)
  return sfnt(0x4f54544f, { 'CFF ': cff, head, hhea, hmtx, maxp, cmap: cmapTable(map), name: nameTable(), post: postTable(), 'OS/2': os2Table(asc, desc) })
}

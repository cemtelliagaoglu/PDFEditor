// Page content streams: appending to them, and finding / moving / replacing the images they draw.
import * as mupdf from 'mupdf'
const M = mupdf.Matrix
export const num = n => (Math.abs(n) < 1e-5 ? 0 : +n.toFixed(5)).toString()
export const mat = m => m.map(num).join(' ')
export const rgb = c => (c || [0, 0, 0]).map(num).join(' ')

// A Resources dictionary that belongs to this page only, so adding to it cannot affect other pages.
export function ownResources(doc, page, kind) {
  const obj = page.getObject()
  const copy = src => { const d = doc.newDictionary(); if (src.isDictionary()) src.forEach((v, k) => d.put(k, v)); return d }
  if (!obj.get('PEOwn').isBoolean()) {
    const res = copy(obj.getInheritable('Resources'))
    obj.put('Resources', res)
    obj.put('PEOwn', true)
  }
  const res = obj.get('Resources')
  if (!res.get('PEOwn' + kind).isBoolean()) { res.put(kind, copy(res.get(kind))); res.put('PEOwn' + kind, true) }
  return res.get(kind)
}
export function addResource(doc, page, kind, ref) {
  const dict = ownResources(doc, page, kind)
  let name = null, i = 0
  if (ref.isIndirect?.()) dict.forEach((v, k) => { if (v.isIndirect() && v.asIndirect() === ref.asIndirect()) name = k })
  if (name) return name
  while (!dict.get(name = 'PE' + i).isNull()) i++
  dict.put(name, ref)
  return name
}

export function readContents(page) {
  const c = page.getObject().get('Contents')
  if (c.isArray()) { const out = []; c.forEach(s => { if (s.isStream()) out.push(Buffer.from(s.readStream().asUint8Array()).toString('latin1')) }); return out.join('\n') }
  return c.isStream() ? Buffer.from(c.readStream().asUint8Array()).toString('latin1') : ''
}
export function writeContents(doc, page, s) {
  page.getObject().put('Contents', doc.addStream(Buffer.from(s, 'latin1'), {}))
}
// code is in page (top-left origin, points) space when `flip` is on, otherwise raw PDF space
export function appendContent(doc, page, code, { flip = true, behind = false } = {}) {
  const body = `q ${flip ? mat(M.invert(page.getTransform())) + ' cm ' : ''}${code}\nQ\n`
  const old = readContents(page)
  // the q/Q pair guards against graphics state the original stream leaves behind
  writeContents(doc, page, behind ? body + old : `q\n${old}\nQ\n${body}`)
}

// Minimal content stream scanner: yields each operator with its operands and byte range.
export function* operators(s) {
  const n = s.length, ws = /[\s\0]/, delim = /[\s\0()<>[\]{}/%]/
  let i = 0, args = [], start = -1
  const str = () => { let d = 0; do { if (s[i] === '\\') i++; else if (s[i] === '(') d++; else if (s[i] === ')') d--; i++ } while (d && i < n) }
  while (i < n) {
    const c = s[i]
    if (ws.test(c)) { i++; continue }
    if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue }
    const b = i
    if (start < 0) start = i
    if (c === '(') str()
    else if (c === '<' && s[i + 1] !== '<') { i = s.indexOf('>', i) + 1 || n }
    else if (c === '[' || c === '<') {
      let d = 0
      do {
        if (s[i] === '(') { str(); continue }
        if (s[i] === '[') d++; else if (s[i] === ']') d--
        else if (s[i] === '<' && s[i + 1] === '<') { d++; i++ } else if (s[i] === '>' && s[i + 1] === '>') { d--; i++ }
        else if (s[i] === '<') i = s.indexOf('>', i)
        i++
      } while (d > 0 && i < n)
    } else { i++; while (i < n && !delim.test(s[i])) i++ }
    const tok = s.slice(b, i)
    if (/^[A-Za-z'"]/.test(tok) && !['true', 'false', 'null'].includes(tok)) {
      if (tok === 'BI') { // inline image: skip its binary data
        const id = s.indexOf('ID', i); const m = /[\s]EI(?=[\s\0]|$)/g; m.lastIndex = id + 3
        const e = m.exec(s); i = e ? e.index + 3 : n
      }
      yield { op: tok, args, start, end: i }
      args = []; start = -1
    } else args.push(tok)
  }
}

// Every image drawn directly by the page: { index, name, rect, ctm, start, end }
export function listImages(page, s = readContents(page)) {
  const xo = page.getObject().getInheritable('Resources').get('XObject'), out = []
  const pageM = page.getTransform()
  let ctm = M.identity; const stack = []
  for (const o of operators(s)) {
    if (o.op === 'q') stack.push(ctm)
    else if (o.op === 'Q') ctm = stack.pop() || M.identity
    else if (o.op === 'cm') ctm = M.concat(o.args.slice(-6).map(Number), ctm)
    else if (o.op === 'Do') {
      const name = o.args.at(-1).slice(1), x = xo.get(name)
      if (!x.isStream() || x.get('Subtype').asName() !== 'Image') continue
      const m = M.concat(ctm, pageM)
      out.push({ index: out.length, name, ctm, start: o.start, end: o.end, rect: mupdf.Rect.transform([0, 0, 1, 1], m), ref: x, w: x.get('Width').asNumber(), h: x.get('Height').asNumber() })
    }
  }
  return out
}

export function editImage(doc, page, index, { rect, imageRef, remove }) {
  const s = readContents(page), im = listImages(page, s)[index]
  if (!im) throw new Error('Image not found')
  let code = ''
  if (!remove) {
    const name = imageRef ? addResource(doc, page, 'XObject', imageRef) : im.name
    let pre = ''
    if (rect) { // map old page-space box onto the new one, expressed in the image's own CTM
      const [a, b, c, d] = im.rect, [x0, y0, x1, y1] = rect
      const sx = (x1 - x0) / (c - a), sy = (y1 - y0) / (d - b)
      const move = [sx, 0, 0, sy, x0 - a * sx, y0 - b * sy]
      const full = M.concat(im.ctm, page.getTransform())
      pre = mat(M.concat(M.concat(full, move), M.invert(full))) + ' cm '
    }
    code = `q ${pre}/${name} Do Q`
  }
  writeContents(doc, page, s.slice(0, im.start) + code + s.slice(im.end))
}

// Convert colour operators to DeviceGray. ponytail: shadings, patterns and spot colours keep their colour.
export function grayContent(s) {
  let out = '', at = 0
  const lum = a => a.length === 3 ? 0.299 * a[0] + 0.587 * a[1] + 0.114 * a[2] : 1 - Math.min(1, 0.299 * a[0] + 0.587 * a[1] + 0.114 * a[2] + a[3])
  for (const { op, args, start, end } of operators(s)) {
    const v = args.map(Number), fill = /^(rg|k|sc|scn)$/.test(op)
    if (!/^(rg|k|sc|scn|RG|K|SC|SCN)$/.test(op) || ![3, 4].includes(v.length) || v.some(isNaN)) continue
    out += s.slice(at, start) + num(lum(v)) + (fill ? ' g' : ' G'); at = end
  }
  return out + s.slice(at)
}

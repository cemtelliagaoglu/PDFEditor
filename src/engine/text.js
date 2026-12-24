// Text editing: read a page as styled paragraphs, take the old glyphs out, write new ones in the same font.
import * as mupdf from 'mupdf'
import { addResource, appendContent, num, mat, rgb } from './content.js'
import { fontName, stripPrefix, norm, traits, restyle, webFont, systemFonts } from './fonts.js'
const M = mupdf.Matrix
const median = a => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0
const same = (a, b) => a.font === b.font && Math.abs(a.size - b.size) < 0.05 && a.color.every((c, i) => Math.abs(c - b.color[i]) < 0.01)

export function readBlocks(page, doc) {
  const blocks = [], t3 = new Map()
  // MuPDF names Type3 fonts after their object number; turn that back into the real font name
  const nameOf = f => {
    const n = f.getName(), m = /^Type3 \((\d+) 0 R\)$/.exec(n)
    if (!m || !doc) return n
    if (!t3.has(n)) t3.set(n, fontName(doc.newIndirect(+m[1])))
    return t3.get(n)
  }
  let block, line
  page.toStructuredText('preserve-whitespace').walk({
    beginTextBlock(bbox) { block = { bbox, lines: [] } },
    beginLine(bbox, wmode, dir) { line = { bbox, wmode, dir, chars: [] } },
    onChar(c, origin, font, size, quad, color) { line.chars.push({ c, origin, font: nameOf(font), size, quad, color }) },
    endLine() { if (line.chars.some(x => x.c.trim()) && !line.wmode) block.lines.push(line) },
    endTextBlock() { if (block.lines.length) blocks.push(...split(block)) }
  })
  return blocks.map((b, index) => ({ index, ...describe(b) }))
}

// MuPDF groups by proximity only; a change of direction, or a big jump in size, starts a new paragraph for us.
// Pieces of one visual line (table cells, tabs) are separate blocks unless they are close together.
function split(b) {
  const out = []
  let prev
  for (const l of b.lines) {
    const size = l.chars[0].size
    const par = prev && l.dir[0] * prev.dir[0] + l.dir[1] * prev.dir[1] > 0.999
    const o = l.chars[0].origin, p = prev?.chars[0].origin
    const down = prev ? -(o[0] - p[0]) * l.dir[1] + (o[1] - p[1]) * l.dir[0] : 0
    const ok = par && Math.abs(size - prev.chars[0].size) < size * 0.2 && down > size * 0.5 && down < size * 2.2
    if (ok) out.at(-1).push(l); else out.push([l])
    prev = l
  }
  return out.map(lines => ({ lines }))
}

function describe({ lines }) {
  const dir = lines[0].dir, o0 = lines[0].chars[0].origin
  const along = p => (p[0] - o0[0]) * dir[0] + (p[1] - o0[1]) * dir[1]
  const down = p => -(p[0] - o0[0]) * dir[1] + (p[1] - o0[1]) * dir[0]
  const L = lines.map(l => {
    while (l.chars.length > 1 && !l.chars.at(-1).c.trim()) l.chars.pop()
    const last = l.chars.at(-1)
    return { x0: along(l.chars[0].origin), x1: along(last.quad.slice(2, 4)), y: down(l.chars[0].origin), chars: l.chars }
  })
  const x0 = Math.min(...L.map(l => l.x0)), x1 = Math.max(...L.map(l => l.x1)), width = x1 - x0
  const size = median(L.flatMap(l => l.chars.map(c => c.size)))
  const eq = f => L.every(l => Math.abs(f(l)) < size * 0.15)
  const body = L.slice(0, -1)
  let align = 'left'
  if (L.length > 1) {
    const left = eq(l => l.x0 - x0), right = eq(l => l.x1 - x1)
    if (!left && right) align = 'right'
    else if (!left && eq(l => (l.x0 + l.x1) / 2 - (x0 + x1) / 2)) align = 'center'
    else if (left && L.length > 2 && body.every(l => Math.abs(l.x1 - x1) < 1)) align = 'justify'
  }
  const runs = []
  const push = (c, st) => { const r = runs.at(-1); if (r && same(r, st)) r.text += c; else runs.push({ text: c, font: st.font, size: +st.size.toFixed(3), color: st.color }) }
  L.forEach((l, i) => {
    for (const c of l.chars) push(c.c, c)
    if (i === L.length - 1) return
    // soft wrap if the next line's first word would not have fitted here, otherwise a real line break
    const nx = L[i + 1], w = nx.chars.findIndex(c => !c.c.trim()), end = w < 0 ? nx.chars.at(-1) : nx.chars[w - 1]
    const word = along(end.quad.slice(2, 4)) - nx.x0
    push(l.x1 - l.x0 + size * 0.25 + word > width + 0.5 ? ' ' : '\n', l.chars.at(-1))
  })
  const quads = L.flatMap(l => l.chars.map(c => c.quad))
  const xs = quads.flatMap(q => [q[0], q[2], q[4], q[6]]), ys = quads.flatMap(q => [q[1], q[3], q[5], q[7]])
  // letter spacing: gap between one glyph's end and the next one's start
  const gaps = L.flatMap(l => l.chars.slice(1).map((c, i) => along(c.origin) - along(l.chars[i].quad.slice(2, 4))))
  const tc = median(gaps)
  return {
    bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    origin: [o0[0] + x0 * dir[0], o0[1] + x0 * dir[1]], dir, width, align, lines: L.length, size,
    leading: L.length > 1 ? median(L.slice(1).map((l, i) => l.y - L[i].y)) : size * 1.2,
    spacing: Math.abs(tc) > size * 0.01 ? tc : 0,
    runs: runs.map(r => ({ ...r, ...pickTraits(r.font) })),
    text: runs.map(r => r.text).join(''),
    quads: L.map(l => lineQuads(l.chars))
  }
}
const pickTraits = f => { const { bold, italic, serif, mono } = traits(f); return { bold, italic, serif, mono, family: stripPrefix(f) } }

// one thin strip through the middle of each line: covers its glyphs without touching the lines around it
function lineQuads(chars) {
  const a = chars[0].quad, b = chars.at(-1).quad, mix = (p, q, t) => p + (q - p) * t
  const L = t => [mix(a[0], a[4], t), mix(a[1], a[5], t)], R = t => [mix(b[2], b[6], t), mix(b[3], b[7], t)]
  return [...L(0.4), ...R(0.4), ...L(0.7), ...R(0.7)]
}

export function eraseQuads(page, quads) {
  for (const q of quads) {
    const a = page.createAnnotation('Redact')
    a.setQuadPoints([q])
    a.applyRedaction(0, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE)
  }
}

// Break styled runs into positioned lines.
export function layout(book, runs, { width, align = 'left', leading, spacing = 0, wrap = true }) {
  const cache = new Map(), missing = new Set(), sources = new Set()
  const glyphs = []
  for (const r of runs) for (const ch of r.text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')) {
    if (ch === '\n') { glyphs.push({ nl: true, r }); continue }
    let g = book.pick(r.font, ch.codePointAt(0), cache)
    if (!g) { missing.add(ch); g = book.pick(r.font, 63, cache) }
    if (!g) continue
    sources.add(g.source)
    glyphs.push({ ch, g, r, w: g.width * r.size + spacing })
  }
  const lines = [{ g: [] }]
  let lastSpace = -1, w = 0
  const start = () => { lastSpace = -1; w = 0 }
  for (const x of glyphs) {
    const cur = lines.at(-1)
    if (x.nl) { cur.hard = true; lines.push({ g: [] }); start(); continue }
    if (x.ch === ' ') lastSpace = cur.g.length
    cur.g.push(x); w += x.w
    if (wrap && w > width + 0.6 && x.ch !== ' ' && cur.g.length > 1) {
      const at = lastSpace >= 0 ? lastSpace + 1 : cur.g.length - 1
      const rest = cur.g.splice(at)
      if (lastSpace >= 0) while (cur.g.at(-1)?.ch === ' ') cur.g.pop()
      lines.push({ g: rest }); start(); w = rest.reduce((s, y) => s + y.w, 0)
    }
  }
  lines.at(-1).hard = true
  lines.forEach((l, i) => {
    l.w = l.g.reduce((s, x) => s + x.w, 0) - (l.g.length ? spacing : 0)
    l.x = align === 'right' ? width - l.w : align === 'center' ? (width - l.w) / 2 : 0
    l.y = i * leading
    const sp = l.g.filter(x => x.ch === ' ').length
    l.extra = align === 'justify' && !l.hard && sp ? (width - l.w) / sp : 0
  })
  return { lines, missing: [...missing], sources: [...sources] }
}

export function drawLines(doc, page, lines, { origin, dir = [1, 0], spacing = 0 }) {
  const inv = M.invert(page.getTransform()), [dx, dy] = dir
  let code = '', color = ''
  for (const l of lines) {
    let x = l.x
    for (let i = 0; i < l.g.length;) {
      const a = l.g[i]; let s = '', w = 0, j = i
      for (; j < l.g.length; j++) {
        const b = l.g[j]
        if (b.r !== a.r || b.g.face !== a.g.face) break
        s += b.g.hex; w += b.w
        if (l.extra && b.ch === ' ') { w += l.extra; j++; break }
      }
      const ox = origin[0] + x * dx - l.y * dy, oy = origin[1] + x * dy + l.y * dx
      const m = M.concat([dx, dy, dy, -dx, ox, oy], inv)
      const name = addResource(doc, page, 'Font', a.g.face.ref())
      const c = rgb(a.r.color)
      if (c !== color) { code += `${c} rg\n`; color = c }
      code += `/${name} ${num(a.r.size)} Tf ${num(spacing)} Tc ${mat(m)} Tm <${s}> Tj\n`
      x += w; i = j
    }
  }
  if (code) appendContent(doc, page, `BT 0 Tr\n${code}ET`, { flip: false })
}

// Swap one paragraph for new runs. `runs` may differ from the original in text, font, size and colour.
export function replaceBlock(doc, book, page, block, runs, opt = {}) {
  const [bx, by] = block.dir
  const pageW = page.getBounds()[2]
  const single = block.lines === 1 && !opt.width
  const room = bx > 0.99 ? pageW - block.origin[0] - 12 : 1e4
  const width = opt.width || (single ? Math.max(block.width, room) : block.width)
  const align = opt.align || block.align
  runs = runs.map(r => ({ ...r, font: styled(r) }))
  const scale = runs.length ? Math.max(...runs.map(r => r.size)) / Math.max(...block.runs.map(r => r.size)) : 1
  const leading = block.leading * scale
  const res = layout(book, runs, { width: single && align !== 'left' ? block.width : width, align, leading, spacing: block.spacing * scale, wrap: !(single && align !== 'left') })
  // layout before erasing: erasing may garbage-collect glyphs we still want to look at
  eraseQuads(page, block.quads)
  const [mx, my] = opt.move || [0, 0]
  drawLines(doc, page, res.lines, { origin: [block.origin[0] + mx, block.origin[1] + my], dir: [bx, by], spacing: block.spacing * scale })
  return { missing: res.missing, sources: res.sources }
}
// bold/italic toggled in the UI: look for the real bold/italic face of the same family
const styled = r => { const t = traits(r.font); return (r.bold ?? t.bold) === t.bold && (r.italic ?? t.italic) === t.italic ? r.font : restyle(r.font, r) }

export function addText(doc, book, page, { x, y, width, runs, align }) {
  runs = runs.map(r => ({ ...r, font: styled(r) }))
  const size = Math.max(...runs.map(r => r.size))
  const res = layout(book, runs, { width: width || page.getBounds()[2] - x - 12, align, leading: size * 1.2 })
  drawLines(doc, page, res.lines, { origin: [x, y + size * 0.93] })
  return { missing: res.missing, sources: res.sources }
}

export function replaceInRuns(runs, re, to) {
  const text = runs.map(r => r.text).join('')
  const styleAt = []; runs.forEach(r => { for (let i = 0; i < r.text.length; i++) styleAt.push(r) })
  const out = []; let at = 0, count = 0
  const push = (t, r) => { if (!t) return; if (out.at(-1)?.src === r) out.at(-1).text += t; else out.push({ ...r, text: t, src: r }) }
  const keep = (a, b) => { for (let i = a; i < b; i++) push(text[i], styleAt[i]) }
  for (const m of text.matchAll(re)) { if (!m[0]) continue; keep(at, m.index); push(typeof to === 'function' ? to(m[0]) : to, styleAt[m.index]); at = m.index + m[0].length; count++ }
  keep(at, text.length)
  return { runs: out.map(({ src, ...r }) => r), count }
}

export function webFontFor(book, name) {
  for (const { ref, full } of book.collect().get(stripPrefix(name)) || []) {
    if (full !== name) continue
    const g = book.glyphs(ref)
    if (g) try { return webFont(ref, g) } catch { return null }
  }
  return null
}

export function describeFonts(book) {
  return [...book.collect()].map(([name, list]) => {
    const f = list[0].ref, sub = f.get('Subtype').asName(), d = (sub === 'Type0' ? f.get('DescendantFonts').get(0) : f).get('FontDescriptor')
    const embedded = sub === 'Type3' || ['FontFile', 'FontFile2', 'FontFile3'].some(k => d.get(k).isStream())
    return { name, type: sub === 'Type0' ? 'CID ' + f.get('DescendantFonts').get(0).get('Subtype').asName().slice(7) : sub, embedded, subset: list[0].full !== name, installed: systemFonts().has(norm(name)), glyphs: Math.max(...list.map(l => book.glyphs(l.ref)?.size || 0)) }
  })
}

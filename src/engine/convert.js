// Everything that turns a PDF into something else, or something else into a PDF.
import * as mupdf from 'mupdf'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { zipSync, strToU8 } from 'fflate'
import * as docx from 'docx'
import { PAPER, openPdf, saveBytes, bytes } from './doc.js'
import { listImages } from './content.js'
import { systemFonts, norm, stripPrefix, traits } from './fonts.js'

export const IMAGES = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'webp', 'jp2', 'psd']
export const DOCS = ['docx', 'xlsx', 'pptx', 'txt', 'md', 'epub', 'xps', 'cbz', 'fb2', 'mobi']
export const OFFICE_ONLY = ['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'csv']

export function imagesToPdf(list, { paper = 'fit', margin = 0 } = {}) {
  const doc = new mupdf.PDFDocument()
  for (const data of list) {
    const im = new mupdf.Image(data), w = im.getWidth(), h = im.getHeight()
    let [W, H] = PAPER[paper] || [w * 0.75 + 2 * margin, h * 0.75 + 2 * margin]
    if (PAPER[paper] && w > h) [W, H] = [H, W]
    const z = Math.min((W - 2 * margin) / w, (H - 2 * margin) / h), x = (W - w * z) / 2, y = (H - h * z) / 2
    doc.insertPage(-1, doc.addPage([0, 0, W, H], 0, { XObject: { I: doc.addImage(im) } }, `q ${w * z} 0 0 ${h * z} ${x} ${y} cm /I Do Q`))
  }
  return saveBytes(doc)
}

const SOFFICE = ['/Applications/LibreOffice.app/Contents/MacOS/soffice', 'C:\\Program Files\\LibreOffice\\program\\soffice.exe', '/usr/bin/soffice']
export async function fileToPdf(file) {
  const ext = path.extname(file).slice(1).toLowerCase()
  if (ext === 'pdf') return new Uint8Array(fs.readFileSync(file))
  if (IMAGES.includes(ext)) return imagesToPdf([fs.readFileSync(file)])
  const office = SOFFICE.find(p => fs.existsSync(p))
  if (office && [...OFFICE_ONLY, 'docx', 'xlsx', 'pptx'].includes(ext)) { // the real thing lays Office files out better than we can
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfeditor-'))
    try {
      await promisify(execFile)(office, ['--headless', `-env:UserInstallation=file://${process.platform === 'win32' ? '/' : ''}${dir.replace(/\\/g, '/')}/profile`, '--convert-to', 'pdf', '--outdir', dir, file], { timeout: 120000 })
      return new Uint8Array(fs.readFileSync(path.join(dir, path.parse(file).name + '.pdf')))
    } catch { /* fall back to the built-in converter */ } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }
  if (!DOCS.includes(ext)) throw new Error(OFFICE_ONLY.includes(ext) ? `Install LibreOffice to open .${ext} files` : `.${ext} files are not supported`)
  const src = mupdf.Document.openDocument(fs.readFileSync(file), ext === 'md' ? 'text/markdown' : ext)
  if (src.isReflowable()) src.layout(595, 842, 11)
  const buf = new mupdf.Buffer(), w = new mupdf.DocumentWriter(buf, 'pdf', '')
  for (let i = 0, n = src.countPages(); i < n; i++) { const p = src.loadPage(i), d = w.beginPage(p.getBounds()); p.run(d, mupdf.Matrix.identity); w.endPage() }
  w.close()
  return saveBytes(openPdf(bytes(buf)).doc)
}

// ---------- PDF to other formats ----------

const family = f => { const r = systemFonts().get(norm(f)); return r?.family || stripPrefix(f).replace(/[-,].*$/, '').replace(/(PS)?MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2') }
const hex = c => c.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
const pictures = (s, i) => listImages(s.page(i)).filter(im => im.w > 8 && im.h > 8).map(im => { let p = s.doc.loadImage(im.ref).toPixmap(); if (p.getColorSpace() && !p.getColorSpace().isRGB() && !p.getColorSpace().isGray()) p = p.convertToColorSpace(mupdf.ColorSpace.DeviceRGB); return { rect: im.rect, png: new Uint8Array(p.asPNG()) } })
const bodySize = (s, pages) => { const w = new Map(); for (const i of pages) for (const b of s.blocks(i)) w.set(Math.round(b.size), (w.get(Math.round(b.size)) || 0) + b.text.length); return [...w].sort((a, b) => b[1] - a[1])[0]?.[0] || 11 }

export async function toDocx(s, pages) {
  const body = bodySize(s, pages), A = docx.AlignmentType
  const sections = pages.map(i => {
    const b = s.page(i).getBounds(), W = b[2] - b[0], blocks = s.blocks(i), left = Math.min(72, ...blocks.map(x => x.bbox[0] - b[0]))
    const items = [...blocks.map(x => ({ y: x.bbox[1], x })), ...pictures(s, i).map(p => ({ y: p.rect[1], p }))].sort((m, n) => m.y - n.y)
    let last = b[1] + 36
    const children = items.map(({ x, p, y }) => {
      const before = Math.max(0, Math.min(600, Math.round((y - last) * 20))); last = x ? x.bbox[3] : p.rect[3]
      if (p) { const w = Math.min(W - 72, p.rect[2] - p.rect[0]), h = (p.rect[3] - p.rect[1]) * w / (p.rect[2] - p.rect[0]); return new docx.Paragraph({ children: [new docx.ImageRun({ type: 'png', data: p.png, transformation: { width: w * 4 / 3, height: h * 4 / 3 } })] }) }
      const big = x.size / body, heading = x.text.length < 140 && big > 1.6 ? docx.HeadingLevel.HEADING_1 : x.text.length < 140 && big > 1.25 ? docx.HeadingLevel.HEADING_2 : undefined
      return new docx.Paragraph({
        heading, spacing: { before, after: 0 }, alignment: { left: A.LEFT, right: A.RIGHT, center: A.CENTER, justify: A.JUSTIFIED }[x.align],
        indent: x.align === 'left' && x.bbox[0] - b[0] - left > 6 ? { left: Math.round((x.bbox[0] - b[0] - left) * 20) } : undefined,
        children: x.runs.flatMap(r => r.text.split('\n').map((t, k) => new docx.TextRun({ text: t, break: k ? 1 : 0, font: family(r.font), size: Math.round(r.size * 2), color: hex(r.color), bold: traits(r.font).bold, italics: traits(r.font).italic })))
      })
    })
    return { properties: { page: { size: { width: Math.round(W * 20), height: Math.round((b[3] - b[1]) * 20) }, margin: { top: 720, bottom: 360, left: Math.max(0, Math.round(left * 20)), right: 720 } } }, children }
  })
  return new Uint8Array(await docx.Packer.toBuffer(new docx.Document({ sections })))
}

// Words close together form a cell; cells whose x-ranges overlap down the page form a column.
export function tableOf(s, i) {
  const cells = []
  s.page(i).toStructuredText('preserve-whitespace').walk({
    beginLine() { this.c = null },
    onChar(ch, o, f, size, q) {
      if (this.c && q[0] - this.c.x1 > size * 0.9) this.c = null
      if (!ch.trim()) { if (this.c) this.c.pend = true; return }
      if (!this.c) cells.push(this.c = { x0: q[0], x1: q[2], y: o[1], size, t: '' })
      else if (this.c.pend) this.c.t += ' '
      this.c.pend = false; this.c.t += ch; this.c.x1 = q[2]
    }
  })
  cells.sort((a, b) => a.y - b.y || a.x0 - b.x0)
  const rows = []
  for (const c of cells) { const r = rows.at(-1); if (r && Math.abs(r[0].y - c.y) < c.size * 0.5) r.push(c); else rows.push([c]) }
  const spans = []
  for (const c of rows.filter(r => r.length > 1).flat().sort((a, b) => a.x0 - b.x0)) { const l = spans.at(-1); if (l && c.x0 < l[1] - 1) l[1] = Math.max(l[1], c.x1); else spans.push([c.x0, c.x1]) }
  return rows.map(r => { const out = Array(Math.max(1, spans.length)).fill(''); for (const c of r.sort((a, b) => a.x0 - b.x0)) { let k = spans.findIndex(p => c.x0 < p[1] && c.x1 > p[0]); if (k < 0) k = 0; out[k] += (out[k] ? ' ' : '') + c.t } return out })
}

export function toNumber(t) { // only when the notation is unambiguous
  const s = t.trim()
  if (!/^-?\d/.test(s) || /^-?0\d/.test(s)) return null
  if (/^-?\d+(\.\d+)?$/.test(s) && s.length < 16) return +s
  if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(s)) return +s.replace(/,/g, '')
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return +s.replace(/\./g, '').replace(',', '.')
  if (/^-?\d+,\d{1,2}$/.test(s)) return +s.replace(',', '.')
  return null
}
const xml = t => t.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PK = 'http://schemas.openxmlformats.org/package/2006'
const zip = files => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(HEAD + v) : v])))
const rels = list => `<Relationships xmlns="${PK}/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${OD}/${type}" Target="${target}"/>`).join('')}</Relationships>`
const types = (parts, ext = '') => `<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${ext}${parts.map(([p, t]) => `<Override PartName="${p}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`).join('')}</Types>`
const colName = n => (n >= 26 ? colName(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + n % 26)

export function toXlsx(s, pages) {
  const M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', files = {}
  pages.forEach((p, k) => {
    const rows = tableOf(s, p).map((r, y) => `<row r="${y + 1}">${r.map((t, x) => { if (!t) return ''; const n = toNumber(t), ref = colName(x) + (y + 1); return n === null ? `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(t)}</t></is></c>` : `<c r="${ref}"><v>${n}</v></c>` }).join('')}</row>`)
    files[`xl/worksheets/sheet${k + 1}.xml`] = `<worksheet xmlns="${M}"><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="50" width="22" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData></worksheet>`
  })
  return zip({
    '[Content_Types].xml': types([['/xl/workbook.xml', 'spreadsheetml.sheet.main'], ...pages.map((_, k) => [`/xl/worksheets/sheet${k + 1}.xml`, 'spreadsheetml.worksheet'])]),
    '_rels/.rels': rels([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${M}" xmlns:r="${OD}"><sheets>${pages.map((p, k) => `<sheet name="Page ${p + 1}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels(pages.map((_, k) => [`rId${k + 1}`, 'worksheet', `worksheets/sheet${k + 1}.xml`])), ...files
  })
}
export const toCsv = (s, pages) => strToU8('\ufeff' + pages.flatMap(p => tableOf(s, p)).map(r => r.map(c => /[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c).join(',')).join('\r\n'))

export function toPptx(s, pages) {
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main', P = 'http://schemas.openxmlformats.org/presentationml/2006/main', ns = `xmlns:a="${A}" xmlns:r="${OD}" xmlns:p="${P}"`, E = v => Math.round(v * 12700)
  const b0 = s.page(pages[0]).getBounds(), files = {}, empty = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
  const xfrm = r => `<a:xfrm><a:off x="${E(r[0])}" y="${E(r[1])}"/><a:ext cx="${E(r[2] - r[0])}" cy="${E(r[3] - r[1])}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`
  let media = 0
  pages.forEach((p, k) => {
    const r = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]; let id = 2, sp = ''
    for (const im of pictures(s, p)) { files[`ppt/media/image${++media}.png`] = im.png; const rid = 'rId' + (r.length + 1); r.push([rid, 'image', `../media/image${media}.png`]); sp += `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id++}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(im.rect)}</p:spPr></p:pic>` }
    for (const b of s.blocks(p)) {
      const paras = [[]]; for (const x of b.runs) x.text.split('\n').forEach((t, i) => { if (i) paras.push([]); if (t) paras.at(-1).push({ ...x, text: t }) })
      const al = { left: 'l', right: 'r', center: 'ctr', justify: 'just' }[b.align]
      sp += `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id++}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm([b.bbox[0], b.bbox[1], b.bbox[2] + 8, b.bbox[3]])}<a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="${b.lines > 1 ? 'square' : 'none'}" lIns="0" tIns="0" rIns="0" bIns="0"/>${paras.map(q => `<a:p><a:pPr algn="${al}"/>${q.map(x => { const t = traits(x.font); return `<a:r><a:rPr lang="en-US" sz="${Math.max(100, Math.round(x.size * 100))}" b="${+t.bold}" i="${+t.italic}"><a:solidFill><a:srgbClr val="${hex(x.color)}"/></a:solidFill><a:latin typeface="${xml(family(x.font))}"/></a:rPr><a:t>${xml(x.text)}</a:t></a:r>` }).join('')}</a:p>`).join('')}</p:txBody></p:sp>`
    }
    files[`ppt/slides/slide${k + 1}.xml`] = `<p:sld ${ns}><p:cSld><p:spTree>${empty}${sp}</p:spTree></p:cSld></p:sld>`
    files[`ppt/slides/_rels/slide${k + 1}.xml.rels`] = rels(r)
  })
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>', ln = `<a:ln w="9525">${fill}</a:ln>`, clr = (n, v) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`
  Object.assign(files, {
    '[Content_Types].xml': types([['/ppt/presentation.xml', 'presentationml.presentation.main'], ['/ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster'], ['/ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout'], ['/ppt/theme/theme1.xml', 'theme'], ...pages.map((_, k) => [`/ppt/slides/slide${k + 1}.xml`, 'presentationml.slide'])], '<Default Extension="png" ContentType="image/png"/>'),
    '_rels/.rels': rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]),
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${pages.map((_, k) => `<p:sldId id="${256 + k}" r:id="rId${k + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${E(b0[2] - b0[0])}" cy="${E(b0[3] - b0[1])}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...pages.map((_, k) => [`rId${k + 2}`, 'slide', `slides/slide${k + 1}.xml`])]),
    'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${ns}><p:cSld><p:spTree>${empty}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${ns} type="blank"><p:cSld name="Blank"><p:spTree>${empty}</p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/theme/theme1.xml': `<a:theme xmlns:a="${A}" name="Office"><a:themeElements><a:clrScheme name="Office">${clr('dk1', '000000')}${clr('lt1', 'FFFFFF')}${clr('dk2', '44546A')}${clr('lt2', 'E7E6E6')}${['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'].map((c, i) => clr('accent' + (i + 1), c)).join('')}${clr('hlink', '0563C1')}${clr('folHlink', '954F72')}</a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${ln.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
  })
  return zip(files)
}

export const toHtml = (s, pages) => strToU8(`<!doctype html><meta charset="utf-8"><title>${xml(s.name)}</title><style>body{background:#ddd}body>div{position:relative;background:#fff;margin:16px auto;overflow:hidden}</style>\n` + pages.map((p, k) => s.page(p).toStructuredText('preserve-images').asHTML(k)).join('\n'))
// Edited paragraphs are drawn last. On single-column pages top-to-bottom order puts them back where they belong.
function ordered(s, i) {
  const b = s.blocks(i), columns = b.some(p => b.some(q => p !== q && p.bbox[1] < q.bbox[3] - 2 && q.bbox[1] < p.bbox[3] - 2))
  return columns ? b : b.sort((p, q) => p.bbox[1] - q.bbox[1])
}
export const toTxt = (s, pages) => strToU8(pages.map(p => ordered(s, p).map(b => b.text).join('\n\n')).join('\n\f\n'))
export function toMd(s, pages) {
  const body = bodySize(s, pages)
  return strToU8(pages.map(p => ordered(s, p).map(b => {
    const z = b.size / body, h = b.text.length < 140 ? (z > 1.6 ? '# ' : z > 1.25 ? '## ' : z > 1.1 ? '### ' : '') : ''
    if (h) return h + b.text.replace(/\s+/g, ' ')
    return b.runs.map(r => { const t = traits(r.font), m = t.bold ? (t.italic ? '***' : '**') : t.italic ? '*' : ''; return m && r.text.trim() ? r.text.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${m}$2${m}$3`) : r.text }).join('').replace(/\n/g, '  \n').replace(/^[•●▪]\s*/gm, '- ')
  }).join('\n\n')).join('\n\n---\n\n') + '\n')
}

export async function exportAs(s, format, { pages, file, dpi = 150, quality = 90 }) {
  const list = s.pages(pages)
  if (['png', 'jpg'].includes(format)) {
    const { dir, name } = path.parse(file)
    return list.map(i => { const f = list.length === 1 ? file : path.join(dir, `${name}-${String(i + 1).padStart(3, '0')}.${format}`); fs.writeFileSync(f, s.image(i, dpi, format, quality)); return f })
  }
  const fn = { docx: toDocx, xlsx: toXlsx, pptx: toPptx, csv: toCsv, html: toHtml, txt: toTxt, md: toMd }[format]
  if (!fn) throw new Error('Unknown format ' + format)
  fs.writeFileSync(file, await fn(s, list)); return [file]
}

// ---------- compare ----------

function words(s, i) {
  const out = []; let w = null
  s.page(i).toStructuredText('preserve-whitespace').walk({ beginLine() { w = null }, onChar(c, o, f, z, q) { if (!c.trim()) { w = null; return } if (!w) out.push(w = { t: '', q: [...q] }); w.t += c; w.q[2] = q[2]; w.q[3] = q[3]; w.q[6] = q[6]; w.q[7] = q[7] } })
  // edited text is drawn last, so go by position instead of drawing order
  return out.map(w => ({ w, y: Math.round((w.q[1] + w.q[5]) / 6), x: w.q[0] })).sort((a, b) => a.y - b.y || a.x - b.x).map(o => o.w)
}
export function diffWords(a, b) { // longest common subsequence -> words only in a / only in b
  let s = 0, e = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const n = a.length - s - e, m = b.length - s - e, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), da = [], db = []
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[s + i] === b[s + j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  for (let i = 0, j = 0; i < n || j < m;) if (i < n && j < m && a[s + i] === b[s + j]) { i++; j++ } else if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) da.push(s + i++); else db.push(s + j++)
  return [da, db]
}
export function compare(A, B) {
  const out = []
  for (let i = 0; i < Math.max(A.doc.countPages(), B.doc.countPages()); i++) {
    const has = [i < A.doc.countPages(), i < B.doc.countPages()]
    if (!has[0] || !has[1]) { out.push({ page: i, only: has[0] ? 'a' : 'b', removed: [], added: [], visual: 1 }); continue }
    const wa = words(A, i), wb = words(B, i), [da, db] = diffWords(wa.map(w => w.t), wb.map(w => w.t)), ra = A.render(i, 0.5), rb = B.render(i, 0.5)
    let diff = ra.w !== rb.w || ra.h !== rb.h ? ra.w * ra.h : 0
    if (!diff) for (let k = 0; k < ra.data.length; k += 4) if (Math.abs(ra.data[k] - rb.data[k]) + Math.abs(ra.data[k + 1] - rb.data[k + 1]) + Math.abs(ra.data[k + 2] - rb.data[k + 2]) > 60) diff++
    out.push({ page: i, removed: da.map(k => wa[k].q), added: db.map(k => wb[k].q), removedText: da.map(k => wa[k].t).join(' '), addedText: db.map(k => wb[k].t).join(' '), visual: diff / (ra.w * ra.h) })
  }
  return out
}

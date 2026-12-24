// Runs in its own process so a huge or broken PDF can never freeze or crash the window.
import fs from 'node:fs'
import path from 'node:path'
import { Session, blankPdf, mergeDocs, interleave, nup, uniquePath, bytes } from './doc.js'
import { systemFonts } from './fonts.js'
import * as X from './convert.js'
import * as sign from './sign.js'

const docs = new Map(); let next = 1
const add = s => { const id = next++; docs.set(id, s); return { id, info: s.info() } }
const get = id => { const s = docs.get(id); if (!s) throw new Error('Document is closed'); return s }
const read = p => new Uint8Array(fs.readFileSync(p))
let post = () => {}

// Session methods the window may call directly
const OPEN = new Set(['info', 'undo', 'redo', 'render', 'image', 'blocks', 'text', 'select', 'webFont', 'fonts', 'editText', 'addText', 'search', 'replaceAll', 'images', 'editImage', 'addImage', 'annots', 'addAnnot', 'updateAnnot', 'deleteAnnot', 'clearAnnots', 'flatten', 'links', 'addLink', 'updateLink', 'deleteLink', 'widgets', 'setField', 'exportForm', 'importForm', 'resetForm', 'addField', 'updateField', 'deleteField', 'markRedactions', 'applyRedactions', 'sanitize', 'arrange', 'rotate', 'insertBlank', 'crop', 'splitHalf', 'flip', 'deskew', 'watermark', 'background', 'headerFooter', 'setOutline', 'autoOutline', 'setMeta', 'attachments', 'attach', 'detach', 'setLayer', 'grayscale', 'compress', 'setSecurity', 'extractImages', 'split', 'save'])

const api = {
  async open({ path: p, password }) { const ext = path.extname(p).toLowerCase(); if (ext === '.pdf') return add(new Session(read(p), { path: p, password })); return add(new Session(await X.fileToPdf(p), { name: path.parse(p).name + '.pdf' })) },
  openBytes({ data, name }) { return add(new Session(data, { name })) },
  blank({ size = [595, 842] }) { const s = new Session(blankPdf(size), { name: 'Untitled.pdf' }); return add(s) },
  images({ paths, paper, margin }) { return add(new Session(X.imagesToPdf(paths.map(read), { paper, margin }), { name: 'Images.pdf' })) },
  close({ id }) { docs.delete(id) },
  call({ id, method, args = [] }) { if (!OPEN.has(method)) throw new Error('Unknown method ' + method); return get(id)[method](...args) },
  async merge({ items }) { const list = []; for (const i of items) list.push(i.id ? { data: get(i.id).snapshot(), name: get(i.id).name } : { data: await X.fileToPdf(i.path), name: path.parse(i.path).name }); return add(new Session(mergeDocs(list), { name: 'Merged.pdf' })) },
  async mix({ id, path: p, reverse }) { return add(new Session(interleave(get(id).snapshot(), await X.fileToPdf(p), reverse), { name: 'Mixed.pdf' })) },
  nup({ id, ...o }) { const s = get(id); return add(new Session(nup(s.snapshot(), o), { name: path.parse(s.name).name + (o.cols * o.rows > 1 ? '-sheets.pdf' : '-resized.pdf') })) },
  extract({ id, pages, path: p }) { const s = get(id), d = s.extract(pages); if (p) { fs.writeFileSync(p, d); return null } return add(new Session(d, { name: path.parse(s.name).name + '-pages.pdf' })) },
  async insert({ id, at, path: p, password }) { return get(id).insertFrom(at, await X.fileToPdf(p), null, password) },
  async overlay({ id, path: p, behind, repeat }) { return get(id).overlay(await X.fileToPdf(p), { behind, repeat }) },
  export({ id, format, ...o }) { return X.exportAs(get(id), format, o) },
  printable({ id }) { return bytes({ asUint8Array: () => get(id).export() }) },
  saveAttachment({ id, key, path: p }) { fs.writeFileSync(p, get(id).attachment(key)) },
  attachPath({ id, path: p }) { get(id).attach(path.basename(p), read(p)) },
  async compare({ a, b, path: p }) { const other = b ? get(b) : new Session(await X.fileToPdf(p), { name: path.basename(p) }); const r = X.compare(get(a), other); return b ? { result: r } : { result: r, other: add(other) } },
  systemFonts() { const m = new Map(); for (const f of systemFonts().values()) { if (!m.has(f.family)) m.set(f.family, f.name); if (/^(regular|roman|book|normal)$/i.test(f.style)) m.set(f.family, f.name) } return [...m].filter(([n]) => n).sort((a, b) => a[0].localeCompare(b[0])).map(([family, name]) => ({ family, name })) },
  async ocr({ id, ...o }) { const { ocr } = await import('./ocr.js'); return ocr(get(id), o, p => post({ event: 'progress', ...p })) },
  async ai({ id, reqId, pages, ...o }) { const { askAi } = await import('./ai.js'), s = get(id); return askAi({ ...o, id: reqId, name: s.name, text: s.pages(pages).map(i => ({ page: i + 1, text: s.text(i) })) }, t => post({ event: 'ai', reqId, text: t })) },
  async aiStop({ reqId }) { (await import('./ai.js')).stopAi(reqId) },
  createIdentity(o) { return sign.createIdentity(o) },
  identityInfo({ p12, password }) { return sign.identityInfo(p12, password) },
  signDigital({ id, path: p, ...o }) { const s = get(id), d = sign.signPdf(s.export(), o); fs.writeFileSync(p, d); docs.set(id, new Session(d, { path: p })) },
  verify({ id }) { const s = get(id); return s.path && fs.existsSync(s.path) ? sign.verifyPdf(read(s.path), s.password) : [] },
  // steps: [{ method, args }] run on every file; `format` other than pdf converts at the end
  async batch({ files, steps, dir, format = 'pdf', rename, ocr: ocrOpt, cachePath }) {
    const report = []
    for (const [k, f] of files.entries()) {
      post({ event: 'progress', text: `${path.basename(f)} (${k + 1}/${files.length})`, value: k / files.length })
      try {
        const s = new Session(await X.fileToPdf(f), { path: f })
        for (const st of steps) { if (!OPEN.has(st.method)) throw new Error('Unknown step'); await s[st.method](...st.args) }
        if (ocrOpt) { const { ocr } = await import('./ocr.js'); await ocr(s, { ...ocrOpt, cachePath }) }
        let base = path.parse(f).name
        if (rename) { const hit = s.search(rename, { regex: true, pages: [0] })[0]; if (hit) base = hit.text.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || base }
        const out = uniquePath(path.join(dir, `${base}.${format}`))
        if (format === 'pdf') s.save(out); else await X.exportAs(s, format, { file: out })
        report.push({ file: f, out })
      } catch (e) { report.push({ file: f, error: e.message }) }
    }
    return report
  }
}

export async function handle({ method, args }) { if (!Object.hasOwn(api, method)) throw new Error('Unknown method ' + method); return api[method](args || {}) }

process.parentPort?.on('message', ({ data, ports }) => {
  if (data !== 'connect') return
  const port = ports[0]; post = m => port.postMessage(m)
  port.on('message', async ({ data: m }) => {
    try { port.postMessage({ id: m.id, result: await handle(m) }) } catch (e) { port.postMessage({ id: m.id, error: e?.message || String(e), code: e?.code }) }
  })
  port.start()
})

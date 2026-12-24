import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as mupdf from 'mupdf'
import { Session, mergeDocs, nup, openPdf, parseRanges, skewAngle, interleave } from '../src/engine/doc.js'
import { operators } from '../src/engine/content.js'

const fixture = n => fs.readFileSync(new URL('fixtures/' + n, import.meta.url))
const open = (n = 'chrome.pdf') => new Session(fixture(n), { name: n })
const reopen = (s, o) => new Session(s.export(o), { name: 'copy.pdf' })
const png = (w = 60, h = 40, alpha = false) => { const p = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], alpha); p.clear(alpha ? undefined : 90); return new Uint8Array(p.asPNG()) }
const find = (s, t, page = 0) => s.blocks(page).find(b => b.text.includes(t))
const allText = s => s.pages().map(i => s.text(i)).join('\n')
const two = () => { const s = open(); s.insertFrom(1, fixture('chrome.pdf')); return s }

test('edited text keeps its font, including letters the PDF never contained', () => {
  const s = open(), b = find(s, 'Hello world'), font = b.runs[0].font
  const r = s.editText(0, b, [{ ...b.runs[0], text: 'Hello Arial world Hello' }])
  assert.deepEqual(r.sources, ['embedded'])
  assert.equal(find(s, 'Hello Arial').runs[0].font, font)
  const c = find(s, 'Hello Arial'); s.editText(0, c, [{ ...c.runs[0], text: 'Hello Şğı ZQ 42' }])
  const t = reopen(s)
  assert.match(allText(t), /Hello Şğı ZQ 42/)
  assert.doesNotMatch(allText(t), /Hello world/)
  assert.match(allText(t), /The quick brown fox/) // neighbours survive
})
test('paragraph edit reflows and keeps colour and line spacing', () => {
  const s = open(), b = find(s, 'quick brown')
  s.editText(0, b, [{ ...b.runs[0], text: b.text.replace('quick brown', 'extremely quick and surprisingly brown') }])
  const a = find(s, 'surprisingly')
  assert.ok(Math.abs(a.leading - b.leading) < 0.1 && a.width <= b.width + 1 && a.lines === 3)
})
test('undo and redo restore the exact page, also after saving', () => {
  const s = open(), img = () => Buffer.from(s.image(0, 72)), a = img(), b = find(s, 'Hello')
  s.editText(0, b, []); const c = img(); assert.ok(!a.equals(c))
  s.export(); s.undo(); assert.ok(a.equals(img())); s.redo(); assert.ok(c.equals(img()))
  const p = path.join(os.tmpdir(), `pe-${process.pid}.pdf`); s.save(p); assert.equal(s.info().dirty, false); s.undo(); assert.equal(s.info().dirty, true); s.editText(0, find(s, 'Futura'), []); assert.equal(s.info().dirty, true); fs.rmSync(p)
})
test('find and replace across the document', () => {
  const s = two(); assert.equal(s.search('LAZY dog').length, 2); assert.equal(s.search('LAZY', { matchCase: true }).length, 0)
  assert.equal(s.replaceAll('lazy dog', 'happy cat').count, 2); assert.equal(s.search('happy cat').length, 2)
})
test('signature is placed with transparency, moves, survives saving and can be deleted', () => {
  const s = open(), before = s.render(0, 1)
  const id = s.addAnnot(0, { type: 'Stamp', kind: 'Signature', rect: [100, 300, 220, 360], image: png(60, 30, true) })
  assert.ok(s.render(0, 1).data.every((v, i) => Math.abs(v - before.data[i]) < 4)) // a fully transparent image changes nothing
  s.updateAnnot(0, id, { rect: [200, 400, 440, 520] })
  const t = reopen(s), a = t.annots(0)[0]
  assert.equal(a.name, 'Signature'); assert.deepEqual(a.rect.map(Math.round), [200, 400, 440, 520])
  t.deleteAnnot(0, a.id); assert.equal(t.annots(0).length, 0)
})
test('opaque stamp really paints and stretches with its box', () => {
  const s = open(), id = s.addAnnot(0, { type: 'Stamp', kind: 'Signature', rect: [100, 300, 160, 340], image: png() })
  const at = (x, y) => { const r = s.render(0, 1); return r.data[(y * r.w + x) * 4] }
  assert.equal(at(130, 320), 90); s.updateAnnot(0, id, { rect: [300, 400, 500, 600] }); assert.equal(at(130, 320), 255); assert.equal(at(490, 590), 90)
})
test('every annotation type can be created', () => {
  const s = open(), q = [[50, 50, 150, 50, 50, 70, 150, 70]]
  for (const type of ['Highlight', 'Underline', 'StrikeOut', 'Squiggly']) s.addAnnot(0, { type, quads: q, color: '#ffcc00' })
  s.addAnnot(0, { type: 'Text', rect: [10, 10, 30, 30], contents: 'note' }); s.addAnnot(0, { type: 'FreeText', rect: [10, 40, 90, 60], contents: 'free' })
  s.addAnnot(0, { type: 'Square', rect: [10, 70, 50, 90], color: '#ff0000', fill: '#00ff00', width: 2 }); s.addAnnot(0, { type: 'Circle', rect: [10, 100, 50, 120], color: '#ff0000' })
  s.addAnnot(0, { type: 'Line', line: [[10, 130], [80, 130]], arrow: true, color: '#0000ff' }); s.addAnnot(0, { type: 'Ink', ink: [[[10, 140], [20, 150], [40, 145]]], color: '#0000ff' })
  s.addAnnot(0, { type: 'Polygon', vertices: [[10, 160], [50, 160], [30, 190]], color: '#0000ff' }); s.addAnnot(0, { type: 'Stamp', stamp: 'APPROVED', rect: [200, 600, 340, 640] })
  s.addAnnot(0, { type: 'FileAttachment', rect: [300, 10, 320, 30], file: { name: 'a.txt', data: Buffer.from('hi') } })
  const t = reopen(s); assert.equal(t.annots(0).length, 13); t.flatten(); assert.equal(t.annots(0).length, 0); assert.match(allText(t), /APPROVED/)
  s.clearAnnots(); assert.equal(s.annots(0).length, 0)
})
test('images: add, move, replace, delete', () => {
  const s = open(); s.addImage(0, [100, 400, 200, 450], png())
  assert.deepEqual(s.images(0)[0].rect.map(Math.round), [100, 400, 200, 450])
  s.editImage(0, 0, { rect: [50, 500, 250, 600] }); assert.deepEqual(s.images(0)[0].rect.map(Math.round), [50, 500, 250, 600])
  s.editImage(0, 0, { data: png(10, 10) }); assert.equal(s.images(0)[0].w, 10)
  s.editImage(0, 0, { remove: true }); assert.equal(s.images(0).length, 0); assert.match(allText(s), /Invoice/)
})
test('forms: create, fill, export, import, delete', () => {
  const s = open(), y = n => [100, 300 + n * 30, 250, 320 + n * 30]
  s.addField(0, { type: 'text', name: 'Name', rect: y(0) }); s.addField(0, { type: 'checkbox', name: 'Agree', rect: [100, 330, 115, 345] })
  s.addField(0, { type: 'combobox', name: 'City', options: ['Ankara', 'Izmir'], rect: y(2) }); s.addField(0, { type: 'listbox', name: 'L', options: ['a', 'b'], rect: y(3) })
  s.addField(0, { type: 'radiobutton', group: 'Size', value: 'S', rect: [100, 420, 115, 435] }); s.addField(0, { type: 'radiobutton', group: 'Size', value: 'M', rect: [130, 420, 145, 435] })
  s.addField(0, { type: 'signature', name: 'Sig', rect: y(6) })
  const w = n => s.widgets(0).find(x => x.name === n), set = (n, v) => s.setField(0, w(n).id, v)
  set('Name', 'Ada'); set('Agree'); set('City', 'Izmir'); s.setField(0, s.widgets(0).filter(x => x.type === 'radiobutton')[1].id)
  const d = s.exportForm(); assert.equal(d.Name, 'Ada'); assert.equal(d.Agree, true); assert.equal(d.City, 'Izmir'); assert.equal(d.Size, 'M')
  const t = reopen(s); assert.deepEqual(t.exportForm(), d)
  t.importForm({ Name: 'Grace', Agree: false, Size: 'S' }); assert.equal(t.exportForm().Name, 'Grace'); assert.equal(t.exportForm().Agree, false); assert.equal(t.exportForm().Size, 'S')
  t.flatten(); assert.equal(t.widgets(0).length, 0); assert.match(allText(t), /Grace/)
  const n = s.widgets(0).length; s.deleteField(0, w('Name').id); assert.equal(s.widgets(0).length, n - 1)
})
test('redaction removes the text itself, not just its looks', () => {
  const s = open(); s.markRedactions(s.search('lazy dog')); assert.equal(s.applyRedactions(), 1)
  assert.doesNotMatch(allText(reopen(s)), /lazy dog/); assert.match(allText(s), /quick brown/)
})
test('pages: reorder, duplicate, rotate, blank, extract, split, crop, halves, flip', () => {
  const s = two(); s.replaceAll('Invoice', 'Second', { pages: [1] })
  s.arrange([1, 0, 0]); assert.equal(s.doc.countPages(), 3); assert.match(s.text(0), /Second/)
  s.editText(2, find(s, 'Hello', 2), []); assert.match(s.text(1), /Hello world/) // the duplicate is independent
  s.rotate([0], 90); const b = s.info().sizes[0]; assert.ok(b[0] > b[1]); const h = find(s, 'Hello'); s.editText(0, h, [{ ...h.runs[0], text: 'Hello rotated' }]); assert.match(s.text(0), /Hello rotated/)
  s.insertBlank(1); assert.equal(s.text(1).trim(), ''); assert.equal(openPdf(s.extract([0, 2])).doc.countPages(), 2)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-')); assert.equal(s.split(dir, { by: 'every', n: 2 }).length, 2); assert.equal(s.split(dir, { by: 'ranges', ranges: '1-2, 4' }).length, 2); fs.rmSync(dir, { recursive: true })
  const o = open(), z = o.info().sizes[0]; o.crop(null, [10, 20, 30, 40]); assert.deepEqual(o.info().sizes[0].map(Math.round), [z[0] - 40, z[1] - 60].map(Math.round)); assert.match(find(o, 'Hello').text, /Hello/)
  const c = find(o, 'Hello'), n = o.addText(0, { x: 50, y: 300, runs: [{ text: 'After crop', font: 'Helvetica', size: 12, color: [0, 0, 0] }] }); void n; const ac = find(o, 'After crop'); assert.ok(Math.abs(ac.origin[0] - 50) < 1 && c)
  const p = open(); p.splitHalf(false); assert.equal(p.doc.countPages(), 2); p.flip(); p.undo(); p.undo(); assert.equal(p.doc.countPages(), 1)
  assert.deepEqual(parseRanges('1-2,4-', 5), [[0, 1], [3, 4]]); assert.throws(() => parseRanges('9', 5))
})
test('merge keeps bookmarks and form fields; n-up and interleave', () => {
  const f = open(); f.addField(0, { type: 'text', name: 'X', rect: [10, 300, 90, 320], value: 'v' })
  const d = f.export(), m = new Session(mergeDocs([{ data: d, name: 'a.pdf' }, { data: fixture('chrome.pdf'), name: 'b.pdf' }]), {})
  assert.equal(m.doc.countPages(), 2); assert.deepEqual(m.outline().map(o => [o.title, o.page]), [['a', 0], ['b', 1]]); assert.equal(m.exportForm().X, 'v')
  assert.ok(m.export().length < d.length * 2.5)
  const n = new Session(nup(m.export(), { cols: 2, rows: 1, paper: 'A4' }), {}); assert.equal(n.doc.countPages(), 1); assert.equal(n.search('Invoice').length, 2); assert.ok(n.info().sizes[0][0] > n.info().sizes[0][1])
  assert.equal(openPdf(interleave(d, d, true)).doc.countPages(), 2)
})
test('stamps on every page: watermark, header, footer, Bates, background, overlay', () => {
  const s = two(); s.watermark({ text: 'GİZLİ' }); s.watermark({ image: png(), tile: true }); s.background({ color: '#ffffee' }); s.overlay(fixture('chrome.pdf'), { behind: true })
  s.headerFooter({ slots: { tl: '{file}', bc: '{page} / {pages}', br: '{bates}' }, bates: { prefix: 'AB-', start: 7 } })
  assert.match(s.text(1), /2 \/ 2/); assert.match(s.text(1), /AB-000008/); assert.equal(s.search('GİZLİ').length, 2)
})
test('password protection and permissions', () => {
  const s = open(); s.setSecurity({ on: true, user: 'a,b=c', owner: 'öwner', allow: ['print'] }); const d = s.export()
  assert.throws(() => openPdf(d), { code: 'PASSWORD' }); assert.throws(() => openPdf(d, 'a'), { code: 'PASSWORD' })
  const u = new Session(d, { password: 'a,b=c' }); assert.equal(u.owner, false); assert.throws(() => u.editText(0, find(u, 'Hello'), []), /restricted/)
  assert.throws(() => openPdf(u.export()), { code: 'PASSWORD' }) // saving without the owner password keeps the protection
  const o = new Session(d, { password: 'öwner' }); assert.ok(o.owner); o.setSecurity({ on: false }); openPdf(o.export())
})
test('metadata, bookmarks, attachments, sanitise', () => {
  const s = open(); s.setMeta({ Title: 'Başlık' }); s.attach('n.txt', Buffer.from('hello')); s.setOutline([{ title: 'One', page: 0, down: [{ title: 'Child', page: 0 }] }, { title: 'Two', page: 0 }])
  const t = reopen(s); assert.equal(t.info().meta.Title, 'Başlık'); assert.equal(Buffer.from(t.attachment(t.attachments()[0].key)).toString(), 'hello')
  assert.deepEqual(t.outline().map(o => [o.title, o.down.length]), [['One', 1], ['Two', 0]])
  t.sanitize(); const u = reopen(t); assert.equal(u.attachments().length, 0); assert.equal(u.info().meta.Title, ''); assert.ok(open().autoOutline() >= 1)
})
test('links', () => {
  const s = open(); s.addLink(0, [10, 10, 60, 30], { uri: 'example.com' }); s.addLink(0, [10, 40, 60, 60], { page: 0 })
  let l = s.links(0); assert.equal(l[0].uri, 'https://example.com'); assert.equal(l[1].page, 0); s.updateLink(0, 0, { uri: 'https://x.org' }); assert.equal(s.links(0)[0].uri, 'https://x.org')
  s.deleteLink(0, 0); assert.equal(s.links(0).length, 1); assert.throws(() => s.addLink(0, [0, 0, 9, 9], { uri: 'javascript:alert(1)' }))
})
test('grayscale, compression and deskew', () => {
  const s = open(); s.addImage(0, [100, 400, 200, 450], png(900, 600)); s.grayscale(); const r = s.render(0, 1).data; for (let i = 0; i < r.length; i += 4) assert.ok(Math.abs(r[i] - r[i + 2]) < 3)
  const c = open(), noisy = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1200, 800], false), px = noisy.getPixels(); for (let i = 0, v = 1; i < px.length; i++) { v = v * 48271 % 2147483647; px[i] = (v & 63) + i / 14400 }
  c.addImage(0, [100, 400, 300, 530], new Uint8Array(noisy.asPNG())); const a = c.export().length; assert.equal(c.compress({ dpi: 100, quality: 50 }), 1); assert.ok(c.export().length < a / 4)
  const k = open(); k.mutate('t', () => k.transform(k.page(0), [Math.cos(0.05), Math.sin(0.05), -Math.sin(0.05), Math.cos(0.05), 0, 0])); assert.ok(Math.abs(skewAngle(k.page(0)) - 2.86) < 0.4, String(skewAngle(k.page(0)))); k.deskew(); assert.ok(Math.abs(skewAngle(k.page(0))) < 0.4)
})
test('content stream scanner copes with strings, dictionaries and inline images', () => {
  const s = 'q (a\\)b(c)) Tj <</A [1 2 (x])]>> BDC [(a) 1 (b)] TJ BI /W 1 ID \x00EI\xff EI Q 1 0 0 rg'
  assert.deepEqual([...operators(s)].map(o => o.op), ['q', 'Tj', 'BDC', 'TJ', 'BI', 'Q', 'rg'])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { Session } from '../src/engine/doc.js'
import * as X from '../src/engine/convert.js'
import { createIdentity, signPdf, verifyPdf, identityInfo } from '../src/engine/sign.js'

const data = fs.readFileSync(new URL('fixtures/chrome.pdf', import.meta.url)), open = () => new Session(data, { name: 'chrome.pdf' })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-')); test.after(() => fs.rmSync(tmp, { recursive: true }))
const text = async f => { const s = new Session(await X.fileToPdf(f), {}); return s.pages().map(i => s.text(i)).join('\n') }

test('Word, HTML, Markdown and text exports carry the content, and Word opens again', async () => {
  const s = open()
  for (const f of ['docx', 'html', 'md', 'txt', 'csv', 'xlsx', 'pptx']) await X.exportAs(s, f, { file: path.join(tmp, 'o.' + f) })
  const doc = strFromU8(unzipSync(fs.readFileSync(path.join(tmp, 'o.docx')))['word/document.xml'])
  assert.match(doc, /Hello world from Arial/); assert.match(doc, /Georgia/)
  assert.match(fs.readFileSync(path.join(tmp, 'o.md'), 'utf8'), /^# Invoice 2024/); assert.match(fs.readFileSync(path.join(tmp, 'o.html'), 'utf8'), /Invoice/)
  assert.match(strFromU8(unzipSync(fs.readFileSync(path.join(tmp, 'o.pptx')))['ppt/slides/slide1.xml']), /Futura text line/)
  assert.match(await text(path.join(tmp, 'o.docx')), /Hello world from Arial/)
  const png = await X.exportAs(s, 'png', { file: path.join(tmp, 'p.png'), dpi: 50 }); const im = new Session(await X.fileToPdf(png[0]), {}); assert.equal(im.images(0).length, 1)
})
test('tables become rows and columns', () => {
  const s = open(), rows = [['Item', 'Qty', 'Price'], ['Apple', '3', '1.234,50'], ['Pear', '12', '7,25']]
  rows.forEach((r, y) => r.forEach((t, x) => s.addText(0, { x: 60 + x * 150, y: 400 + y * 20, runs: [{ text: t, font: 'Helvetica', size: 11, color: [0, 0, 0] }] })))
  assert.deepEqual(X.tableOf(s, 0).slice(-3), rows)
  const sheet = strFromU8(unzipSync(X.toXlsx(s, [0]))['xl/worksheets/sheet1.xml']); assert.match(sheet, /<v>1234.5<\/v>/); assert.match(sheet, /<v>7.25<\/v>/)
  assert.equal(X.toNumber('007'), null); assert.equal(X.toNumber('1.234'), 1.234); assert.equal(X.toNumber('2024-01'), null)
})
test('compare reports exactly the changed words', () => {
  const a = open(), b = open(); b.replaceAll('lazy', 'sleepy'); const r = X.compare(a, b)[0]
  assert.equal(r.removedText, 'lazy'); assert.equal(r.addedText, 'sleepy'); assert.equal(X.compare(a, a)[0].visual, 0)
})
test('digital signature: valid when untouched, invalid after tampering, survives a second signer', () => {
  const p12 = createIdentity({ name: 'Çağrı Test', email: 'a@b.co', password: 'pw' }); assert.equal(identityInfo(p12, 'pw').name, 'Çağrı Test'); assert.throws(() => identityInfo(p12, 'no'), /password/)
  const one = signPdf(open().export(), { p12, password: 'pw', rect: [300, 600, 500, 660], reason: 'Approved' }), v = verifyPdf(one)[0]
  assert.ok(v.valid && v.whole && v.selfSigned, JSON.stringify(v)); assert.equal(v.signer, 'Çağrı Test')
  const two = verifyPdf(signPdf(one, { p12, password: 'pw' })); assert.deepEqual(two.map(x => [x.valid, x.whole]), [[true, false], [true, true]])
  const bad = Buffer.from(one); bad[bad.indexOf('Mozilla')] ^= 1; assert.equal(verifyPdf(bad)[0].valid, false)
  const s = new Session(one, { path: 'x.pdf' }); s.addAnnot(0, { type: 'Text', rect: [10, 10, 30, 30], contents: 'hi' }); const kept = verifyPdf(s.export())[0]; assert.ok(kept.valid && !kept.whole, JSON.stringify(kept))
})

// Runs every command of the app once with its default answers: node test/sweep.mjs [command ids] [--exe packaged app]
import { _electron } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import { once } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const at = process.argv.indexOf('--exe'), exe = at > 0 ? process.argv.splice(at, 2)[1] : null
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-sweep-'))
const file = path.join(tmp, 'a.pdf'), other = path.join(tmp, 'b.pdf'), out = path.join(tmp, 'out'); fs.mkdirSync(out)
for (const f of [file, other]) fs.copyFileSync(path.join(root, 'test/fixtures/chrome.pdf'), f)
fs.writeFileSync(path.join(tmp, 'page.html'), '<h1>From HTML</h1>')
const app = await _electron.launch({ ...(exe ? { executablePath: exe } : {}), args: [...(exe ? [] : [root]), file], env: { ...process.env, PDFEDITOR_DATA: path.join(tmp, 'profile'), PDFEDITOR_TEST: '1' } }), page = await app.firstWindow(); page.setDefaultTimeout(5000)
// file dialogs answer by themselves
await app.evaluate(({ dialog, shell }, { other, out, tmp }) => {
  shell.showItemInFolder = () => {}; globalThis.next = null; let n = 0
  dialog.showOpenDialog = async (...a) => { const o = a.at(-1); return { canceled: false, filePaths: [o.properties?.includes('openDirectory') ? out : globalThis.next || other] } }
  dialog.showSaveDialog = async (...a) => ({ canceled: false, filePath: out + '/' + n++ + '-' + (a.at(-1).defaultPath || 'x').split(/[\\/]/).pop() }); dialog.showMessageBox = async (...a) => ({ response: a.at(-1).buttons.length === 3 ? 1 : 1 })
}, { other, out, tmp })
await page.waitForSelector('.page canvas')
const bad = [], log = []; page.on('pageerror', e => bad.push(['page', e.message])); page.on('console', m => m.type() === 'error' && bad.push(['console', m.text()]))
const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<h1>From the web</h1>') }).listen(0, '127.0.0.1'); await once(server, 'listening'); const web = `http://127.0.0.1:${server.address().port}/`
const FILL = { merge: null, extract: { Pages: '1' }, certificate: { 'Full name': 'Ada', 'Password for the certificate file': 'secret1', 'Repeat password': 'secret1' }, protect: { 'Password to open (optional)': 'abc' }, redactText: { Text: 'lazy' }, signDigital: { 'Certificate password': 'secret1' }, web: { Address: web }, bates: {}, watermark: {} }
const PICK = { fromImages: path.join(root, 'build/icon.png'), addImage: path.join(root, 'build/icon.png') }
const only = process.argv.slice(2), ids = only.length ? only : ['fitPage', 'fitWidth', 'twoUp', 'twoUp', 'theme', 'theme', 'theme', 'properties', 'watermark', 'header', 'numbers', 'bates', 'background', 'overlay', 'insertBlank', 'insertFile', 'rotateR', 'rotateL', 'duplicate', 'deletePages', 'crop', 'flip', 'halves', 'deskew', 'extract', 'split', 'resize', 'nup', 'mix', 'export:docx', 'export:xlsx', 'export:pptx', 'export:png', 'export:html', 'export:txt', 'export:md', 'export:csv', 'extractImages', 'autoOutline', 'compress', 'grayscale', 'redactText', 'redactApply', 'clearAnnots', 'flatten', 'sanitize', 'formExport', 'formReset', 'repair', 'compare', 'saveAs', 'certificate', 'signDigital', 'verify', 'new', 'protect', 'saveAs', 'unprotect', 'settings', 'undo', 'redo', 'fromImages', 'addImage', 'stamp', 'merge', 'batch', 'web', 'ocr']
for (const id of ids) {
  const before = await page.evaluate(() => S.tabs.length); bad.length = 0
  const p12 = fs.readdirSync(out).find(f => f.endsWith('.p12')); if (id === 'signDigital') await app.evaluate((_, f) => { globalThis.next = f }, path.join(out, p12))
  if (PICK[id]) await app.evaluate((_, f) => { globalThis.next = f }, PICK[id])
  await page.evaluate(id => { document.querySelectorAll('.toast').forEach(t => t.remove()); window.done = false; command(id).finally(() => window.done = true) }, id)
  for (let k = 0; k < (id === 'ocr' ? 300 : 60) && !await page.evaluate(() => window.done); k++) {
    const d = page.locator('dialog[open]')
    if (await d.count()) {
      const err = await d.locator('.err').allTextContents(); if (err.join('') && k > 2) { bad.push(['dialog', err.join(' ')]); await page.keyboard.press('Escape'); await page.waitForTimeout(100); continue }
      for (const [l, v] of Object.entries(FILL[id] || {})) { const i = d.locator(`label:has-text("${l}") input`).first(); if (await i.count()) await i.fill(v) }
      const f = d.locator('label:has-text("Certificate (") button'); if (id === 'signDigital' && await f.count()) await f.click()
      const add = d.locator('button:has-text("Add files")'); if (k === 0 && await add.count()) { await add.click(); await page.waitForTimeout(150); await add.click(); await page.waitForTimeout(150) }
      const all = d.locator('label:has-text("Include pages that already") input'); if (await all.count()) await all.check()
      await page.waitForTimeout(50); await d.locator('button[type=submit]').click().catch(() => {})
    }
    await page.waitForTimeout(150)
  }
  if (!await page.evaluate(() => window.done)) { bad.push(['hang', '']); await page.keyboard.press('Escape') }
  await app.evaluate(() => { globalThis.next = null })
  const t = await page.evaluate(() => [...document.querySelectorAll('.toast')].map(t => (t.classList.contains('bad') ? 'BAD ' : '') + t.textContent).join(' | ')), r = `${id}: ${t}${bad.length ? '  ' + JSON.stringify(bad) : ''}`; log.push([r, bad.length || t.includes('BAD')]); console.log(r)
  while (await page.evaluate(() => S.tabs.length) > before) { await page.evaluate(() => command('closeTab')); await page.waitForTimeout(150) }
  await page.evaluate(() => { if (S.alt === 'compare') document.querySelector('#alt .bar button').click() })
}
console.log(fs.readdirSync(out).map(f => `${f} ${fs.statSync(path.join(out, f)).size}`).join('\n')); const n = log.filter(l => l[1]).length; console.log(n ? `${n} FAILED` : 'Sweep ok')
await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows may still hold the profile */ }; server.closeAllConnections(); server.close(); process.exitCode = n ? 1 : 0

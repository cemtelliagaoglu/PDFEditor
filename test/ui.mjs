// Drives the real app: node test/ui.mjs [screenshot folder] [path to a packaged executable]
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), shots = process.argv[2], exe = process.argv[3], tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ui-'))
const file = path.join(tmp, 'sample.pdf'); fs.copyFileSync(path.join(root, 'test/fixtures/chrome.pdf'), file)
const app = await _electron.launch({ ...(exe ? { executablePath: exe } : {}), args: [...(exe ? [] : [root]), file], env: { ...process.env, PDFEDITOR_DATA: path.join(tmp, 'profile') } })
const page = await app.firstWindow(), errors = []; page.setDefaultTimeout(8000)
page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push(m.text()))
let n = 0, box; const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${String(++n).padStart(2, '0')}-${name}.png`) }) }
const mode = m => page.click(`[data-mode=${m}]`), tool = t => page.click(`#ribbon [title="${t}"]`), settle = () => page.waitForTimeout(500)
const at = async () => { await page.evaluate(() => { document.querySelector('#view').scrollTop = 0 }); await settle(); box = await page.locator('.page').first().boundingBox(); box.k = box.width / 794 } // positions below are for a page 794 px wide
const save = async () => { await page.click('#ribbon [title=Save]'); await page.waitForSelector('.tab.dirty', { state: 'detached' }); const { Session } = await import('../src/engine/doc.js'); return new Session(fs.readFileSync(file), { path: file }) }
try {
  await page.waitForSelector('.page canvas'); await settle(); await shot('open')
  // edit text in place
  await mode('edit'); await page.waitForSelector('.block'); await shot('edit')
  await page.click('.block >> nth=1'); await page.waitForSelector('.editor'); await page.keyboard.press('End'); await page.keyboard.type(' plus şığ'); await settle(); await shot('typing')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'); await page.waitForSelector('.editor', { state: 'detached' }); await settle(); await shot('edited')
  let s = await save(); const b = s.blocks(0).find(b => b.text.includes('plus şığ')); assert.ok(b, 'typed text is saved'); assert.match(b.runs[0].font, /ArialMT/)
  // add text
  await tool('Add text'); await at(); await page.mouse.click(box.x + 120 * box.k, box.y + 460 * box.k); await page.waitForSelector('.editor'); await page.keyboard.type('Brand new line'); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'); await page.waitForSelector('.editor', { state: 'detached' })
  // draw, save, place and move a signature
  await mode('sign'); await page.click('text=New signature >> nth=-1'); const pad = await page.locator('canvas.pad').boundingBox()
  await page.mouse.move(pad.x + 60, pad.y + 120); await page.mouse.down(); for (let i = 0; i < 40; i++) await page.mouse.move(pad.x + 60 + i * 7, pad.y + 110 + Math.sin(i / 2.2) * 45); await page.mouse.up()
  await page.fill('dialog input[type=text],dialog label:has-text("Label") input', 'Me'); await shot('signature-dialog'); await page.click('dialog button[type=submit]'); await page.waitForSelector('dialog', { state: 'detached' })
  await at(); await page.mouse.move(box.x + 300 * box.k, box.y + 560 * box.k); await settle(); await page.mouse.click(box.x + 300 * box.k, box.y + 560 * box.k); await page.waitForSelector('.obj.annot'); await settle(); await shot('signed')
  await page.waitForSelector('.sig'); await page.click('.sig [title=Edit]'); await page.fill('dialog label:has-text("Label") input', 'Renamed'); await page.click('dialog button[type=submit]'); await page.waitForSelector('.sig >> text=Renamed')
  s = await save(); const sig = s.annots(0).find(a => a.name === 'Signature'); assert.ok(sig, 'signature is saved'); assert.match(s.text(0), /Brand new line/)
  // the other sections
  await mode('annotate'); await tool('Highlight'); await at(); await page.mouse.move(box.x + 60 * box.k, box.y + 68 * box.k); await page.mouse.down(); await page.mouse.move(box.x + 200 * box.k, box.y + 72 * box.k, { steps: 5 }); await page.mouse.up(); await page.waitForFunction(() => document.querySelectorAll('.obj.annot').length === 2); await tool('Box'); await at(); await page.mouse.move(box.x + 80 * box.k, box.y + 300 * box.k); await page.mouse.down(); await page.mouse.move(box.x + 220 * box.k, box.y + 360 * box.k, { steps: 5 }); await page.mouse.up(); await page.waitForFunction(() => document.querySelectorAll('.obj.annot').length === 3); await settle(); await shot('annotate')
  await mode('forms'); await tool('Text field'); await at(); await page.mouse.move(box.x + 80 * box.k, box.y + 400 * box.k); await page.mouse.down(); await page.mouse.move(box.x + 280 * box.k, box.y + 425 * box.k, { steps: 5 }); await page.mouse.up(); await page.fill('dialog label:has-text("Name") input', 'Full name'); await page.click('dialog button[type=submit]'); await page.waitForSelector('.obj.widget'); await mode('view'); await page.fill('.field', 'Ada Lovelace'); await page.keyboard.press('Enter'); await settle(); await shot('form')
  await mode('pages'); await page.waitForSelector('.grid .thumb'); await page.click('.grid .thumb'); await tool('Duplicate'); await page.waitForFunction(() => document.querySelectorAll('.grid .thumb').length === 2); await settle(); await shot('pages')
  await mode('convert'); await shot('convert'); await mode('protect'); await tool('Password'); await shot('dialog'); await page.keyboard.press('Escape'); await mode('tools'); await mode('ai'); await shot('ai')
  await mode('view'); await tool('Find'); await page.fill('#find input[type=text]', 'lazy'); await page.waitForSelector('.hit'); await shot('find'); await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'dark' }); await mode('edit'); await settle(); await shot('dark')
  s = await save(); assert.equal(s.doc.countPages(), 2); assert.equal(s.exportForm()['Full name'], 'Ada Lovelace')
  await mode('sign'); await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }) }); await page.click('.sig [title=Delete]'); await page.waitForSelector('.sig', { state: 'detached' })
  assert.deepEqual(errors, []); console.log('UI ok')
} catch (e) { if (shots) await page.screenshot({ path: path.join(shots, 'fail.png') }); console.error(errors); throw e } finally { await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows may still hold the profile */ } }

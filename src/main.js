import { app, BrowserWindow, Menu, MessageChannelMain, dialog, ipcMain, nativeTheme, safeStorage, shell, utilityProcess, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url)), mac = process.platform === 'darwin'
if (process.env.PDFEDITOR_DATA) app.setPath('userData', process.env.PDFEDITOR_DATA) // tests run against a throwaway profile
const data = f => path.join(app.getPath('userData'), f)
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(data(f), 'utf8')) } catch { return d } }
const writeJson = (f, v) => { const p = data(f); fs.writeFileSync(p + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(p + '.tmp', p) }

let win, engine, pending = [], ready = false, mayClose = false
const send = (ch, ...a) => win?.webContents.send(ch, ...a)
const openPath = p => { if (ready) send('open-file', p); else pending.push(p) }
const fromArgs = argv => argv.slice(1).filter(a => !a.startsWith('-') && /\.\w+$/.test(a) && !/\.(js|asar|exe)$/i.test(a) && fs.existsSync(a)).map(a => path.resolve(a))

if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', (e, argv) => { fromArgs(argv).forEach(openPath); if (win) { win.isMinimized() && win.restore(); win.focus() } })
app.on('open-file', (e, p) => { e.preventDefault(); openPath(p); if (app.isReady() && !win) createWindow() })
app.on('window-all-closed', () => { engine?.kill(); app.quit() })

function connectEngine() {
  engine = utilityProcess.fork(path.join(here, 'engine/worker.js'), [], { serviceName: 'PDF engine', stdio: process.env.PDFEDITOR_DATA ? 'inherit' : 'ignore' })
  const { port1, port2 } = new MessageChannelMain()
  engine.postMessage('connect', [port1])
  win.webContents.postMessage('engine', null, [port2])
  const mine = engine
  engine.on('exit', code => { if (mine === engine && win && !mayClose && code !== 0) send('engine-crashed') })
}

function createWindow() {
  const b = readJson('window.json', { width: 1360, height: 880 })
  win = new BrowserWindow({
    ...b, minWidth: 900, minHeight: 600, show: false, title: 'PDFEditor', backgroundColor: nativeTheme.shouldUseDarkColors ? '#17191c' : '#f7f7f5',
    titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 14 }, titleBarOverlay: mac ? true : overlay(),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
  })
  win.loadFile(path.join(here, 'ui/index.html'), process.env.PDFEDITOR_TEST ? { search: 'test' } : undefined)
  win.webContents.on('did-finish-load', () => { engine?.kill(); connectEngine() })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.once('ready-to-show', () => win.show())
  win.on('close', e => { if (mayClose) return; e.preventDefault(); writeJson('window.json', win.getNormalBounds()); ready ? send('close-request') : (mayClose = true, win.close()) })
  win.on('closed', () => { win = null })
}
const overlay = () => nativeTheme.shouldUseDarkColors ? { color: '#17191c', symbolColor: '#e8e6e1', height: 42 } : { color: '#f7f7f5', symbolColor: '#24272b', height: 42 }
nativeTheme.on('updated', () => { if (!mac) win?.setTitleBarOverlay(overlay()) })

const cmd = (label, id, accelerator, extra) => ({ label, accelerator, click: () => send('command', id), ...extra })
function buildMenu() {
  const sep = { type: 'separator' }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: app.name, submenu: [{ role: 'about' }, sep, cmd('Settings…', 'settings', 'Cmd+,'), sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [cmd('New Blank PDF', 'new', 'CmdOrCtrl+N'), cmd('Open…', 'open', 'CmdOrCtrl+O'), cmd('Combine Files…', 'merge'), cmd('PDF from Web Page…', 'web'), sep, cmd('Save', 'save', 'CmdOrCtrl+S'), cmd('Save As…', 'saveAs', 'CmdOrCtrl+Shift+S'), cmd('Export…', 'export', 'CmdOrCtrl+E'), sep, cmd('Properties…', 'properties', 'CmdOrCtrl+D'), cmd('Print…', 'print', 'CmdOrCtrl+P'), sep, cmd('Close Tab', 'closeTab', 'CmdOrCtrl+W'), ...(mac ? [] : [cmd('Settings…', 'settings', 'Ctrl+,'), sep, { role: 'quit' }])] },
    // Undo and redo go to the page; the window falls back to text undo while typing.
    { label: 'Edit', submenu: [cmd('Undo', 'undo', 'CmdOrCtrl+Z'), cmd('Redo', 'redo', mac ? 'Cmd+Shift+Z' : 'Ctrl+Y'), sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, sep, cmd('Find…', 'find', 'CmdOrCtrl+F'), cmd('Find and Replace…', 'replace', mac ? 'Cmd+Alt+F' : 'Ctrl+H')] },
    { label: 'View', submenu: [cmd('Zoom In', 'zoomIn', 'CmdOrCtrl+Plus'), cmd('Zoom Out', 'zoomOut', 'CmdOrCtrl+-'), cmd('Actual Size', 'zoom100', 'CmdOrCtrl+0'), cmd('Fit Width', 'fitWidth', 'CmdOrCtrl+1'), cmd('Fit Page', 'fitPage', 'CmdOrCtrl+2'), sep, cmd('Two Pages', 'twoUp'), cmd('Day / Sepia / Night', 'theme'), cmd('Present', 'present', 'F5'), cmd('Read Aloud', 'speak'), sep, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'PDFEditor on GitHub', click: () => shell.openExternal('https://github.com/cemtelliagaoglu/PDFEditor') }] }
  ]))
}

const withHidden = async (load, fn) => { // off-screen page for printing and web capture; no access to the app
  const w = new BrowserWindow({ show: false, width: 1200, height: 1600, webPreferences: { sandbox: true, partition: 'hidden', javascript: true } })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try { await load(w); return await fn(w) } finally { if (!w.isDestroyed()) w.destroy() }
}
const FILTERS = { pdf: ['PDF', ['pdf']], any: ['Documents', ['pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'csv', 'html', 'htm', 'txt', 'md', 'epub', 'xps', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'webp']], image: ['Images', ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'webp']], cert: ['Certificates', ['p12', 'pfx']], json: ['Form data', ['json']] }
const filters = l => (l || []).map(f => FILTERS[f] ? { name: FILTERS[f][0], extensions: FILTERS[f][1] } : { name: f.toUpperCase(), extensions: [f] })

const ipc = {
  ready() { ready = true; const p = [...pending, ...fromArgs(process.argv)]; pending = []; return { files: p, platform: process.platform, version: app.getVersion(), recents: readJson('recents.json', []).filter(f => fs.existsSync(f)), cache: app.getPath('userData') } },
  async pick({ types, multi, folder }) { const r = await dialog.showOpenDialog(win, { filters: folder ? undefined : filters(types), properties: [folder ? 'openDirectory' : 'openFile', ...(folder ? ['createDirectory'] : []), ...(multi ? ['multiSelections'] : [])] }); return r.canceled ? null : multi ? r.filePaths : r.filePaths[0] },
  async saveTo({ name, type }) { const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: filters([type]) }); return r.canceled ? null : r.filePath },
  async ask({ message, detail, buttons, cancel = 0 }) { return (await dialog.showMessageBox(win, { type: 'question', message, detail, buttons, defaultId: buttons.length - 1, cancelId: cancel })).response },
  readFile: p => new Uint8Array(fs.readFileSync(p)),
  writeFile({ path: p, data: d }) { fs.writeFileSync(p, d) },
  recent(p) { app.addRecentDocument(p); const l = [p, ...readJson('recents.json', []).filter(x => x !== p)].slice(0, 12); writeJson('recents.json', l); return l },
  signatures: () => readJson('signatures.json', []),
  saveSignatures: l => writeJson('signatures.json', l),
  settings() { const s = readJson('settings.json', {}); return { ...s, key: undefined, hasKey: !!s.key } },
  saveSettings({ key, ...rest }) { const s = { ...readJson('settings.json', {}), ...rest }; if (key !== undefined) { if (key && !safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure storage for the key'); s.key = key ? safeStorage.encryptString(key).toString('base64') : undefined } delete s.hasKey; writeJson('settings.json', s) },
  apiKey() { const k = readJson('settings.json', {}).key; return k ? safeStorage.decryptString(Buffer.from(k, 'base64')) : '' },
  reveal: p => shell.showItemInFolder(p),
  external: u => /^(https?|mailto|tel):/i.test(u) ? shell.openExternal(u) : undefined,
  webToPdf: ({ url, file }) => {
    if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url
    return withHidden(w => file ? w.loadFile(file) : w.loadURL(url), async w => { await new Promise(r => setTimeout(r, 800)); return new Uint8Array(await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })) })
  },
  async print({ images, size }) { // [Uint8Array png]
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'pdfeditor-print-'))
    try {
      images.forEach((d, i) => fs.writeFileSync(path.join(dir, i + '.png'), d))
      fs.writeFileSync(path.join(dir, 'p.html'), `<style>@page{margin:0}html,body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain;break-after:page}img:last-child{break-after:auto}</style>${images.map((_, i) => `<img src="${i}.png">`).join('')}`)
      return await withHidden(w => w.loadFile(path.join(dir, 'p.html')), w => new Promise((ok, no) => w.webContents.print({ printBackground: true, margins: { marginType: 'none' }, landscape: size[0] > size[1] }, (done, why) => done || /cancel/i.test(why) ? ok(done) : no(new Error(why)))))
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  },
  restartEngine() { const old = engine; engine = null; old?.kill(); connectEngine() },
  close() { mayClose = true; win.close() },
  title(t) { win.setTitle(t); if (mac) win.setDocumentEdited(t.startsWith('•')) }
}
ipcMain.handle('call', (e, method, arg) => { if (e.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(ipc, method)) throw new Error('Not allowed'); return ipc[method](arg) })

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, p, cb) => cb(p === 'clipboard-sanitized-write' || p === 'fullscreen'))
  session.fromPartition('hidden').setPermissionRequestHandler((wc, p, cb) => cb(false))
  buildMenu(); createWindow()
})
app.on('activate', () => { if (!win) createWindow() })

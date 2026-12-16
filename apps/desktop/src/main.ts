import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, Menu, nativeTheme, screen, type MenuItemConstructorOptions } from 'electron';
import { join, dirname } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { setSink, withRunContext, log } from '@pnr/core';
import { openDb, defaultDataDir, acquireLock, releaseLock, renewLock, HEARTBEAT_MS } from '@pnr/store';
import { ingestAll, setCuratedRoutes } from '@pnr/feed';
import { enrichPending } from '@pnr/reader';
import { resolveProvider, readSettings, writeSetting, type Provider } from '@pnr/ai';
import { runDaily, runFlashCheck, runWatch, rewriteDigest, getReport, startReport, askReport, recoverReports, askAssistant, getChat, listChats, deleteChat, recoverAssistant,
         confirmAction, rejectAction, undoAction, allowTool, getAgentMode, setAgentMode, type AgentMode, type NavTarget,
         type AssistantEvent, type AssistantAskInput, type ReportEvent, type ReportStartInput, type RunOptions, type RunResult,
         translateItems, translateSettings } from '@pnr/generate';
import { createApi } from './ipc.ts';
import { socialApi, applyRssHubConfig } from './social.ts';
import { buildToolbox } from './agent-tools.ts';
import { enableSchedule, disableSchedule, scheduleState, recentRuns, refreshSchedule, setWake } from './schedule.ts';
import { createUpdater } from './updater.ts';
import { registerExport } from './export.ts';
import { uninstall } from './uninstall.ts';
import zhCN from '../../renderer/src/locales/zh-CN.json';
import en from '../../renderer/src/locales/en.json';

// `productName` controls packaged builds. This keeps development builds from
// showing the workspace package name in the menu bar and About panel.
app.setName('所闻');

// One app, one window. A second launch hands focus to the running instance and
// exits before it can open the database or start fetching on its own.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

const DATA_DIR = process.env['PNR_DATA_DIR'] ?? defaultDataDir();
const db = openDb(join(DATA_DIR, 'newsroom.db'));

// Structured events go to the database as the worker's do, so run history and
// the recall audit's cost figures include what was run from the window.
// A month is kept; the console still gets everything during development.
db.prepare('DELETE FROM events WHERE at < ?').run(Date.now() - 30 * 864e5);
const insEvent = db.prepare(
  `INSERT INTO events (run_id, at, event, stage, phase, entity_type, entity_id, outcome, reason_code, reason_detail, elapsed_ms, attrs_json)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
setSink((e) => {
  if (!app.isPackaged) console.log(`[${new Date().toISOString()}] ${e.event} ${e.phase ?? ''} ${e.attrs ? JSON.stringify(e.attrs) : ''}`);
  try {
    insEvent.run(e.runId ?? null, Date.now(), e.event, e.stage ?? null, e.phase ?? null, e.entityType ?? null, e.entityId ?? null,
                 e.outcome ?? null, e.reasonCode ?? null, e.reasonDetail ?? null, e.elapsedMs ?? null, e.attrs ? JSON.stringify(e.attrs) : null);
  } catch { /* logging must never break a run */ }
});
const api = createApi(db, DATA_DIR);
recoverAssistant(db);
recoverReports(db);

seedCatalogue();
applyRssHubConfig(db);
const routes = bundled('rsshub-routes.json');
if (routes) setCuratedRoutes(JSON.parse(readFileSync(routes, 'utf8')));

let win: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;

/** Loads the renderer; `view` picks a window other than the main one. */
function load(target: BrowserWindow, view?: string): void {
  const built = join(__dirname, 'renderer', 'index.html');
  if (existsSync(built)) void target.loadFile(built, view ? { hash: view } : {});
  else void target.loadURL(`http://localhost:5173/${view ? `#${view}` : ''}`);
  // External links open in the real browser, never inside the app: new-window
  // requests (article links carry target=_blank) and in-place navigation alike.
  target.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  target.webContents.on('will-navigate', (e, url) => {
    if (url === target.webContents.getURL()) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
}
const preload = { preload: join(__dirname, 'preload.cjs'), sandbox: false, contextIsolation: true };
/** The reading surface colour (tokens.css --bg), so no other colour shows while a window loads. */
const paper = (): string => (nativeTheme.shouldUseDarkColors ? '#17171a' : '#ffffff');
/** Sends to every open window, e.g. a setting changed in the Settings window. */
const broadcast = (channel: string, ...args: unknown[]): void => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, ...args);
};

/** The main window opens at 1440×1000 — wide enough for sidebar, list, article and
 *  a docked assistant side by side — or, on a smaller screen, as large as fits
 *  with the same proportions. */
function defaultSize(): { width: number; height: number } {
  const W = 1440, H = 1000;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const scale = Math.min(1, (area.width - 40) / W, (area.height - 40) / H);
  return { width: Math.round(W * scale), height: Math.round(H * scale) };
}

function createWindow(): void {
  win = new BrowserWindow({
    // minWidth keeps a docked assistant (320) beside a one-column workspace (400): App.tsx never floats it.
    ...defaultSize(), minWidth: 760, minHeight: 520,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: paper(),
    webPreferences: preload
  });
  load(win);
  win.on('closed', () => {
    for (const controller of [...assistantRequests.values(), ...reportRequests.values()]) controller.abort();
    assistantRequests.clear(); reportRequests.clear();
    win = null;
  });
}

/** Settings is its own window, as on every Mac app: ⌘, opens or focuses it. */
function openSettings(section?: string): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (section) settingsWin.webContents.send('app:command', `section:${section}`);
    settingsWin.show(); settingsWin.focus(); return;
  }
  settingsWin = new BrowserWindow({
    width: 720, height: 580, minWidth: 620, minHeight: 440,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 },
    minimizable: false, fullscreenable: false, show: false,
    backgroundColor: paper(),
    webPreferences: preload
  });
  load(settingsWin, section ? `settings:${section}` : 'settings');
  settingsWin.once('ready-to-show', () => settingsWin?.show());
  settingsWin.on('closed', () => { settingsWin = null; });
}
ipcMain.handle('app:openSettings', (_e, section?: string) => openSettings(section));

// ── software updates (updater.ts) ───────────────────────────────────────────
const updater = createUpdater({
  read: (key) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value,
  write: (key, value) => writeSetting(db, key, value),
  texts: () => (uiLanguage().resolved === 'en' ? en : zhCN).update,
  window: () => win,
  broadcast: (state) => broadcast('app:update', state),
  log: (event, attrs) => log({ event, ...(attrs ? { attrs } : {}) })
});
ipcMain.handle('app:updateState', () => updater.state());
ipcMain.handle('app:checkForUpdates', () => updater.check(true));
ipcMain.handle('app:setAutoUpdate', (_e, on: boolean) => updater.setAuto(on === true));
ipcMain.handle('app:installUpdate', () => updater.install());
ipcMain.handle('app:broadcast', (e, command: string) => {
  for (const w of BrowserWindow.getAllWindows()) if (w.webContents !== e.sender) w.webContents.send('app:command', command);
});


registerExport({ db, dataDir: DATA_DIR, texts: () => (uiLanguage().resolved === 'en' ? en : zhCN).export, locale: () => uiLanguage().resolved });

ipcMain.handle('app:copyText', (_e, text: string) => clipboard.writeText(String(text)));

/** A native confirmation sheet on the asking window; resolves true for the confirming button. */
ipcMain.handle('app:confirm', async (e, opts: { message: string; detail?: string; confirm: string; cancel: string; destructive?: boolean }) => {
  const owner = BrowserWindow.fromWebContents(e.sender);
  const options = { type: 'warning' as const, message: String(opts.message), detail: opts.detail ? String(opts.detail) : '',
    buttons: [String(opts.confirm), String(opts.cancel)], defaultId: opts.destructive ? 1 : 0, cancelId: 1 };
  const { response } = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
  return response === 0;
});

/** A native context menu; resolves with the chosen item's id, or null. */
ipcMain.handle('app:contextMenu', (e, items: { id?: string; label?: string; enabled?: boolean; checked?: boolean; separator?: boolean }[]) =>
  new Promise<string | null>((resolve) => {
    let chosen: string | null = null;
    const template: MenuItemConstructorOptions[] = items.map((i) => i.separator ? { type: 'separator' } : {
      label: i.label ?? '', enabled: i.enabled !== false,
      ...(i.checked !== undefined ? { type: 'checkbox' as const, checked: i.checked } : {}),
      click: () => { chosen = i.id ?? null; }
    });
    const owner = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    Menu.buildFromTemplate(template).popup({ ...(owner ? { window: owner } : {}), callback: () => setTimeout(() => resolve(chosen), 0) });
  }));

app.whenReady().then(() => {
  setDevDockIcon();
  installApplicationMenu();
  app.setAboutPanelOptions({
    applicationName: '所闻',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 yb311'
  });
  createWindow();
  updater.start();
  void refreshSchedule(db, DATA_DIR).catch(() => undefined);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ── interface language ──────────────────────────────────────────────────────
// Stored as 'system' | 'zh-CN' | 'en'. "Match system" is resolved here, where
// the OS languages are known; anything Chinese gets Chinese, the rest English.
type UiChoice = 'system' | 'zh-CN' | 'en';
const UI_LANGUAGE_KEY = 'ui.language';
function uiLanguage(): { choice: UiChoice; resolved: 'zh-CN' | 'en' } {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(UI_LANGUAGE_KEY) as { value: string } | undefined;
  const choice = (row?.value === 'zh-CN' || row?.value === 'en' ? row.value : 'system') as UiChoice;
  const system = app.getPreferredSystemLanguages()[0] ?? app.getLocale();
  return { choice, resolved: choice === 'system' ? (system.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en') : choice };
}
ipcMain.handle('app:uiLanguage', () => uiLanguage());
function setUiLanguage(choice: UiChoice): ReturnType<typeof uiLanguage> {
  writeSetting(db, UI_LANGUAGE_KEY, choice === 'zh-CN' || choice === 'en' ? choice : 'system');
  installApplicationMenu();
  broadcast('app:uiLanguage', uiLanguage().resolved);
  return uiLanguage();
}
ipcMain.handle('app:setUiLanguage', (_e, choice: UiChoice) => setUiLanguage(choice));

/** The menu, from the same dictionaries as the window. */
function installApplicationMenu(): void {
  const m = (uiLanguage().resolved === 'en' ? en : zhCN).menu;
  const tabs = (uiLanguage().resolved === 'en' ? en : zhCN).tabs;
  const send = (command: string) => () => win?.webContents.send('app:command', command);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: '所闻',
      submenu: [
        { role: 'about', label: m.about },
        { label: m.checkForUpdates, click: () => void updater.check(true) },
        { type: 'separator' },
        { label: m.settings, accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
        { type: 'separator' },
        { role: 'services', label: m.services },
        { type: 'separator' },
        { role: 'hide', label: m.hide },
        { role: 'hideOthers', label: m.hideOthers },
        { role: 'unhide', label: m.unhide },
        { type: 'separator' },
        { label: m.uninstall, click: () => void uninstall({
          db, dataDir: DATA_DIR, window: () => win,
          texts: () => (uiLanguage().resolved === 'en' ? en : zhCN).uninstall,
          backup: send('backup')
        }) },
        { role: 'quit', label: m.quit }
      ]
    },
    { label: m.file, submenu: [
      { label: m.subscribe, accelerator: 'CmdOrCtrl+N', click: send('subscribe') },
      { type: 'separator' },
      { label: m.exportAs, submenu: [
        { label: m.exportPdf, click: send('export:pdf') },
        { label: m.exportMarkdown, click: send('export:markdown') },
        { label: m.exportHtml, click: send('export:html') }
      ] },
      { label: m.exportOpml, click: send('exportOpml') },
      { label: m.backup, click: send('backup') },
      { type: 'separator' },
      { role: 'close', label: m.close }
    ] },
    {
      label: m.edit,
      submenu: [
        { role: 'undo', label: m.undo }, { role: 'redo', label: m.redo },
        { type: 'separator' },
        { role: 'cut', label: m.cut }, { role: 'copy', label: m.copy },
        { role: 'paste', label: m.paste }, { role: 'selectAll', label: m.selectAll }
      ]
    },
    { label: m.view, submenu: [
      ...(['today', 'flashes', 'watches', 'read'] as const).map((id, i) => ({ label: tabs[id], accelerator: `CmdOrCtrl+${i + 1}`, click: send(id) })),
      { type: 'separator' as const },
      { label: m.sidebar, accelerator: 'CmdOrCtrl+Ctrl+S', click: send('sidebar') },
      { label: m.assistant, accelerator: 'CmdOrCtrl+J', click: send('assistant') },
      { label: m.search, accelerator: 'CmdOrCtrl+F', click: send('search') },
      { label: m.translate, accelerator: 'Shift+CmdOrCtrl+T', click: send('translate') },
      { label: m.refresh, accelerator: 'CmdOrCtrl+R', click: send('refresh') },
      { label: m.updateAll, accelerator: 'Shift+CmdOrCtrl+R', click: send('updateAll') },
      { label: m.regenerateAll, accelerator: 'Alt+Shift+CmdOrCtrl+R', click: send('regenerateAll') },
      { role: 'togglefullscreen', label: m.fullscreen }
    ] },
    {
      label: m.window,
      submenu: [
        { role: 'minimize', label: m.minimize },
        { role: 'zoom', label: m.zoom },
        { type: 'separator' },
        { role: 'front', label: m.front }
      ]
    }
  ]));
}

/** Unpackaged runs (`npm run dev`) get the generic Electron dock icon, because
 *  there is no bundle Info.plist to read `assets/icon.icns` from. Set it by
 *  hand so the app looks like itself while developing. A packaged build takes
 *  the icon from the bundle and skips this. */
function setDevDockIcon(): void {
  if (app.isPackaged || process.platform !== 'darwin') return;
  const icon = join(__dirname, '../../../assets/icon.png');
  if (existsSync(icon)) app.dock?.setIcon(icon);
}

/**
 * Merges the bundled catalogue into the database on every launch. A fresh
 * install gets every source, with `featured` ones switched on so there is
 * something to read immediately. Later versions add their new sources
 * (switched off) and refresh catalogue sources — including where and how they
 * are fetched, so a source that moved (Reuters, 2026-11) follows — but
 * never change which sources the person has switched on or off.
 */
/** Bundled data files: next to the build in a package, in catalogs/data in the repo. */
function bundled(name: string): string | undefined {
  return [join(__dirname, '../catalogs', name), join(dirname(__dirname), '../../catalogs/data', name)].find(existsSync);
}

function seedCatalogue(): void {
  const fresh = (db.prepare('SELECT COUNT(*) c FROM sources').get() as { c: number }).c === 0;
  const path = bundled('feeds.json');
  if (!path) return;
  const feeds = JSON.parse(readFileSync(path, 'utf8')) as any[];
  const scoresPath = bundled('source-scores.json');
  const scores = new Map<string, Record<string, number>>(scoresPath
    ? (JSON.parse(readFileSync(scoresPath, 'utf8')) as { id: string; scores: Record<string, number> }[]).map((r) => [r.id, r.scores])
    : []);
  const upsert = db.prepare(
    `INSERT INTO sources (id,kind,name,domain,url,category,lang,country,trust,enabled,date_hydration,added_by,created_at,scores_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,'catalog',?,?)
     ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, url = excluded.url, name = excluded.name, domain = excluded.domain,
       category = excluded.category, country = excluded.country, scores_json = excluded.scores_json
     WHERE sources.added_by = 'catalog'`);
  const now = Date.now();
  db.transaction(() => {
    for (const f of feeds) {
      const s = scores.get(f.id);
      upsert.run(f.id, f.kind, f.name, f.domain ?? null, f.url, f.category ?? null, f.lang ?? null,
                 f.country ?? null, f.trust, fresh && f.featured ? 1 : 0, f.dateHydration ?? null, now,
                 s ? JSON.stringify(s) : null);
    }
    // Sources dropped from the catalogue (their feeds are gone) stop being offered.
    // One that is subscribed, used by a watch or has articles stays as it is.
    db.prepare(`DELETE FROM sources WHERE added_by = 'catalog' AND enabled = 0 AND id NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM items WHERE source_id = sources.id)
      AND NOT EXISTS (SELECT 1 FROM watch_sources WHERE source_id = sources.id)`).run(JSON.stringify(feeds.map((f) => f.id)));
  })();
}

// ── IPC ────────────────────────────────────────────────────────────────────
const handle = <K extends keyof ReturnType<typeof createApi>>(name: K): void => {
  ipcMain.handle(`api:${String(name)}`, (_e, ...args: unknown[]) => (api[name] as any)(...args));
};
for (const k of Object.keys(api) as (keyof typeof api)[]) handle(k);

// Links come from feeds and search results; only web pages are handed to the system.
ipcMain.handle('app:openExternal', (_e, url: string) => { if (/^https?:\/\//i.test(String(url))) return shell.openExternal(String(url)); });

let refreshing = false;
/** 阅读 ↻: fetch every subscribed source, then extract what is new. */
async function refreshFeeds(): Promise<Record<string, unknown>> {
  if (refreshing) return { busy: true };
  if (!acquireLock(db, 'fetch')) return { busy: true };
  refreshing = true;
  const beat = setInterval(() => renewLock(db, 'fetch'), HEARTBEAT_MS);
  const runId = `run-${Date.now()}`;
  db.prepare('INSERT INTO runs (id, kind, started_at) VALUES (?, ?, ?)').run(runId, 'fetch', Date.now());
  try {
    const r = await ingestAll(db, 8, { dataDir: DATA_DIR });
    win?.webContents.send('app:progress', { phase: 'extract' });
    const e = await enrichPending(db, DATA_DIR, 40, 5);
    db.prepare("UPDATE runs SET finished_at=?, outcome='ok', stats_json=? WHERE id=?")
      .run(Date.now(), JSON.stringify({ ...r, ...e }), runId);
    return { busy: false, ...r, enriched: e };
  } catch (err) {
    db.prepare("UPDATE runs SET finished_at=?, outcome='failed', stats_json=? WHERE id=?")
      .run(Date.now(), JSON.stringify({ error: String(err) }), runId);
    return { busy: false, error: String(err) };
  } finally { clearInterval(beat); refreshing = false; releaseLock(db, 'fetch'); }
}
ipcMain.handle('app:refresh', () => refreshFeeds());

ipcMain.handle('app:enrichOne', async (_e, id: string) => {
  const row = db.prepare('SELECT id, url FROM items WHERE id = ?').get(id) as { id: string; url: string } | undefined;
  if (!row) return null;
  const { enrichItem } = await import('@pnr/reader');
  return enrichItem(db, DATA_DIR, row);
});

/**
 * The runs behind 全部更新, 快讯, a single watch's "立即更新" and the brief's
 * "重新生成". They live in @pnr/generate so the background worker runs exactly
 * the same thing; this only adds locking, run bookkeeping and progress messages
 * for the window. With no AI connected they still run, matching watches by
 * their keywords.
 *
 * `locks` are taken in order; the first is required, later ones are optional
 * and the task learns which it got (全部更新 writes flashes only while no flash
 * check is running).
 */
async function run(kind: 'daily' | 'flashes' | 'digest' | 'watch', locks: string[],
                   task: (provider: Provider | null, opts: RunOptions) => Promise<RunResult>, force = false) {
  const [first, ...optional] = locks;
  if (!first || !acquireLock(db, first)) return { busy: true };
  const held = [first, ...optional.filter((l) => acquireLock(db, l))];
  const beat = setInterval(() => { for (const l of held) renewLock(db, l); }, HEARTBEAT_MS);
  const runId = `${kind}-${Date.now()}`;
  db.prepare('INSERT INTO runs (id, kind, started_at) VALUES (?, ?, ?)').run(runId, kind, Date.now());
  try {
    const provider = await resolveProvider(db);
    const result = await withRunContext(runId, () => task(provider, {
      dataDir: DATA_DIR,
      lang: readSettings(db).outputLang ?? 'zh-CN',
      force, flashes: held.includes('flashes'),
      onProgress: (p) => win?.webContents.send('app:progress', p)
    }));
    db.prepare('UPDATE runs SET finished_at = ?, outcome = ?, stats_json = ? WHERE id = ?')
      .run(Date.now(), result.failed ? 'partial' : 'ok', JSON.stringify(result), runId);
    return { busy: false, ...result };
  } catch (err) {
    db.prepare("UPDATE runs SET finished_at = ?, outcome = 'failed', stats_json = ? WHERE id = ?")
      .run(Date.now(), JSON.stringify({ error: String(err) }), runId);
    return { busy: false, error: String(err).slice(0, 160) };
  } finally { clearInterval(beat); for (const l of held) releaseLock(db, l); }
}

// Lock names match the worker's, so the app and a scheduled run never do the same job at once.
const runs = {
  all: (force: boolean) => run('daily', ['daily', 'flashes'], (p, o) => runDaily(db, p, o), force),
  flashes: () => run('flashes', ['flashes'], (p, o) => runFlashCheck(db, p, o)),
  // Recorded as its own kind: one watch is not the day's run the scheduler looks for.
  watch: (id: string) => run('watch', ['daily'], (p, o) => runWatch(db, p, id, o)),
  digest: () => run('digest', ['daily'], async (p, o) =>
    p ? rewriteDigest(db, p, o) : { fetched: 0, watches: 0, failed: 0, mode: 'keywords' as const })
};
/**
 * 批量翻译: headlines (and, with `full`, whole texts) of the articles a list
 * shows. One batch at a time; progress goes to the toolbar subtitle as a run's
 * does, and 停止翻译 ends it after the article in hand.
 */
let translating: AbortController | null = null;
async function translateBatch(ids: string[], full: boolean): Promise<Record<string, unknown>> {
  if (translating) return { busy: true };
  const provider = await resolveProvider(db);
  if (!provider) return { error: 'no_ai' };
  const controller = new AbortController(); translating = controller;
  try {
    return { ...await translateItems(db, provider, DATA_DIR, (Array.isArray(ids) ? ids : []).map(String), translateSettings(db).target, {
      full, signal: controller.signal,
      onProgress: (p) => win?.webContents.send('app:progress', { phase: 'translate', label: `${p.done}/${p.total}` })
    }) };
  } catch (err) { return { error: String(err).slice(0, 160) }; }
  finally { translating = null; }
}
ipcMain.handle('app:translateBatch', (_e, ids: string[], full?: boolean) => translateBatch(ids, full === true));
ipcMain.handle('app:translateCancel', () => { translating?.abort(); return true; });

ipcMain.handle('app:runAll', (_e, force?: boolean) => runs.all(Boolean(force)));
ipcMain.handle('app:runFlashes', () => runs.flashes());
ipcMain.handle('app:runWatch', (_e, id: string) => runs.watch(id));
ipcMain.handle('app:rewriteDigest', () => runs.digest());

// ── news assistant ─────────────────────────────────────────────────────────
const assistantRequests = new Map<string, AbortController>();
const assistantEvent = (event: AssistantEvent): void => { if (win && !win.isDestroyed()) win.webContents.send('assistant:event', event); };
ipcMain.handle('assistant:list', () => listChats(db));
ipcMain.handle('assistant:get', (_e, id: string) => getChat(db, id));
ipcMain.handle('assistant:delete', (_e, id: string) => { deleteChat(db, id); return true; });
ipcMain.handle('assistant:ask', async (_e, input: AssistantAskInput) => {
  const provider = await resolveProvider(db); if (!provider) return { error: 'no_provider' };
  const controller = new AbortController(); assistantRequests.set(input.requestId, controller);
  try { return { chat: await askAssistant(db, provider, DATA_DIR, { ...input, mode: getAgentMode(db) }, assistantEvent, controller.signal, undefined, toolbox) }; }
  catch (error) { return { error: String((error as Error)?.message ?? error).slice(0, 160) }; }
  finally { assistantRequests.delete(input.requestId); }
});
ipcMain.handle('assistant:cancel', (_e, requestId: string) => { assistantRequests.get(requestId)?.abort(); return true; });

// The assistant as an agent: its tools are the functions behind the buttons
// (agent-tools.ts). Whether a change waits for confirmation is decided in
// @pnr/generate from the tool's risk and the mode — the renderer only shows it.
const chatOf = (actionId: string): string | null =>
  (db.prepare('SELECT chat_id AS c FROM assistant_actions WHERE id = ?').get(actionId) as { c: string } | undefined)?.c ?? null;
const withChat = <T extends object>(actionId: string, result: T) => { const c = chatOf(actionId); return { ...result, chat: c ? getChat(db, c) : null }; };
ipcMain.handle('assistant:confirm', async (_e, actionId: string, edits?: Record<string, unknown>) =>
  withChat(actionId, await confirmAction(db, toolbox, String(actionId), edits ?? {})));
ipcMain.handle('assistant:reject', (_e, actionId: string) => withChat(actionId, rejectAction(db, String(actionId))));
ipcMain.handle('assistant:undo', async (_e, actionId: string) => withChat(actionId, await undoAction(db, toolbox, String(actionId))));
ipcMain.handle('assistant:allow', (_e, chatId: string, tool: string) => { allowTool(db, String(chatId), String(tool)); return true; });
ipcMain.handle('assistant:mode', () => getAgentMode(db));
ipcMain.handle('assistant:setMode', (_e, mode: AgentMode) => { const next = setAgentMode(db, mode); broadcast('app:command', 'assistantMode'); return next; });

// ── deep report ────────────────────────────────────────────────────────────
const reportRequests = new Map<string, AbortController>();
const reportEvent = (event: ReportEvent): void => { if (win && !win.isDestroyed()) win.webContents.send('report:event', event); };
ipcMain.handle('report:get', (_e, selector: { conversationId?: string; anchorItemId?: string; lang?: string }) => getReport(db, selector));
ipcMain.handle('report:start', async (_e, input: ReportStartInput) => {
  const provider = await resolveProvider(db); if (!provider) return { noProvider: true };
  const controller = new AbortController(); reportRequests.set(input.requestId, controller);
  try { return { conversation: await startReport(db, provider, DATA_DIR, input, reportEvent, controller.signal) }; }
  catch (error) { return { error: String((error as Error)?.message ?? error).slice(0, 160) }; }
  finally { reportRequests.delete(input.requestId); }
});
ipcMain.handle('report:ask', async (_e, input: { conversationId: string; question: string; requestId: string; research?: boolean }) => {
  const provider = await resolveProvider(db); if (!provider) return { noProvider: true };
  const controller = new AbortController(); reportRequests.set(input.requestId, controller);
  try { return { conversation: await askReport(db, provider, DATA_DIR, input.conversationId, input.question, input.requestId, Boolean(input.research), reportEvent, controller.signal) }; }
  catch (error) { return { error: String((error as Error)?.message ?? error).slice(0, 160) }; }
  finally { reportRequests.delete(input.requestId); }
});
ipcMain.handle('report:cancel', (_e, requestId: string) => { reportRequests.get(requestId)?.abort(); return true; });

// ── background schedule ────────────────────────────────────────────────────
ipcMain.handle('app:scheduleState', () => ({ ...scheduleState(db), runs: recentRuns(db) }));
/** Waking the Mac for the day's run; the first time, macOS asks for approval in System Settings. */
ipcMain.handle('app:setWake', (_e, on: boolean) => setWake(db, DATA_DIR, on === true));
/** System Settings → General → Login Items & Extensions, where background items are approved. */
ipcMain.handle('app:openLoginItems', () => shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension'));
ipcMain.handle('app:setSchedule', async (_e, on: boolean, hour?: number) =>
  on ? enableSchedule(db, DATA_DIR, hour ?? 7) : disableSchedule(db, DATA_DIR));

// ── social sources pack ────────────────────────────────────────────────────
const social = socialApi(db, () => win);

// ── the assistant's toolbox ───────────────────────────────────────────────
const dictionary = () => (uiLanguage().resolved === 'en' ? en : zhCN);
const toolbox = buildToolbox(db, api, {
  refresh: refreshFeeds,
  runAll: (force) => runs.all(force), runFlashes: () => runs.flashes(), runWatch: (id) => runs.watch(id), rewriteDigest: () => runs.digest(),
  translateBatch,
  uiLanguage, setUiLanguage,
  scheduleState: () => ({ ...scheduleState(db), runs: recentRuns(db) }),
  setSchedule: (on, hour) => (on ? enableSchedule(db, DATA_DIR, hour ?? 7) : disableSchedule(db, DATA_DIR)),
  setWake: (on) => setWake(db, DATA_DIR, on),
  rssHub: {
    status: () => social.status(), setInstance: (url) => social.setInstance(url), install: () => social.install(), remove: () => social.remove(),
    instance: () => (db.prepare("SELECT value FROM settings WHERE key = 'rsshub.instanceUrl'").get() as { value: string } | undefined)?.value ?? ''
  }
}, {
  navigate: (target: NavTarget) => {
    if (target.kind === 'settings') { openSettings(target.section); return; }
    if (win && !win.isDestroyed()) { win.webContents.send('assistant:navigate', target); win.show(); }
  },
  changed: () => broadcast('app:command', 'dataChanged')
});
for (const name of Object.keys(social) as (keyof typeof social)[]) {
  ipcMain.handle(`social:${String(name)}`, (_e, ...args: unknown[]) => (social[name] as never as (...a: unknown[]) => unknown)(...args));
}

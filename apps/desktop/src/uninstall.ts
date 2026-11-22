import { app, dialog, shell, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Db } from '@pnr/store';
import { unregisterBackground } from './schedule.ts';
import { uninstallTargets, bundleOf, busyLocks } from './uninstall-logic.ts';
import type zhCN from '../../renderer/src/locales/zh-CN.json';

/**
 * 所闻 → Uninstall 所闻…: one confirmation, then the background items are
 * unregistered and the app (and, if ticked, the data folder) goes to the
 * Trash. Nothing is deleted outright; see uninstall-logic.ts for the list.
 */

type Texts = typeof zhCN.uninstall;

export interface UninstallDeps {
  db: Db;
  dataDir: string;
  texts(): Texts;
  window(): BrowserWindow | null;
  /** Opens File → Back Up All Data…, for "Back Up First". */
  backup(): void;
}

export async function uninstall(deps: UninstallDeps): Promise<void> {
  const t = deps.texts();
  const owner = deps.window();
  const box = (o: Electron.MessageBoxOptions) => (owner && !owner.isDestroyed() ? dialog.showMessageBox(owner, o) : dialog.showMessageBox(o));

  const rows = deps.db.prepare('SELECT name, holder_pid, expires_at FROM locks').all() as { name: string; holder_pid: number; expires_at: number }[];
  if (busyLocks(rows, process.pid, Date.now()).length) {
    await box({ type: 'info', message: t.busyTitle, detail: t.busyDetail, buttons: [t.ok] });
    return;
  }

  const appBundle = app.isPackaged ? bundleOf(process.execPath) : null;
  const { response, checkboxChecked } = await box({
    type: 'warning', message: t.title,
    detail: `${t.detail}${appBundle ? '' : `\n\n${t.devNote}`}`,
    checkboxLabel: t.removeData, checkboxChecked: false,
    buttons: [t.confirm, t.backupFirst, t.cancel], defaultId: 2, cancelId: 2
  });
  if (response === 1) { deps.backup(); return; }
  if (response !== 0) return;

  unregisterBackground(deps.dataDir);
  const targets = uninstallTargets({
    home: homedir(), dataDir: deps.dataDir, userData: app.getPath('userData'), appBundle, removeData: checkboxChecked
  }).filter((p) => existsSync(p));
  const failed: string[] = [];
  for (const p of targets) {
    try { await shell.trashItem(p); } catch { failed.push(p); }
  }
  if (failed.length) {
    await box({ type: 'warning', message: t.partialTitle, detail: `${t.partialDetail}\n\n${failed.join('\n')}`, buttons: [t.ok] });
  }
  // Closed last: timers still running during the moves would otherwise hit a closed database.
  // macOS moves open files fine, so the folder can go first.
  try { deps.db.close(); } catch { /* already closed */ }
  app.exit(0);
}

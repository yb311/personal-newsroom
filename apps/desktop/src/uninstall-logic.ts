import { join } from 'node:path';

/**
 * What "Uninstall 所闻…" removes, worked out without Electron so it can be
 * tested (dev/uninstall.test.ts).
 *
 * Everything goes to the Trash, never deleted outright, so a mistaken
 * uninstall is one "Put Back" away. The data folder (subscriptions, watches,
 * AI settings and keys, the database) goes only when the person ticks the box.
 * The two background items need nothing here: they live inside the app bundle
 * and macOS drops them with it; the app also unregisters them first.
 */

export const APP_ID = 'com.yb311.personal-newsroom';

export interface UninstallInput {
  home: string;
  /** Where the database lives (PNR_DATA_DIR or ~/Library/Application Support/personal-newsroom). */
  dataDir: string;
  /** Electron's own folder (app.getPath('userData')): window state, social sources. */
  userData: string;
  /** The running .app; null in development, where the "app" is Electron in node_modules. */
  appBundle: string | null;
  removeData: boolean;
}

export function uninstallTargets(i: UninstallInput): string[] {
  const lib = join(i.home, 'Library');
  const paths = [
    join(lib, 'Caches', APP_ID),
    join(lib, 'Caches', `${APP_ID}.ShipIt`),
    join(lib, 'Caches', 'personal-newsroom-updater'),
    join(lib, 'Logs', '所闻'),
    join(lib, 'Saved Application State', `${APP_ID}.savedState`),
    join(lib, 'Preferences', `${APP_ID}.plist`),
    join(lib, 'HTTPStorages', APP_ID),
    i.userData
  ];
  // A custom PNR_DATA_DIR could be anything; never trash home, / or a folder above home.
  const broad = (d: string) => d === '/' || d === i.home || `${i.home}/`.startsWith(d.endsWith('/') ? d : `${d}/`);
  if (i.removeData && !broad(i.dataDir)) paths.push(i.dataDir);
  if (i.appBundle) paths.push(i.appBundle);
  // The data folder is kept unless asked: never trash something that contains it.
  const keep = i.removeData ? null : i.dataDir;
  const inside = (outer: string, p: string) => p === outer || p.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
  return [...new Set(paths)].filter((p) => p.startsWith(`${lib}/`) || p === i.appBundle || p === i.dataDir)
    .filter((p) => !keep || !inside(p, keep));
}

/** The .app the executable runs from (…/所闻.app/Contents/MacOS/所闻), or null. */
export function bundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1]! : null;
}

/** Locks another process (the background worker) holds right now. */
export function busyLocks(rows: { name: string; holder_pid: number; expires_at: number }[], pid: number, now: number): string[] {
  return rows.filter((r) => r.holder_pid !== pid && r.expires_at > now).map((r) => r.name);
}

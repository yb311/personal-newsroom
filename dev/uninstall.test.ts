/**
 * What 所闻 → Uninstall 所闻… moves to the Trash, offline.
 *
 *   npm run test:uninstall
 */
import { uninstallTargets, bundleOf, busyLocks } from '../apps/desktop/src/uninstall-logic.ts';

let bad = 0;
const check = (ok: boolean, label: string): void => { if (!ok) bad++; console.log(`  ${ok ? '✅' : '❌'} ${label}`); };

const home = '/Users/someone';
const dataDir = `${home}/Library/Application Support/personal-newsroom`;
const userData = `${home}/Library/Application Support/所闻`;
const app = '/Applications/所闻.app';

const keep = uninstallTargets({ home, dataDir, userData, appBundle: app, removeData: false });
check(!keep.includes(dataDir), 'data folder kept unless ticked');
check(keep.includes(app) && keep.includes(userData), 'app and Electron folder go');
check(keep.every((p) => p === app || p.startsWith(`${home}/Library/`)), 'nothing outside ~/Library but the app');

const all = uninstallTargets({ home, dataDir, userData, appBundle: app, removeData: true });
check(all.includes(dataDir), 'data folder goes when ticked');

const same = uninstallTargets({ home, dataDir, userData: dataDir, appBundle: app, removeData: false });
check(!same.includes(dataDir), 'Electron folder that is the data folder is kept');
const parent = uninstallTargets({ home, dataDir: `${userData}/data`, userData, appBundle: app, removeData: false });
check(!parent.includes(userData), 'a folder containing the data folder is kept');

const dev = uninstallTargets({ home, dataDir, userData, appBundle: null, removeData: false });
check(!dev.some((p) => p.endsWith('.app')), 'development build never trashes an app');
check(!uninstallTargets({ home, dataDir, userData: '/', appBundle: null, removeData: false }).includes('/'), 'odd userData outside ~/Library ignored');

check(!uninstallTargets({ home, dataDir: home, userData, appBundle: app, removeData: true }).includes(home), 'data folder set to home is never trashed');
check(!uninstallTargets({ home, dataDir: '/Users', userData, appBundle: app, removeData: true }).includes('/Users'), 'data folder above home is never trashed');

check(bundleOf('/Applications/所闻.app/Contents/MacOS/所闻') === app, 'bundle from executable');
check(bundleOf('/repo/node_modules/electron/dist/Electron.app/Contents/Frameworks/x') === null, 'no bundle for a helper path');

const now = 1000;
check(busyLocks([{ name: 'daily', holder_pid: 2, expires_at: 2000 }], 1, now).length === 1, 'worker lock blocks');
check(busyLocks([{ name: 'daily', holder_pid: 2, expires_at: 500 }, { name: 'fetch', holder_pid: 1, expires_at: 2000 }], 1, now).length === 0,
  'expired and own locks do not block');

if (bad) { console.log(`\n${bad} failed`); process.exit(1); }
console.log('\nall passed');

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { makeWorkerHelper } from '../../packaging/worker-helper.mjs';

const root = resolve(import.meta.dirname, '../..');

export default {
  appId: 'com.yb311.personal-newsroom',
  productName: '所闻',
  copyright: 'Copyright © 2026 yb311',
  electronVersion: JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')).devDependencies.electron,
  directories: {
    output: resolve(root, 'release'),
    buildResources: resolve(root, 'assets')
  },
  files: [
    { from: '.', to: '.', filter: ['dist/**/*', 'catalogs/**/*', 'worker.cjs', 'package.json'] },
    { from: 'node_modules', to: 'node_modules', filter: ['**/*'] }
  ],
  npmRebuild: false,
  // A distributable build must fail instead of silently falling back to an
  // unsigned app. `package:dir` remains available for unsigned local checks.
  forceCodeSigning: process.env.PNR_RELEASE_SIGN === '1',
  afterPack: async ({ appOutDir, packager }) => {
    const contents = join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents');
    const info = join(contents, 'Info.plist');
    // The background worker's own bundle, 「所闻 后台更新」, which the launch
    // agents in Contents/Library/LaunchAgents run (see packaging/worker-helper.mjs).
    // Release builds are signed after this hook; unsigned ones get an ad-hoc
    // signature so the edited bundle still verifies.
    makeWorkerHelper(join(contents, 'Frameworks'), { adhocSign: process.env.PNR_RELEASE_SIGN !== '1' });
    // Electron's template advertises camera, microphone, Bluetooth and audio
    // capture access even when an app never requests them. Remove those stale
    // declarations before signing so 所闻's privacy surface matches its code.
    for (const key of ['NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription',
                       'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription',
                       'NSMicrophoneUsageDescription']) {
      try { execFileSync('/usr/bin/plutil', ['-remove', key, info]); }
      catch { /* a future Electron template may already omit it */ }
    }
  },
  asar: true,
  asarUnpack: [
    'node_modules/**/*.node',
    'node_modules/**/*.dylib'
  ],
  // Where the app looks for updates (apps/desktop/src/updater.ts). With a
  // publish target, the build also writes latest-mac.yml and the zip's
  // .blockmap; the release workflow uploads them next to the zip. Builds are
  // still published by that workflow (`--publish never`), not by electron-builder.
  publish: [{ provider: 'github', owner: 'yb311', repo: 'personal-newsroom', releaseType: 'release' }],
  // ASCII only: GitHub strips non-ASCII from release asset names (v0.1.0 shipped as "-0.1.0-arm64.dmg").
  artifactName: 'personal-newsroom-${version}-${arch}.${ext}',
  mac: {
    target: ['dmg', 'zip'],
    icon: resolve(root, 'assets/icon.icns'),
    category: 'public.app-category.news',
    minimumSystemVersion: '13.0',
    hardenedRuntime: true,
    entitlements: resolve(root, 'packaging/entitlements.mac.plist'),
    entitlementsInherit: resolve(root, 'packaging/entitlements.mac.inherit.plist'),
    binaries: ['Contents/Resources/bin/pnr-reader', 'Contents/Resources/bin/pnr-wake'],
    extraResources: [
      { from: resolve(root, 'assets/Assets.car'), to: 'Assets.car' },
      { from: resolve(root, 'apps/desktop/packaging/bin/pnr-reader'), to: 'bin/pnr-reader' },
      { from: resolve(root, 'apps/desktop/packaging/bin/pnr-wake'), to: 'bin/pnr-wake' }
    ],
    extraFiles: [
      { from: resolve(root, 'packaging/launch-agents'), to: 'Library/LaunchAgents', filter: ['*.plist'] },
      { from: resolve(root, 'packaging/launch-daemons'), to: 'Library/LaunchDaemons', filter: ['*.plist'] }
    ],
    extendInfo: {
      CFBundleName: '所闻',
      CFBundleDisplayName: '所闻',
      CFBundleIconName: 'AppIcon',
      CFBundleIconFile: 'icon',
      NSHumanReadableCopyright: 'Copyright © 2026 yb311'
    }
  },
  dmg: {
    title: '所闻 ${version}',
    backgroundColor: '#ffffff',
    iconSize: 112,
    contents: [
      { x: 150, y: 180, type: 'file' },
      { x: 430, y: 180, type: 'link', path: '/Applications' }
    ]
  }
};

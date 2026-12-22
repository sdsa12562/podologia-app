#!/usr/bin/env node
'use strict';

/**
 * Ensures the Electron binary is properly extracted in node_modules/electron/dist
 * with a valid path.txt. Works around extract-zip/yauzl silently aborting
 * extraction on newer Node.js versions (e.g., Node 26+).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
  process.exit(0);
}

const projectRoot = path.resolve(__dirname, '..');
const electronDir = path.join(projectRoot, 'node_modules', 'electron');
const electronPkgPath = path.join(electronDir, 'package.json');

if (!fs.existsSync(electronPkgPath)) {
  process.exit(0);
}

const { version } = require(electronPkgPath);
const platform = process.env.npm_config_platform || os.platform();
const arch = process.env.npm_config_arch || process.arch;

function getPlatformPath(plat) {
  switch (plat) {
    case 'mas':
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron';
    case 'freebsd':
    case 'openbsd':
    case 'linux':
      return 'electron';
    case 'win32':
      return 'electron.exe';
    default:
      throw new Error(`Electron builds are not available on platform: ${plat}`);
  }
}

const platformPath = getPlatformPath(platform);
const distDir = process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(electronDir, 'dist');
const pathTxtFile = path.join(electronDir, 'path.txt');
const electronBinPath = path.join(distDir, platformPath);

function isElectronInstalled() {
  try {
    const installedVersion = fs
      .readFileSync(path.join(distDir, 'version'), 'utf-8')
      .trim()
      .replace(/^v/, '');
    if (installedVersion !== version) {
      return false;
    }
    const recordedPath = fs.readFileSync(pathTxtFile, 'utf-8').trim();
    if (recordedPath !== platformPath) {
      return false;
    }
    return fs.existsSync(electronBinPath);
  } catch {
    return false;
  }
}

function extractZipNative(zipPath, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  if (process.platform === 'win32') {
    try {
      execFileSync('tar.exe', ['-xf', zipPath, '-C', targetDir], { stdio: 'inherit' });
      return;
    } catch (tarErr) {
      console.warn('[ensure-electron] tar.exe failed, falling back to PowerShell Expand-Archive:', tarErr.message);
      const escapedZip = zipPath.replace(/'/g, "''");
      const escapedDest = targetDir.replace(/'/g, "''");
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`,
        ],
        { stdio: 'inherit' }
      );
      return;
    }
  }

  try {
    execFileSync('unzip', ['-q', '-o', zipPath, '-d', targetDir], { stdio: 'inherit' });
  } catch {
    execFileSync('tar', ['-xf', zipPath, '-C', targetDir], { stdio: 'inherit' });
  }
}

async function main() {
  if (isElectronInstalled()) {
    return;
  }

  console.log(`[ensure-electron] Electron v${version} binary missing or incomplete; repairing extraction...`);

  const electronGetPath = require.resolve('@electron/get', { paths: [electronDir, projectRoot] });
  const { downloadArtifact } = require(electronGetPath);
  const checksumsPath = path.join(electronDir, 'checksums.json');
  const checksums =
    process.env.electron_use_remote_checksums ?? process.env.npm_config_electron_use_remote_checksums
      ? undefined
      : fs.existsSync(checksumsPath)
        ? require(checksumsPath)
        : undefined;

  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    force: process.env.force_no_cache === 'true',
    cacheRoot: process.env.electron_config_cache,
    checksums,
    platform,
    arch,
  });

  extractZipNative(zipPath, distDir);

  const srcTypeDef = path.join(distDir, 'electron.d.ts');
  const targetTypeDef = path.join(electronDir, 'electron.d.ts');
  if (fs.existsSync(srcTypeDef)) {
    fs.renameSync(srcTypeDef, targetTypeDef);
  }

  fs.writeFileSync(pathTxtFile, platformPath, 'utf-8');

  if (!fs.existsSync(electronBinPath)) {
    throw new Error(`Expected Electron binary at ${electronBinPath} after extraction, but it was not found.`);
  }

  console.log(`[ensure-electron] Electron v${version} extracted cleanly to ${distDir}`);
}

main().catch((err) => {
  console.error('[ensure-electron] Failed to prepare Electron binary:', err);
  process.exit(1);
});

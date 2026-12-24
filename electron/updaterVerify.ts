import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';

/**
 * Parses an electron-builder `latest.yml` manifest and extracts the expected base64 SHA-512 digest
 * for the requested Windows `.exe` installer asset (matching by filename in `files:` or falling back
 * to the top-level `sha512:` field).
 */
export function parseLatestYmlSha512(ymlText: string, expectedAssetName?: string): string | null {
  if (typeof ymlText !== 'string' || !ymlText.trim()) {
    return null;
  }

  const lines = ymlText.split(/\r?\n/);
  const normalizedTarget = expectedAssetName ? expectedAssetName.trim().toLowerCase() : '';

  interface FileEntry {
    url: string;
    sha512: string;
  }
  const fileEntries: FileEntry[] = [];
  let inFilesBlock = false;
  let currentEntry: FileEntry | null = null;
  let topLevelPath = '';
  let topLevelSha512 = '';

  const stripQuotes = (v: string) => v.trim().replace(/^['"]|['"]$/g, '').trim();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (/^files\s*:/i.test(rawLine)) {
      inFilesBlock = true;
      currentEntry = null;
      continue;
    }

    if (inFilesBlock && !/^\s/.test(rawLine)) {
      inFilesBlock = false;
      currentEntry = null;
    }

    if (inFilesBlock) {
      const urlStartMatch = rawLine.match(/^\s*-\s*url\s*:\s*(.+)$/i);
      if (urlStartMatch) {
        currentEntry = { url: stripQuotes(urlStartMatch[1]), sha512: '' };
        fileEntries.push(currentEntry);
        continue;
      }
      const shaStartMatch = rawLine.match(/^\s*-\s*sha512\s*:\s*(.+)$/i);
      if (shaStartMatch) {
        currentEntry = { url: '', sha512: stripQuotes(shaStartMatch[1]) };
        fileEntries.push(currentEntry);
        continue;
      }
      if (currentEntry) {
        const urlMatch = rawLine.match(/^\s+url\s*:\s*(.+)$/i);
        if (urlMatch) {
          currentEntry.url = stripQuotes(urlMatch[1]);
          continue;
        }
        const shaMatch = rawLine.match(/^\s+sha512\s*:\s*(.+)$/i);
        if (shaMatch) {
          currentEntry.sha512 = stripQuotes(shaMatch[1]);
          continue;
        }
      }
      continue;
    }

    const topPathMatch = rawLine.match(/^path\s*:\s*(.+)$/i);
    if (topPathMatch) {
      topLevelPath = stripQuotes(topPathMatch[1]);
      continue;
    }
    const topShaMatch = rawLine.match(/^sha512\s*:\s*(.+)$/i);
    if (topShaMatch) {
      topLevelSha512 = stripQuotes(topShaMatch[1]);
    }
  }

  const isValidSha512Base64 = (candidate: string): boolean => {
    if (!candidate) return false;
    try {
      return Buffer.from(candidate, 'base64').length === 64;
    } catch {
      return false;
    }
  };

  if (normalizedTarget) {
    const normalizeAsset = (name: string) =>
      name
        .trim()
        .toLowerCase()
        .replace(/%20/g, ' ')
        .replace(/[^a-z0-9._-]/g, '_');
    const safeTarget = normalizeAsset(normalizedTarget);

    for (const entry of fileEntries) {
      const uLower = entry.url.trim().toLowerCase();
      if (
        (uLower === normalizedTarget || normalizeAsset(uLower) === safeTarget) &&
        isValidSha512Base64(entry.sha512)
      ) {
        return entry.sha512;
      }
    }
    if (
      topLevelPath &&
      (topLevelPath.toLowerCase() === normalizedTarget ||
        normalizeAsset(topLevelPath) === safeTarget) &&
      isValidSha512Base64(topLevelSha512)
    ) {
      return topLevelSha512;
    }
  }

  if (isValidSha512Base64(topLevelSha512)) {
    return topLevelSha512;
  }
  const firstValid = fileEntries.find((e) => isValidSha512Base64(e.sha512));
  return firstValid ? firstValid.sha512 : null;
}

export function computeFileSha512Base64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
    stream.on('error', reject);
  });
}

export async function verifyFileSha512(
  filePath: string,
  expectedBase64: string
): Promise<{ ok: boolean; actual: string; expected: string }> {
  const expected = expectedBase64.trim();
  const actual = await computeFileSha512Base64(filePath);
  const expectedBuf = Buffer.from(expected, 'base64');
  const actualBuf = Buffer.from(actual, 'base64');
  const ok =
    expectedBuf.length === 64 &&
    actualBuf.length === 64 &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  return { ok, actual, expected };
}

export interface AuthenticodeCheckResult {
  status: string;
  signerSubject: string;
  isSigned: boolean;
  isValid: boolean;
  error?: string;
}

export interface AuthenticodePolicyDecision {
  action: 'allow' | 'block' | 'confirm_unsigned';
  reason?: string;
}

/**
 * Inspects a Windows `.exe` installer via PowerShell `Get-AuthenticodeSignature`.
 */
export function checkWindowsAuthenticodeSignature(filePath: string): AuthenticodeCheckResult {
  if (process.platform !== 'win32') {
    return { status: 'Unsupported', signerSubject: '', isSigned: false, isValid: false };
  }
  try {
    const safePath = filePath.replace(/'/g, "''");
    const psCmd =
      `$ProgressPreference = 'SilentlyContinue'; ` +
      `$sig = Get-AuthenticodeSignature -LiteralPath '${safePath}'; ` +
      `[PSCustomObject]@{ Status = $sig.Status.ToString(); Subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '' } } | ConvertTo-Json -Compress`;

    // Strip PSModulePath so Windows PowerShell 5.1 does not inherit PowerShell 7 (pwsh) module paths
    // (which causes Microsoft.PowerShell.Security autoload to fail with CouldNotAutoloadMatchingModule).
    const cleanEnv: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toLowerCase() !== 'psmodulepath') {
        cleanEnv[k] = v;
      }
    }
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const psExe = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const psBinary = fs.existsSync(psExe) ? psExe : 'powershell.exe';

    const raw = execFileSync(
      psBinary,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { encoding: 'utf8', timeout: 30000, env: cleanEnv }
    ).trim();
    const jsonStart = raw.lastIndexOf('{');
    const jsonSlice = jsonStart >= 0 ? raw.slice(jsonStart) : raw;
    const parsed = JSON.parse(jsonSlice || '{}') as { Status?: string; Subject?: string };
    const status = String(parsed.Status || 'UnknownError').trim();
    const signerSubject = String(parsed.Subject || '').trim();
    const isSigned = status !== 'NotSigned';
    const isValid = status === 'Valid';
    return { status, signerSubject, isSigned, isValid };
  } catch (err) {
    return {
      status: 'CheckFailed',
      signerSubject: '',
      isSigned: false,
      isValid: false,
      error: err instanceof Error ? err.message : 'No se pudo consultar la firma Authenticode.',
    };
  }
}

/**
 * Evaluates Authenticode signature policy for both GitHub-downloaded and local installers:
 * - Any present signature whose Status != 'Valid' (tampered / invalid / untrusted) -> BLOCK immediately.
 * - If `expectedPublisher` is configured -> require a Valid signature whose Subject matches it.
 * - If unsigned on a local file -> require explicit user confirmation dialog.
 */
export function evaluateAuthenticodePolicy(
  sig: AuthenticodeCheckResult,
  opts: { expectedPublisher?: string; isLocalFile: boolean }
): AuthenticodePolicyDecision {
  if (sig.status === 'Unsupported') {
    return { action: 'allow' };
  }
  if (sig.status === 'CheckFailed') {
    return {
      action: 'block',
      reason: `No se pudo verificar la firma digital Authenticode del instalador: ${sig.error || 'error interno'}.`,
    };
  }
  if (sig.isSigned && !sig.isValid) {
    return {
      action: 'block',
      reason: `La firma digital Authenticode del instalador es inválida o fue alterada (estado: ${sig.status}). Instalación bloqueada por seguridad.`,
    };
  }

  const expected = (opts.expectedPublisher || '').trim();
  if (expected) {
    if (!sig.isSigned || !sig.isValid) {
      return {
        action: 'block',
        reason: `Este equipo requiere instaladores firmados por "${expected}", pero el archivo no contiene una firma Authenticode válida (estado: ${sig.status}).`,
      };
    }
    if (!sig.signerSubject.toLowerCase().includes(expected.toLowerCase())) {
      return {
        action: 'block',
        reason: `El firmante del instalador ("${sig.signerSubject || 'desconocido'}") no coincide con el editor esperado ("${expected}").`,
      };
    }
    return { action: 'allow' };
  }

  if (!sig.isSigned && opts.isLocalFile) {
    return {
      action: 'confirm_unsigned',
      reason:
        'El instalador seleccionado no cuenta con firma digital Authenticode. Solo continúa si descargaste este archivo directamente de una fuente confiable de tu clínica.',
    };
  }

  return { action: 'allow' };
}

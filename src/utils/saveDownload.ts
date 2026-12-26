export type SaveDownloadResult =
  | { status: 'saved'; filePath?: string }
  | { status: 'canceled' }
  | { status: 'handed_to_browser' };

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('No se pudo preparar el archivo para guardar.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Saves a downloaded Blob cleanly:
 * - Inside the Electron desktop app, opens the native OS Save dialog via IPC and resolves ONLY
 *   after the user confirms and the file is written (or returns `{ status: 'canceled' }` if the
 *   user cancels — avoiding premature or false "saved" toasts!).
 * - Outside Electron (browser mode), triggers `<a download>` and returns `'handed_to_browser'`
 *   so callers can display an honest "elige dónde guardar el archivo" toast.
 */
export async function saveDownloadedBlob(
  blob: Blob,
  defaultFilename: string,
  opts?: { filterName?: string; extensions?: string[] }
): Promise<SaveDownloadResult> {
  if (window.podologiaAPI?.saveFile) {
    const dataBase64 = await blobToBase64(blob);
    const res = await window.podologiaAPI.saveFile({
      defaultFilename,
      dataBase64,
      filterName: opts?.filterName,
      extensions: opts?.extensions,
    });
    if (res.canceled) {
      return { status: 'canceled' };
    }
    if (!res.ok) {
      throw new Error(res.error || 'No se pudo guardar el archivo.');
    }
    return { status: 'saved', filePath: res.filePath };
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultFilename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { status: 'handed_to_browser' };
}

import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { apiClient } from '../api/client';

interface CsvImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (importedCount: number) => void;
}

interface ParsedPatientRow {
  apellidos: string;
  nombres: string;
  telefono: string;
  edad?: string;
  sexo?: string;
  domicilio?: string;
  tiene_diabetes?: boolean;
  alergias_medicamentos?: string;
  alerta_clinica_nota?: string;
}

function normHeader(h: string): string {
  return h
    .replace(/^\uFEFF/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function detectDelimiter(sampleLine: string): string {
  const tabs = (sampleLine.match(/\t/g) || []).length;
  const semis = (sampleLine.match(/;/g) || []).length;
  const commas = (sampleLine.match(/,/g) || []).length;
  if (tabs >= semis && tabs >= commas && tabs > 0) return '\t';
  if (semis > commas && semis > 0) return ';';
  return ',';
}

function parseDelimitedText(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstNonEmpty = cleaned.split('\n').find((l) => l.trim().length > 0) || '';
  if (!firstNonEmpty) return [];
  const delim = detectDelimiter(firstNonEmpty);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function splitFullName(full: string): { nombres: string; apellidos: string } {
  const trimmed = full.trim().replace(/\s+/g, ' ');
  if (!trimmed) return { nombres: '', apellidos: '' };

  // "Apellidos, Nombres" format
  if (trimmed.includes(',')) {
    const [left, ...rest] = trimmed.split(',');
    const right = rest.join(' ').trim();
    if (left.trim() && right) {
      return { apellidos: left.trim(), nombres: right };
    }
  }

  const parts = trimmed.split(' ');
  if (parts.length === 1) {
    return { nombres: parts[0], apellidos: '' };
  }
  if (parts.length === 2) {
    return { nombres: parts[0], apellidos: parts[1] };
  }
  // Mexican naming convention: last 2 tokens are apellidos, remaining leading tokens are nombres
  return {
    nombres: parts.slice(0, -2).join(' '),
    apellidos: parts.slice(-2).join(' '),
  };
}

function isTruthyFlag(val: string): boolean {
  const n = normHeader(val);
  return n === 'si' || n === 'yes' || n === '1' || n === 'true' || n === 'x' || n === 's';
}

function looksLikePhone(val: string): boolean {
  const digits = val.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 && !/[a-zA-Z]{2,}/.test(val);
}

function parseRowsToPatients(rawText: string): {
  rows: ParsedPatientRow[];
  hasHeader: boolean;
} {
  const matrix = parseDelimitedText(rawText);
  if (matrix.length === 0) return { rows: [], hasHeader: false };

  const firstRowNorm = matrix[0].map(normHeader);
  const headerKeywords = [
    'apellido',
    'apellidos',
    'nombre',
    'nombres',
    'paciente',
    'telefono',
    'celular',
    'whatsapp',
    'phone',
    'edad',
    'sexo',
    'domicilio',
    'direccion',
    'diabetes',
    'alergia',
    'alergias',
    'nota',
    'notas',
    'name',
    'first name',
    'last name',
  ];

  const hasHeader = firstRowNorm.some((cell) =>
    headerKeywords.some((kw) => cell === kw || cell.includes(kw))
  );

  const dataRows = hasHeader ? matrix.slice(1) : matrix;

  let idxApellidos = -1;
  let idxApellidoMaterno = -1;
  let idxNombres = -1;
  let idxFullName = -1;
  let idxTelefono = -1;
  let idxEdad = -1;
  let idxSexo = -1;
  let idxDomicilio = -1;
  let idxDiabetes = -1;
  let idxAlergias = -1;
  let idxNotas = -1;

  if (hasHeader) {
    firstRowNorm.forEach((h, i) => {
      if (idxApellidoMaterno === -1 && (h.includes('materno') || h === 'segundo apellido')) {
        idxApellidoMaterno = i;
      } else if (
        idxApellidos === -1 &&
        (h.includes('apellido') || h === 'last name' || h === 'surname')
      ) {
        idxApellidos = i;
      } else if (
        idxFullName === -1 &&
        (h.includes('nombre completo') || h === 'paciente' || h === 'full name' || h === 'contacto')
      ) {
        idxFullName = i;
      } else if (
        idxNombres === -1 &&
        (h.includes('nombre') || h === 'first name' || h === 'name')
      ) {
        idxNombres = i;
      } else if (
        idxTelefono === -1 &&
        (h.includes('tel') ||
          h.includes('cel') ||
          h.includes('whats') ||
          h.includes('movil') ||
          h.includes('phone'))
      ) {
        idxTelefono = i;
      } else if (idxEdad === -1 && (h === 'edad' || h === 'age')) {
        idxEdad = i;
      } else if (idxSexo === -1 && (h.includes('sexo') || h.includes('genero') || h === 'gender')) {
        idxSexo = i;
      } else if (
        idxDomicilio === -1 &&
        (h.includes('domicilio') || h.includes('direccion') || h.includes('address'))
      ) {
        idxDomicilio = i;
      } else if (idxDiabetes === -1 && h.includes('diabet')) {
        idxDiabetes = i;
      } else if (idxAlergias === -1 && h.includes('alerg')) {
        idxAlergias = i;
      } else if (
        idxNotas === -1 &&
        (h.includes('nota') || h.includes('observ') || h.includes('alert') || h.includes('coment'))
      ) {
        idxNotas = i;
      }
    });
  }

  const parsed: ParsedPatientRow[] = [];

  for (const cols of dataRows) {
    const get = (idx: number) => (idx >= 0 && idx < cols.length ? cols[idx].trim() : '');

    let apellidos = '';
    let nombres = '';
    let telefono = '';

    if (hasHeader) {
      if (idxApellidos >= 0 && idxNombres >= 0) {
        apellidos = [get(idxApellidos), get(idxApellidoMaterno)].filter(Boolean).join(' ');
        nombres = get(idxNombres);
      } else if (idxFullName >= 0) {
        const split = splitFullName(get(idxFullName));
        nombres = split.nombres;
        apellidos = split.apellidos;
      } else if (idxNombres >= 0) {
        const split = splitFullName(get(idxNombres));
        nombres = split.nombres;
        apellidos = split.apellidos;
      } else if (idxApellidos >= 0) {
        apellidos = [get(idxApellidos), get(idxApellidoMaterno)].filter(Boolean).join(' ');
      }
      telefono = get(idxTelefono);
    } else {
      // Headerless quick paste: detect [Nombre Completo, Teléfono] vs [Apellidos, Nombres, Teléfono]
      if (cols.length >= 3 && looksLikePhone(cols[2])) {
        apellidos = cols[0];
        nombres = cols[1];
        telefono = cols[2];
      } else if (cols.length >= 2 && looksLikePhone(cols[1])) {
        const split = splitFullName(cols[0]);
        nombres = split.nombres;
        apellidos = split.apellidos;
        telefono = cols[1];
      } else if (cols.length >= 2) {
        apellidos = cols[0];
        nombres = cols[1];
        telefono = cols[2] || '';
      } else if (cols.length === 1) {
        const split = splitFullName(cols[0]);
        nombres = split.nombres;
        apellidos = split.apellidos;
      }
    }

    if (!apellidos && !nombres) continue;

    parsed.push({
      apellidos: apellidos || nombres,
      nombres: nombres || apellidos,
      telefono,
      edad: get(idxEdad) || undefined,
      sexo: get(idxSexo) || undefined,
      domicilio: get(idxDomicilio) || undefined,
      tiene_diabetes: idxDiabetes >= 0 ? isTruthyFlag(get(idxDiabetes)) : undefined,
      alergias_medicamentos: get(idxAlergias) || undefined,
      alerta_clinica_nota: get(idxNotas) || undefined,
    });
  }

  return { rows: parsed, hasHeader };
}

export function CsvImportModal({ open, onClose, onImported }: CsvImportModalProps) {
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    skippedDuplicates: number;
    skippedInvalid: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const { rows: previewRows } = useMemo(() => parseRowsToPatients(rawText), [rawText]);

  if (!open) return null;

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      const buffer = await file.arrayBuffer();
      let decoded = '';
      try {
        decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      } catch {
        // Fallback for Excel Spanish Windows ANSI/Windows-1252 CSV files
        decoded = new TextDecoder('windows-1252').decode(buffer);
      }
      setRawText(decoded);
      setFileName(file.name);
    } catch {
      setError('No se pudo leer el archivo seleccionado. Guarda tu hoja de Excel como CSV (.csv).');
    }
  }

  function handleDownloadTemplate() {
    const csvContent =
      '\uFEFFapellidos,nombres,telefono,edad,sexo,domicilio,diabetes,alergias,notas\r\n' +
      'López García,María Elena,6671234567,54,Femenino,Col. Centro #120,No,Ninguna,Paciente referida\r\n' +
      'Pérez Hernández,Carlos Alberto,6679876543,62,Masculino,Av. Álvaro Obregón #450,Si,Penicilina,Control mensual\r\n';
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla_pacientes_cuidando_tus_pies.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function handleConfirmImport() {
    if (previewRows.length === 0) {
      setError('Carga un archivo CSV o pega una lista de pacientes primero.');
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const res = await apiClient.importPatientsCsv({
        rows: previewRows,
        skipDuplicates,
      });
      setResult({
        imported: res.imported,
        skippedDuplicates: res.skippedDuplicates,
        skippedInvalid: res.skippedInvalid,
      });
      if (res.imported > 0) {
        onImported(res.imported);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron importar los pacientes.');
    } finally {
      setImporting(false);
    }
  }

  function handleCloseAndReset() {
    if (importing) return;
    setRawText('');
    setFileName(null);
    setError(null);
    setResult(null);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCloseAndReset();
      }}
    >
      <div className="modal-panel-animate flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-800">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                Importar pacientes desde CSV / Excel
              </h2>
              <p className="text-xs font-medium text-slate-500">
                Carga tu lista de contactos o directorio de Excel en segundos (nombres, teléfonos y alertas).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseAndReset}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Action bar: upload CSV or download template */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/plain"
                className="hidden"
                onChange={(e) => {
                  void handleFileSelect(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800"
              >
                <Upload className="h-4 w-4" />
                <span>Seleccionar archivo .CSV</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-300 bg-white px-4 text-xs font-bold text-emerald-900 hover:bg-emerald-50"
              >
                <Download className="h-4 w-4" />
                <span>Descargar plantilla Excel (.csv)</span>
              </button>
            </div>
            {fileName && (
              <span className="rounded-lg bg-white px-3 py-1 text-xs font-bold text-emerald-800 shadow-sm">
                Archivo: {fileName}
              </span>
            )}
          </div>

          {/* Paste directly from Excel / Google Sheets */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-600">
                <ClipboardPaste className="h-3.5 w-3.5 text-emerald-700" />
                <span>O pega directamente tus filas desde Excel / Google Sheets</span>
              </label>
              {rawText && (
                <button
                  type="button"
                  onClick={() => {
                    setRawText('');
                    setFileName(null);
                    setResult(null);
                    setError(null);
                  }}
                  className="text-xs font-bold text-slate-500 hover:text-red-700 hover:underline"
                >
                  Limpiar
                </button>
              )}
            </div>
            <textarea
              rows={5}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setResult(null);
                setError(null);
              }}
              placeholder={
                'Ejemplo (con o sin encabezados):\nApellidos, Nombres, Teléfono\nLópez García, María Elena, 6671234567\nPérez Hernández, Carlos, 6679876543\n\nTambién acepta: Nombre Completo + Teléfono copiado directo de Excel.'
              }
              className="w-full rounded-2xl border border-slate-300 bg-slate-50/70 p-3.5 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          {/* Duplicate skipping option */}
          <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={skipDuplicates}
              onChange={(e) => setSkipDuplicates(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
            />
            <span>
              <strong className="text-slate-900">Omitir pacientes duplicados</strong> (si ya existe
              un expediente con el mismo nombre completo o el mismo teléfono de 10 dígitos).
            </span>
          </label>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3.5 text-sm font-semibold text-emerald-950">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
              <div>
                <p className="font-extrabold">Importación completada</p>
                <p className="mt-0.5 text-xs">
                  <strong>{result.imported}</strong> paciente(s) nuevo(s) importado(s) ·{' '}
                  <strong>{result.skippedDuplicates}</strong> duplicado(s) omitido(s)
                  {result.skippedInvalid > 0
                    ? ` · ${result.skippedInvalid} fila(s) incompleta(s) omitida(s)`
                    : ''}
                  .
                </p>
              </div>
            </div>
          )}

          {/* Live preview table */}
          {previewRows.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                  Vista previa ({previewRows.length} paciente(s) detectado(s))
                </p>
                {previewRows.length > 50 && (
                  <span className="text-[11px] font-semibold text-slate-500">
                    Mostrando primeros 50 registros
                  </span>
                )}
              </div>
              <div className="max-h-60 overflow-auto rounded-2xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 text-[11px] font-extrabold uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Apellidos</th>
                      <th className="px-3 py-2">Nombres</th>
                      <th className="px-3 py-2">Teléfono</th>
                      <th className="px-3 py-2">Diabetes</th>
                      <th className="px-3 py-2">Alergias / Notas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {previewRows.slice(0, 50).map((row, idx) => (
                      <tr key={`${row.apellidos}-${row.nombres}-${idx}`} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono text-slate-400">{idx + 1}</td>
                        <td className="px-3 py-2 font-bold text-slate-900">{row.apellidos}</td>
                        <td className="px-3 py-2 font-semibold text-slate-700">{row.nombres}</td>
                        <td className="px-3 py-2 font-mono text-slate-700">
                          {row.telefono || '—'}
                        </td>
                        <td className="px-3 py-2">
                          {row.tiene_diabetes ? (
                            <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-extrabold text-red-800">
                              Sí
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-2 text-slate-500">
                          {[row.alergias_medicamentos, row.alerta_clinica_nota]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            disabled={importing}
            onClick={handleCloseAndReset}
            className="min-h-[44px] rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-100"
          >
            {result ? 'Cerrar' : 'Cancelar'}
          </button>

          {!result && (
            <button
              type="button"
              disabled={importing || previewRows.length === 0}
              onClick={() => void handleConfirmImport()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-emerald-700 px-6 text-sm font-extrabold text-white shadow-sm hover:bg-emerald-800 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              <span>
                {importing
                  ? 'Importando expedientes...'
                  : `Importar ${previewRows.length} paciente(s)`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

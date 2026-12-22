'use strict';

const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { INPUT_DIR, OUTPUT_DIR } = require('./config');

const RUC_HEADERS = new Set([
  'RUC', 'RUCSTR', 'NUMERO RUC', 'NUMERO_RUC', 'NUMERO DOCUMENTO', 'NUMERO_DOCUMENTO', 'NRO RUC', 'NRO_RUC'
]);

const PHONE_HEADERS = new Set([
  'CELULAR', 'CELULARES', 'TELEFONO', 'TELÉFONO', 'TELEFONO CELULAR', 'TELÉFONO CELULAR',
  'NUMERO CELULAR', 'NÚMERO CELULAR', 'NUMERO TELEFONO', 'NÚMERO TELÉFONO',
  'NRO CELULAR', 'NRO. CELULAR', 'MOVIL', 'MÓVIL', 'LINEA MOVIL', 'LÍNEA MÓVIL',
  'CONTACTDESCRIPTION', 'NUMERO', 'NÚMERO'
]);

function ensureDirs() {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

// ============================================================
// CHECKPOINTS
// ============================================================

function getCheckpointPath(baseName) {
  return path.join(OUTPUT_DIR, `checkpoint_${baseName}.json`);
}

function loadCheckpoint(baseName) {
  const cpPath = getCheckpointPath(baseName);
  if (!fs.existsSync(cpPath)) {
    return { lastIndex: -1, savedThroughIndex: -1, parte: 1, totalRucs: null };
  }
  try {
    const data = JSON.parse(fs.readFileSync(cpPath, 'utf8'));
    const lastIndex = Number.isInteger(data.lastIndex) ? data.lastIndex : -1;
    // Checkpoints antiguos (sin journal): lo procesado estaba guardado en Excel.
    const savedThroughIndex = Number.isInteger(data.savedThroughIndex) ? data.savedThroughIndex : lastIndex;
    const parte = Number.isInteger(data.parte) && data.parte > 0 ? data.parte : 1;
    const totalRucs = Number.isInteger(data.totalRucs) ? data.totalRucs : null;
    return { lastIndex, savedThroughIndex, parte, totalRucs };
  } catch (e) {
    console.warn(`⚠️ Checkpoint corrupto (${cpPath}), iniciando desde 0:`, e.message);
    return { lastIndex: -1, savedThroughIndex: -1, parte: 1, totalRucs: null };
  }
}

function saveCheckpoint(baseName, data, quiet = false) {
  const cpPath = getCheckpointPath(baseName);
  const tmpPath = `${cpPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, cpPath);
  if (!quiet) {
    console.log(`📌 Checkpoint actualizado (${path.basename(cpPath)}): lastIndex=${data.lastIndex} | siguiente Parte=${data.parte}`);
  }
}

// ============================================================
// JOURNAL: filas procesadas pero aún no volcadas a Excel.
// Permite checkpoints frecuentes (cada N RUCs) sin generar
// un archivo Excel nuevo en cada checkpoint.
// ============================================================

function getJournalPath(baseName) {
  return path.join(OUTPUT_DIR, `journal_${baseName}.jsonl`);
}

function appendJournal(baseName, entries) {
  if (!entries || entries.length === 0) return;
  const payload = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
  fs.appendFileSync(getJournalPath(baseName), payload, 'utf8');
}

function readJournal(baseName) {
  const jPath = getJournalPath(baseName);
  if (!fs.existsSync(jPath)) return [];
  const rows = [];
  for (const line of fs.readFileSync(jPath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (_) {
      break; // línea corrupta (corte a mitad de escritura): se descarta el resto
    }
  }
  return rows;
}

function clearJournal(baseName) {
  const jPath = getJournalPath(baseName);
  if (fs.existsSync(jPath)) fs.unlinkSync(jPath);
}

// ============================================================
// ENTRADA
// ============================================================

function listExcelFiles() {
  if (!fs.existsSync(INPUT_DIR)) return [];
  return fs.readdirSync(INPUT_DIR).filter(f => f.toLowerCase().endsWith('.xlsx'));
}

function normalizeRuc(raw) {
  let val = String(raw || '').trim();
  if (!val) return null;
  val = val.replace(/\.0+$/, '').replace(/\D/g, '');
  if (!val) return null;
  val = val.padStart(11, '0');
  return val.length === 11 ? val : null;
}

function normalizePhones(raw) {
  const s = String(raw || '').trim();
  if (!s) return [];

  // Una celda puede traer varios números separados por , ; / |
  const chunks = /[,;/|]/.test(s) ? s.split(/[,;/|]+/) : [s];
  const out = [];

  for (const chunk of chunks) {
    let digits = chunk.replace(/\.0+$/, '').replace(/\D/g, '');
    if (!digits) continue;
    if (digits.length > 9 && digits.startsWith('51')) digits = digits.slice(2); // +51
    if (digits.length > 9) digits = digits.slice(-9);
    if (digits.length >= 6) out.push(digits);
  }

  return out;
}

async function readExcelData(filePath) {
  console.log('📖 Leyendo Excel (RUC + celular) en modo streaming...');

  const rucs = [];
  const seenRucs = new Set();
  const phonesByRuc = new Map();
  let duplicateRucs = 0;
  let duplicatePhones = 0;
  let rucCol = -1;
  let phoneCol = -1;
  let firstWorksheet = true;

  const workbookReader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    entries: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit'
  });

  for await (const worksheetReader of workbookReader) {
    if (!firstWorksheet) break;
    firstWorksheet = false;

    console.log(`📄 Procesando hoja: ${worksheetReader.name || 'Hoja 1'}`);

    for await (const row of worksheetReader) {
      if (row.number === 1) {
        for (let i = 1; i < row.values.length; i++) {
          const value = (row.getCell(i).text || '').trim().toUpperCase();
          if (rucCol === -1 && RUC_HEADERS.has(value)) { rucCol = i; continue; }
          if (phoneCol === -1 && PHONE_HEADERS.has(value)) phoneCol = i;
        }
        if (rucCol === -1) {
          console.warn('⚠️ No se encontró cabecera RUC conocida. Se usará la columna 1.');
          rucCol = 1;
        }
        if (phoneCol === -1) {
          console.warn('⚠️ No se encontró cabecera de celular. No se validarán números telefónicos.');
        }
        console.log(`✅ Columnas detectadas: RUC=${rucCol} | Celular=${phoneCol === -1 ? 'ninguna' : phoneCol}`);
        continue;
      }

      if (rucCol === -1) continue;

      const ruc = normalizeRuc(row.getCell(rucCol).text);
      if (!ruc) continue;

      if (seenRucs.has(ruc)) duplicateRucs++;
      else { seenRucs.add(ruc); rucs.push(ruc); }

      if (phoneCol !== -1) {
        const phones = normalizePhones(row.getCell(phoneCol).text);
        if (phones.length) {
          let set = phonesByRuc.get(ruc);
          if (!set) { set = new Set(); phonesByRuc.set(ruc, set); }
          for (const phone of phones) {
            if (set.has(phone)) duplicatePhones++;
            else set.add(phone);
          }
        }
      }

      if (row.number % 10000 === 0) {
        const mem = process.memoryUsage();
        console.log(`   📊 Filas leídas: ${row.number.toLocaleString()} | RUCs únicos: ${rucs.length.toLocaleString()} | Celulares: ${Array.from(phonesByRuc.values()).reduce((a, s) => a + s.size, 0).toLocaleString()} | Heap: ${Math.round(mem.heapUsed / 1024 / 1024)} MB`);
      }
    }
  }

  const totalPhones = Array.from(phonesByRuc.values()).reduce((acc, s) => acc + s.size, 0);
  console.log(`✅ Lectura terminada: ${rucs.length.toLocaleString()} RUCs únicos | ${totalPhones.toLocaleString()} celulares asociados (${duplicateRucs.toLocaleString()} RUCs duplicados y ${duplicatePhones.toLocaleString()} celulares repetidos descartados).`);

  return { rucs, phonesByRuc, duplicateRucs, duplicatePhones };
}

// ============================================================
// SALIDA
// ============================================================

async function saveChunkToExcel(rows, baseName, parte) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Resultados');

  ws.columns = [
    { header: 'RUC',                    key: 'ruc',                    width: 20 },
    { header: 'EstadoConsulta',         key: 'estado',                 width: 16 },
    { header: 'CelularesExcel',         key: 'celularesExcel',         width: 32 },
    { header: 'CelularesCoincidentes',  key: 'celularesCoincidentes',  width: 32 },
    { header: 'CelularesNoCoincidentes', key: 'celularesNoCoincidentes', width: 32 },
    { header: 'LineasCoincidentes',     key: 'lineasCoincidentes',     width: 18 },
    { header: 'LineasNoCoincidentes',   key: 'lineasNoCoincidentes',   width: 20 },
    { header: 'NoCoincidenciasMovistar', key: 'noCoincidenciasMovistar', width: 22 },
    { header: 'NoCoincidenciasClaro',   key: 'noCoincidenciasClaro',   width: 20 },
    { header: 'NoCoincidenciasEntel',   key: 'noCoincidenciasEntel',   width: 20 },
    { header: 'NoCoincidenciasOtros',   key: 'noCoincidenciasOtros',   width: 20 },
    { header: 'LineasMovistar',         key: 'lineasMovistar',         width: 16 },
    { header: 'LineasEntel',            key: 'lineasEntel',            width: 14 },
    { header: 'LineasClaro',            key: 'lineasClaro',            width: 14 },
    { header: 'LineasOtros',            key: 'lineasOtros',            width: 14 },
    { header: 'LineasCompetencia',      key: 'lineasCompetencia',      width: 17 },
    { header: 'LineasTotales',          key: 'lineasTotales',          width: 15 },
  ];
  rows.forEach(r => ws.addRow(r));

  // Hoja "Resumen": porcentajes de coincidencia por empresa y total de esta parte
  const resumen = wb.addWorksheet('Resumen');
  resumen.columns = [
    { header: 'Empresa', key: 'empresa', width: 18 },
    { header: 'Lineas', key: 'lineas', width: 12 },
    { header: 'Coinciden', key: 'coinciden', width: 12 },
    { header: 'NoCoinciden', key: 'noCoinciden', width: 12 },
    { header: '%Coincidencia', key: 'pct', width: 16 },
  ];

  const empresas = [
    ['Movistar', 'lineasMovistar', 'noCoincidenciasMovistar'],
    ['Claro', 'lineasClaro', 'noCoincidenciasClaro'],
    ['Entel', 'lineasEntel', 'noCoincidenciasEntel'],
    ['Otros', 'lineasOtros', 'noCoincidenciasOtros'],
  ];

  const addResumenRow = (data) => {
    const r = resumen.addRow(data);
    r.getCell('pct').numFmt = '0.0%';
  };

  let totalLineas = 0;
  let totalCoinciden = 0;
  let totalNoCoinciden = 0;

  for (const [nombre, keyLineas, keyNoMatch] of empresas) {
    const lineas = rows.reduce((acc, r) => acc + (r[keyLineas] || 0), 0);
    const noCoinciden = rows.reduce((acc, r) => acc + (r[keyNoMatch] || 0), 0);
    const coinciden = lineas - noCoinciden;
    totalLineas += lineas;
    totalCoinciden += coinciden;
    totalNoCoinciden += noCoinciden;
    addResumenRow({
      empresa: nombre,
      lineas,
      coinciden,
      noCoinciden,
      pct: lineas > 0 ? coinciden / lineas : 0,
    });
  }

  addResumenRow({
    empresa: 'TOTAL',
    lineas: totalLineas,
    coinciden: totalCoinciden,
    noCoinciden: totalNoCoinciden,
    pct: totalLineas > 0 ? totalCoinciden / totalLineas : 0,
  });

  const date = new Date().toISOString().split('T')[0];
  let file = `${baseName}_Parte_${parte}_Resultado_Osiptel_${date}.xlsx`;
  let out = path.join(OUTPUT_DIR, file);
  let n = 2;
  while (fs.existsSync(out)) {
    file = `${baseName}_Parte_${parte}_Resultado_Osiptel_${date} (${n}).xlsx`;
    out = path.join(OUTPUT_DIR, file);
    n++;
  }
  await wb.xlsx.writeFile(out);
  console.log(`✅ Guardado chunk: ${out}`);
}

function classifyOperator(op) {
  const s = (op || '').toUpperCase();
  if (s.includes('ENTEL PERU S.A.')) return 'entel';
  if (s.includes('TELEFONICA DEL PERU S.A.A.')) return 'movistar';
  if (s.includes('AMERICA MOVIL PERU S.A.C.')) return 'claro';
  return 'otros';
}

function countByOperator(ops) {
  const counts = { claro: 0, entel: 0, movistar: 0, otros: 0 };
  for (const op of ops) counts[classifyOperator(op)]++;

  return {
    lineasClaro: counts.claro,
    lineasEntel: counts.entel,
    lineasMovistar: counts.movistar,
    lineasOtros: counts.otros,
    lineasCompetencia: counts.entel + counts.movistar,
    lineasTotales: counts.claro + counts.entel + counts.movistar + counts.otros,
  };
}

module.exports = {
  ensureDirs,
  getCheckpointPath,
  loadCheckpoint,
  saveCheckpoint,
  appendJournal,
  readJournal,
  clearJournal,
  listExcelFiles,
  normalizeRuc,
  normalizePhones,
  readExcelData,
  saveChunkToExcel,
  classifyOperator,
  countByOperator,
};

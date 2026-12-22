'use strict';

const path = require('path');
const readline = require('readline');
const { sleep, randBetween, logMemory, tryGarbageCollect } = require('./utils');
const {
  INPUT_DIR,
  SAVE_EVERY,
  CHECKPOINT_EVERY_RUCS,
  LONG_PAUSE_EVERY_RUCS,
  LONG_PAUSE_MS,
  DELAY_BETWEEN_RUCS,
  REFRESH_EVERY_RUCS,
  RESTART_BROWSER_EVERY_RUCS,
} = require('./config');
const {
  ensureDirs,
  loadCheckpoint,
  saveCheckpoint,
  readExcelData,
  saveChunkToExcel,
  countByOperator,
  classifyOperator,
  appendJournal,
  readJournal,
  clearJournal,
} = require('./excel');
const { selectFile } = require('./ui');
const { launchBrowser, getOrCreatePage, reloadConsultas, restartBrowser, killChrome } = require('./browser/session');
const { runQueryResilient, setTableTo100Inside } = require('./query');

// ============================================================
// ARGUMENTOS Y MODO DE EJECUCIÓN
// ============================================================

function parseArgs() {
  const args = process.argv.slice(2);
  let file = null;
  let limit = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--limit') {
      const n = parseInt(args[i + 1], 10);
      if (Number.isInteger(n) && n > 0) limit = n;
      i++;
    } else if (arg.startsWith('--limit=')) {
      const n = parseInt(arg.split('=')[1], 10);
      if (Number.isInteger(n) && n > 0) limit = n;
    } else if (!file) {
      file = arg;
    }
  }

  return { file, limit };
}

async function askRunLimit() {
  if (!process.stdin.isTTY) return null;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise(resolve => {
    rl.question('Modo de ejecución: 1) Excel completo  2) Prueba 10 RUCs  3) Prueba 20 RUCs  4) Prueba 50 RUCs → ', resolve);
  });
  rl.close();

  const map = { '2': 10, '3': 20, '4': 50 };
  return map[answer.trim()] || null;
}

// ============================================================
// VALIDACIÓN DE CELULARES
// ChecaTusLíneas muestra solo los primeros dígitos del número
// (el resto son asteriscos), así que se compara por prefijo.
// ============================================================

function phonesMatch(excelPhone, visibleDigits) {
  if (!visibleDigits) return false;
  const min = Math.min(excelPhone.length, visibleDigits.length);
  if (min < 3) return false;
  return excelPhone.slice(0, min) === visibleDigits.slice(0, min);
}

function analyzeMatches(excelPhones, registros) {
  const lineas = registros.map(r => ({
    operador: r.operador || '',
    visible: String(r.numero || '').replace(/\D/g, ''),
  }));

  const coincidentes = [];
  const noCoincidentes = [];
  for (const phone of excelPhones) {
    if (lineas.some(l => phonesMatch(phone, l.visible))) coincidentes.push(phone);
    else noCoincidentes.push(phone);
  }

  const noCoincidenciasPorOperador = { movistar: 0, claro: 0, entel: 0, otros: 0 };
  const otrosDetalle = new Map();
  let lineasCoincidentes = 0;
  let lineasNoCoincidentes = 0;

  for (const linea of lineas) {
    if (excelPhones.some(phone => phonesMatch(phone, linea.visible))) {
      lineasCoincidentes++;
      continue;
    }
    lineasNoCoincidentes++;
    const bucket = classifyOperator(linea.operador);
    noCoincidenciasPorOperador[bucket]++;
    if (bucket === 'otros') {
      const name = linea.operador.trim() || 'DESCONOCIDO';
      otrosDetalle.set(name, (otrosDetalle.get(name) || 0) + 1);
    }
  }

  return {
    coincidentes,
    noCoincidentes,
    lineasCoincidentes,
    lineasNoCoincidentes,
    noCoincidenciasPorOperador,
    otrosDetalle,
  };
}

// ============================================================
// MAIN
// ============================================================

async function main() {
  ensureDirs();

  const { file: fileArg, limit: limitArg } = parseArgs();

  let parte = 1;
  let savedThroughIndex = -1;
  let lastProcessedIndex = -1;
  let buffer = [];
  let journalPending = [];
  let baseName = null;
  let selectedFile = null;
  let browserRef = null;
  let shuttingDown = false;
  let saveInProgress = null;
  let limit = null;
  let rucs = [];
  let phonesByRuc = new Map();

  const stats = {
    startedAt: Date.now(),
    procesados: 0,
    consultasOk: 0,
    sinDatos: 0,
    conLineas: 0,
    sinLineas: 0,
    rucsConCelulares: 0,
    rucsSinCelulares: 0,
    rucsConCoincidencia: 0,
    porOperador: { claro: 0, entel: 0, movistar: 0, otros: 0 },
    lineasTotales: 0,
    lineasCompetencia: 0,
    lineasCoincidentes: 0,
    lineasNoCoincidentes: 0,
    noCoincidenciasPorOperador: { claro: 0, entel: 0, movistar: 0, otros: 0 },
    otrosNoCoinciden: new Map(),
    celularesExcel: 0,
    celularesCoinciden: 0,
    celularesNoCoinciden: 0,
  };

  function printSummary() {
    if (stats.procesados === 0) return;

    const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '0.0%');
    const elapsedSec = Math.round((Date.now() - stats.startedAt) / 1000);
    const hhmmss = new Date(elapsedSec * 1000).toISOString().slice(11, 19);
    const ops = stats.porOperador;
    const nm = stats.noCoincidenciasPorOperador;
    const otrosTop = Array.from(stats.otrosNoCoinciden.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    console.log('\n================ RESUMEN ================');
    console.log(`Duración: ${hhmmss} | RUCs procesados: ${stats.procesados} (~${Math.round(elapsedSec / stats.procesados)} s/RUC)`);
    console.log('');
    console.log('RUCs');
    console.log(`  Consulta OK: ${stats.consultasOk} | Sin datos: ${stats.sinDatos}`);
    console.log(`  Con líneas: ${stats.conLineas} | Sin líneas: ${stats.sinLineas}`);
    console.log(`  Con celulares en Excel: ${stats.rucsConCelulares} | Sin celulares: ${stats.rucsSinCelulares}`);
    console.log(`  Con al menos una coincidencia: ${stats.rucsConCoincidencia} (${pct(stats.rucsConCoincidencia, stats.procesados)})`);
    console.log('');
    console.log('Líneas por empresa (coincidencia con celulares del Excel)');
    const empresasResumen = [
      ['Movistar', ops.movistar, nm.movistar],
      ['Claro', ops.claro, nm.claro],
      ['Entel', ops.entel, nm.entel],
      ['Otros', ops.otros, nm.otros],
    ];
    for (const [nombre, lineas, noCoinciden] of empresasResumen) {
      const coinciden = lineas - noCoinciden;
      console.log(`  ${nombre}: ${lineas} líneas | coinciden ${coinciden} (${pct(coinciden, lineas)}) | no coinciden ${noCoinciden}`);
    }
    console.log(`  Competencia (Movistar+Entel): ${stats.lineasCompetencia}`);
    console.log(`  TOTAL: ${stats.lineasTotales} líneas | coinciden ${stats.lineasCoincidentes} (${pct(stats.lineasCoincidentes, stats.lineasTotales)}) | no coinciden ${stats.lineasNoCoincidentes}`);
    if (otrosTop.length) {
      console.log(`  Detalle Otros sin coincidencia: ${otrosTop.map(([n, c]) => `${n} (${c})`).join(' | ')}`);
    }
    console.log('');
    console.log('Celulares del Excel');
    console.log(`  Total: ${stats.celularesExcel} | Coinciden: ${stats.celularesCoinciden} (${pct(stats.celularesCoinciden, stats.celularesExcel)}) | No coinciden: ${stats.celularesNoCoinciden}`);
    console.log('=========================================\n');
  }

  async function flushPendingBuffer(reason = '') {
    if (saveInProgress) {
      try { await saveInProgress; } catch (_) {}
    }

    if (!baseName || buffer.length === 0) return false;

    const rowsToSave = buffer.splice(0, buffer.length);
    const parteActual = parte;
    const savedUpToIndex = lastProcessedIndex;

    console.log(`💾 ${reason ? reason + ': ' : ''}guardando ${rowsToSave.length} fila(s) pendiente(s) en la Parte ${parteActual}...`);

    saveInProgress = saveChunkToExcel(rowsToSave, baseName, parteActual);

    try {
      await saveInProgress;
      parte++;
      savedThroughIndex = savedUpToIndex;
      saveCheckpoint(baseName, {
        fileName: selectedFile,
        lastIndex: savedUpToIndex,
        savedThroughIndex,
        parte,
        totalRucs: rucs.length,
        updatedAt: new Date().toISOString(),
      });
      clearJournal(baseName);
      journalPending = [];
      return true;
    } catch (e) {
      buffer.unshift(...rowsToSave);
      throw e;
    } finally {
      saveInProgress = null;
    }
  }

  async function closeBrowserSafely() {
    if (!browserRef) return;

    try {
      if (browserRef.browser) {
        await browserRef.browser.close().catch(() => {});
      }
    } catch (_) {}

    killChrome();
  }

  async function gracefulShutdown(reason, error = null, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`\n🛑 Detención detectada: ${reason}`);
    if (error) console.error('🧯 Detalle:', error && error.stack ? error.stack : error);

    try {
      const saved = await flushPendingBuffer('Guardado de emergencia');
      if (!saved) console.log('💾 No había filas pendientes por guardar.');
    } catch (saveError) {
      console.error('❌ No se pudo guardar el buffer pendiente:', saveError && saveError.stack || saveError);
      exitCode = 1;
    }

    printSummary();
    await closeBrowserSafely();

    console.log('👋 Proceso cerrado de forma controlada.');
    process.exit(exitCode);
  }

  process.once('SIGINT', () => { void gracefulShutdown('Ctrl+C / SIGINT', null, 130); });
  process.once('SIGTERM', () => { void gracefulShutdown('SIGTERM', null, 143); });
  process.once('SIGHUP', () => { void gracefulShutdown('SIGHUP', null, 129); });

  if (process.platform === 'win32') {
    process.once('SIGBREAK', () => { void gracefulShutdown('Ctrl+Break / SIGBREAK', null, 131); });
  }

  process.once('uncaughtException', (err) => { void gracefulShutdown('uncaughtException', err, 1); });
  process.once('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    void gracefulShutdown('unhandledRejection', err, 1);
  });

  selectedFile = await selectFile(fileArg);
  if (!selectedFile) return;

  baseName = path.basename(selectedFile, path.extname(selectedFile));

  limit = limitArg || await askRunLimit();
  const isTest = Number.isInteger(limit) && limit > 0;
  if (isTest) baseName = `${baseName}_Prueba${limit}`;

  const excelPath = path.join(INPUT_DIR, selectedFile);
  const excelData = await readExcelData(excelPath);
  rucs = excelData.rucs;
  phonesByRuc = excelData.phonesByRuc;

  if (!rucs.length) {
    console.log('No se encontraron RUCs en el archivo.');
    return;
  }

  const totalObjetivo = isTest ? Math.min(limit, rucs.length) : rucs.length;
  if (isTest) {
    console.log(`🧪 Modo prueba: ${totalObjetivo} de ${rucs.length} RUCs únicos (checkpoint y salidas con sufijo "_Prueba${limit}").`);
  }

  // Checkpoint: se reanuda solo si corresponde a la misma lista de RUCs
  const cp = loadCheckpoint(baseName);
  const checkpointCompatible = cp.totalRucs === null || cp.totalRucs === rucs.length;
  if (!checkpointCompatible) {
    console.warn(`⚠️ El checkpoint corresponde a otra lista (${cp.totalRucs} RUCs vs ${rucs.length} actuales). Se ignora y se inicia desde cero.`);
    clearJournal(baseName);
  } else {
    parte = cp.parte;
    savedThroughIndex = cp.savedThroughIndex;
    lastProcessedIndex = cp.lastIndex;
  }

  // Recuperar del journal las filas procesadas que aún no se volcaron a Excel
  if (checkpointCompatible) {
    const journalRows = readJournal(baseName)
      .filter(r => Number.isInteger(r.i) && r.i > savedThroughIndex)
      .sort((a, b) => a.i - b.i);

    if (journalRows.length) {
      console.log(`📌 Journal recuperado: ${journalRows.length} fila(s) desde el índice ${journalRows[0].i}.`);
      buffer = journalRows.map(({ i, ...row }) => row);
      lastProcessedIndex = Math.max(lastProcessedIndex, journalRows[journalRows.length - 1].i);
    }
  }

  const startIndex = lastProcessedIndex + 1;

  if (startIndex >= totalObjetivo) {
    console.log(`✅ Ya se procesaron los ${totalObjetivo} RUCs objetivo (lastIndex=${lastProcessedIndex}).`);
    return;
  }

  console.log(`Se encontraron ${rucs.length} RUCs únicos. Iniciando desde índice ${startIndex} (RUC ${rucs[startIndex]}) | Parte ${parte}…`);
  logMemory('   ');

  const browser = await launchBrowser();
  const { context, page } = await getOrCreatePage(browser);
  browserRef = { browser, context, page, restarts: 0 };

  console.log('🌐 Chrome conectado. Iniciando flujo…');

  const RUC_PRUEBA = '20100070970';
  console.log(`⚙️ Inicializando con RUC de prueba ${RUC_PRUEBA}…`);
  await runQueryResilient(browserRef, RUC_PRUEBA);

  if (shuttingDown) return;

  await setTableTo100Inside(browserRef.page).catch(() => {});

  let sinceRefresh = 0;
  let sinceBrowserRestart = 0;

  for (let i = startIndex; i < totalObjetivo; i++) {
    if (shuttingDown) break;

    const ruc = rucs[i];
    console.log(`(${i + 1}/${totalObjetivo}) RUC ${ruc}`);

    if (sinceBrowserRestart >= RESTART_BROWSER_EVERY_RUCS) {
      await restartBrowser(browserRef, 'Mantenimiento periódico:');
      sinceBrowserRestart = 0;
      sinceRefresh = 0;
    } else if (sinceRefresh >= REFRESH_EVERY_RUCS) {
      console.log('🔄 Mantenimiento: recargando /Consultas…');
      await reloadConsultas(browserRef, 'Mantenimiento:');
      sinceRefresh = 0;
    }

    if (shuttingDown) break;

    const data = await runQueryResilient(browserRef, ruc);
    if (shuttingDown) break;

    const excelPhones = Array.from(phonesByRuc.get(ruc) || []);
    const registros = (data && Array.isArray(data.registros)) ? data.registros : [];
    const {
      coincidentes,
      noCoincidentes,
      lineasCoincidentes,
      lineasNoCoincidentes,
      noCoincidenciasPorOperador,
      otrosDetalle,
    } = analyzeMatches(excelPhones, registros);
    const counts = countByOperator(registros.map(r => r.operador));

    const row = {
      ruc,
      estado: data && data.ok ? 'OK' : 'SIN DATOS',
      celularesExcel: excelPhones.join('; '),
      celularesCoincidentes: coincidentes.join('; '),
      celularesNoCoincidentes: noCoincidentes.join('; '),
      lineasCoincidentes,
      lineasNoCoincidentes,
      noCoincidenciasMovistar: noCoincidenciasPorOperador.movistar,
      noCoincidenciasClaro: noCoincidenciasPorOperador.claro,
      noCoincidenciasEntel: noCoincidenciasPorOperador.entel,
      noCoincidenciasOtros: noCoincidenciasPorOperador.otros,
      ...counts,
    };

    stats.procesados++;
    if (row.estado === 'OK') stats.consultasOk++; else stats.sinDatos++;
    if (row.lineasTotales > 0) stats.conLineas++; else stats.sinLineas++;
    if (excelPhones.length) stats.rucsConCelulares++; else stats.rucsSinCelulares++;
    if (coincidentes.length) stats.rucsConCoincidencia++;
    stats.porOperador.claro += row.lineasClaro;
    stats.porOperador.entel += row.lineasEntel;
    stats.porOperador.movistar += row.lineasMovistar;
    stats.porOperador.otros += row.lineasOtros;
    stats.lineasTotales += row.lineasTotales;
    stats.lineasCompetencia += row.lineasCompetencia;
    stats.lineasCoincidentes += lineasCoincidentes;
    stats.lineasNoCoincidentes += lineasNoCoincidentes;
    for (const bucket of Object.keys(stats.noCoincidenciasPorOperador)) {
      stats.noCoincidenciasPorOperador[bucket] += noCoincidenciasPorOperador[bucket];
    }
    for (const [name, n] of otrosDetalle) {
      stats.otrosNoCoinciden.set(name, (stats.otrosNoCoinciden.get(name) || 0) + n);
    }
    stats.celularesExcel += excelPhones.length;
    stats.celularesCoinciden += coincidentes.length;
    stats.celularesNoCoinciden += noCoincidentes.length;

    if (data && data.ok) {
      console.log(`   ✅ Totales=${row.lineasTotales} (Claro ${row.lineasClaro} | Entel ${row.lineasEntel} | Movistar ${row.lineasMovistar} | Otros ${row.lineasOtros}) | Celulares coincidentes ${coincidentes.length}/${excelPhones.length} | Líneas no coincidentes ${lineasNoCoincidentes}`);
    } else {
      console.log('   ⚠️ Sin datos. Registrando ceros para seguir.');
    }

    buffer.push(row);
    journalPending.push({ i, ...row });
    lastProcessedIndex = i;
    sinceRefresh++;
    sinceBrowserRestart++;

    // Checkpoint frecuente: cada N RUCs al journal (sin crear Excel nuevos)
    if (journalPending.length >= CHECKPOINT_EVERY_RUCS) {
      appendJournal(baseName, journalPending);
      journalPending = [];
      saveCheckpoint(baseName, {
        fileName: selectedFile,
        lastIndex: i,
        savedThroughIndex,
        parte,
        totalRucs: rucs.length,
        updatedAt: new Date().toISOString(),
      }, true);
      console.log(`   📌 Progreso asegurado (journal): índice ${i}.`);
    }

    const isLast = (i === totalObjetivo - 1);
    if (buffer.length >= SAVE_EVERY || isLast) {
      await flushPendingBuffer(isLast ? 'Guardado final' : 'Guardado automático');
      tryGarbageCollect('   ');
      logMemory('   ');
    }

    if (shuttingDown) break;

    if (!isLast && (i + 1) % LONG_PAUSE_EVERY_RUCS === 0) {
      const pauseMs = randBetween(LONG_PAUSE_MS[0], LONG_PAUSE_MS[1]);
      console.log(`   Pausa larga de ${Math.round(pauseMs / 1000)}s antes de continuar...`);
      await sleep(pauseMs);
    }

    if (shuttingDown) break;

    if (!isLast) {
      await sleep(randBetween(DELAY_BETWEEN_RUCS[0], DELAY_BETWEEN_RUCS[1]));
    }
  }

  if (!shuttingDown) {
    await flushPendingBuffer('Guardado final de seguridad');
    await closeBrowserSafely();
    printSummary();
    console.log('🎉 Proceso finalizado.');
  }
}

module.exports = { main, analyzeMatches };

'use strict';

const { spawn, execSync } = require('child_process');
const { chromium } = require('patchright');
const { sleep, humanPause, logMemory, tryGarbageCollect } = require('../utils');
const { waitIfCaptchaPresent } = require('../captcha');
const {
  CHROME_PATH,
  CHROME_USER_DATA_DIR,
  CDP_PORT,
  CDP_ENDPOINT,
  CONSULTAS_URL,
  NAV_TIMEOUT_MS,
  MAX_OPEN_INTENTOS,
  SITE_RETRY_DELAY_MS,
} = require('../config');

const CHROME_ARGS = [
  `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${CHROME_USER_DATA_DIR}`,
  '--start-maximized',
  '--disable-notifications',
  '--no-default-browser-check',
  '--no-first-run',
];

// Proceso de Chrome que lanzamos nosotros (si aplica)
let chromeProcess = null;

function killChrome() {
  console.log('   🔴 Cerrando Chrome específico...');
  if (!chromeProcess || !chromeProcess.pid) return;

  try {
    execSync(`taskkill /PID ${chromeProcess.pid} /T /F`, { stdio: 'ignore' });
  } catch (e) {
    console.error('   ⚠️ No se pudo cerrar Chrome con taskkill, intentando process.kill...');
    try {
      process.kill(-chromeProcess.pid);
    } catch (err) {
      console.error('   ❌ Error al cerrar Chrome:', err.message);
    }
  }
  chromeProcess = null;
}

function launchChromeProcess() {
  console.log('   🚀 Abriendo Chrome con remote-debugging...');
  try {
    const child = spawn(CHROME_PATH, CHROME_ARGS, { detached: true, stdio: 'ignore' });
    chromeProcess = child;
    child.unref();
  } catch (e) {
    console.error('   ❌ Error al abrir Chrome:', e.message);
    throw e;
  }
}

async function connectToChrome() {
  console.log(`🌐 Intentando conectar a Chrome en ${CDP_ENDPOINT}...`);
  try {
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
    console.log('✅ Conexión exitosa a Chrome existente.');
    return browser;
  } catch (e) {
    console.log('⚠️ No hay Chrome en el puerto de depuración. Abriendo Chrome automáticamente...');
    launchChromeProcess();

    for (let attempts = 0; attempts < 30; attempts++) {
      try {
        const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
        console.log('✅ Chrome abierto y conectado.');
        return browser;
      } catch (err) {
        await sleep(1000);
      }
    }
    throw new Error('No se pudo conectar a Chrome después de abrirlo.');
  }
}

async function launchBrowser() {
  return connectToChrome();
}

async function getOrCreatePage(browser) {
  const contexts = browser.contexts();
  const context = contexts.length ? contexts[0] : await browser.newContext();
  const pages = context.pages();
  const page = pages.length ? pages[0] : await context.newPage();

  page.setDefaultTimeout(NAV_TIMEOUT_MS);
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
  return { context, page };
}

async function clearBrowserCache(context, page, tag = '') {
  if (!context || !page || page.isClosed?.()) return false;

  let session;
  try {
    session = await context.newCDPSession(page);
    await session.send('Network.enable').catch(() => {});
    await session.send('Network.clearBrowserCache');
    console.log(`${tag}Cache Chromium validado y limpiado.`);
    return true;
  } catch (e) {
    console.warn(`${tag}No se pudo validar/limpiar cache por CDP: ${e.message}`);
    return false;
  } finally {
    if (session) await session.detach().catch(() => {});
  }
}

async function validateConsultasReady(page, tag = '') {
  const state = await page.evaluate(() => {
    const input = document.querySelector('#NumeroDocumento, input[name="NumeroDocumento"]');
    const docType = document.querySelector('#IdTipoDoc, select[name="IdTipoDoc"]');
    const navigation = performance.getEntriesByType('navigation')[0];
    return {
      hasInput: Boolean(input),
      hasDocType: Boolean(docType),
      inputValue: input?.value || '',
      navigationType: navigation?.type || 'unknown',
    };
  }).catch(() => null);

  if (!state || !state.hasInput) {
    throw new Error('No se pudo validar el formulario de consultas después de recargar.');
  }

  if (state.inputValue) {
    await page.locator('#NumeroDocumento, input[name="NumeroDocumento"]').first().fill('').catch(() => {});
  }

  console.log(`${tag}Cache/UI validado (${state.navigationType}); formulario listo.`);
  return state;
}

async function openConsultas(context, existingPage = null) {
  let page = existingPage;

  if (!page || page.isClosed?.()) {
    try {
      page = await context.newPage();
    } catch (e) {
      throw new Error(`No se pudo crear nueva página (contexto cerrado): ${e.message}`);
    }
  }

  await page.bringToFront().catch(() => {});
  page.setDefaultTimeout(NAV_TIMEOUT_MS);
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);

  let intentos = 0;
  let lastError = null;

  while (intentos < MAX_OPEN_INTENTOS) {
    try {
      console.log(`🌐 Abriendo (intento ${intentos + 1}/${MAX_OPEN_INTENTOS}):`, CONSULTAS_URL);

      await page.goto(CONSULTAS_URL, {
        waitUntil: 'load',
        timeout: NAV_TIMEOUT_MS,
      });

      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await humanPause([2500, 4500]);

      await page.waitForSelector(
        'select#IdTipoDoc, select[name="IdTipoDoc"], input#NumeroDocumento, input[name="NumeroDocumento"]',
        { timeout: 40000 }
      );

      await waitIfCaptchaPresent(page, 'al abrir Consultas');
      await validateConsultasReady(page, '   ');

      console.log('✅ Página /Consultas cargada correctamente.');
      return page;
    } catch (e) {
      intentos++;
      lastError = e;
      console.warn(`   ⚠️ Intento ${intentos}/${MAX_OPEN_INTENTOS} fallido: ${e.message}`);

      const msg = String(e.message || '');
      if (msg.includes('Target page, context or browser has been closed')) {
        console.log('   🔄 Página/contexto cerrado. Creando nueva página...');
        try { await page.close().catch(() => {}); } catch (_) {}
        try {
          page = await context.newPage();
          await page.bringToFront().catch(() => {});
          page.setDefaultTimeout(NAV_TIMEOUT_MS);
          page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
        } catch (createErr) {
          console.error('   ❌ No se pudo crear nueva página:', createErr.message);
          throw new Error(`Contexto del navegador no disponible: ${createErr.message}`);
        }
      }

      if (intentos < MAX_OPEN_INTENTOS) {
        const waitMs = SITE_RETRY_DELAY_MS * intentos;
        console.log(`   ⏳ Esperando ${Math.round(waitMs / 1000)}s antes de reintentar...`);
        await sleep(waitMs);
      }
    }
  }

  throw new Error(`No se pudo cargar /Consultas después de ${MAX_OPEN_INTENTOS} intentos. Último error: ${lastError?.message || 'desconocido'}`);
}

async function reloadConsultas(browserRef, reason = '') {
  const tag = reason ? `   ${reason} ` : '   ';
  console.log(`${tag}Validando cache y recargando /Consultas...`);

  if (browserRef.page && !browserRef.page.isClosed?.()) {
    await clearBrowserCache(browserRef.context, browserRef.page, tag);
  }

  if (browserRef.page && !browserRef.page.isClosed?.()) {
    try {
      browserRef.page = await openConsultas(browserRef.context, browserRef.page);
      return browserRef.page;
    } catch (e) {
      console.warn(`${tag}No se pudo reutilizar la pestaña (${e.message}). Probando abrir una nueva...`);
    }
  }

  try {
    browserRef.page = await openConsultas(browserRef.context);
    return browserRef.page;
  } catch (e) {
    console.warn(`${tag}Contexto cerrado (${e.message}). Reiniciando Chrome...`);
  }

  browserRef.page = await restartBrowser(browserRef, tag);
  return browserRef.page;
}

async function restartBrowser(browserRef, reason = '') {
  const tag = reason ? `   ${reason} ` : '   ';
  console.log(`${tag}♻️ Reiniciando Chrome para liberar recursos...`);

  if (chromeProcess) {
    killChrome();
    await sleep(3000);
  } else {
    try { await browserRef.browser.close(); } catch (_) {}
    await sleep(2000);
  }

  const newBrowser = await launchBrowser();
  const { context, page } = await getOrCreatePage(newBrowser);
  browserRef.browser = newBrowser;
  browserRef.context = context;
  browserRef.page = await openConsultas(context, page);

  tryGarbageCollect(tag);
  logMemory(tag);

  return browserRef.page;
}

module.exports = {
  launchBrowser,
  getOrCreatePage,
  openConsultas,
  reloadConsultas,
  restartBrowser,
  killChrome,
};

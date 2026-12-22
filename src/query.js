'use strict';

const { sleep, randBetween, humanPause } = require('./utils');
const { waitIfCaptchaPresent } = require('./captcha');
const { moveMouseToLocator, waitBeforeWritingQuery } = require('./browser/human');
const { reloadConsultas, restartBrowser } = require('./browser/session');
const {
  HUMAN_PAGE_DELAY_MS,
  HUMAN_TYPING_DELAY_MS,
  MAX_ATTEMPTS_PER_RUC,
  MAX_BROWSER_RESTARTS,
  RETRY_DELAY_MS,
} = require('./config');

// ============================================================
// INTERACCIÓN CON LA TABLA
// ============================================================

async function setTableTo100Inside(page) {
  await page.waitForSelector('table tbody tr', { timeout: 60000 });
  await humanPause([1200, 2400]);

  await page.evaluate(() => {
    const sel = document.querySelector('select[name$="_length"]');
    if (sel) {
      const opt100 = Array.from(sel.options).find(o => o.value === '100' || /100/.test(o.textContent || ''));
      if (opt100 && sel.value !== opt100.value) {
        sel.value = opt100.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  });

  await humanPause([900, 1800]);
  await page.waitForFunction(() => {
    const tb = document.querySelector('table tbody');
    return tb && tb.querySelectorAll('tr').length > 0;
  }, null, { timeout: 60000 }).catch(() => {});
}

async function collectAllRowsInside(page) {
  return await page.evaluate(async ({ minPageDelay, maxPageDelay }) => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const randBetween = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

    const detectIndex = (re, fallback) => {
      const thead = document.querySelector('table thead');
      if (!thead) return fallback;
      const ths = Array.from(thead.querySelectorAll('th'));
      const idx = ths.findIndex(th => re.test((th.innerText || '').trim()));
      return idx >= 0 ? idx : fallback;
    };
    const operatorIndex = detectIndex(/operador/i, 3);
    const numberIndex = detectIndex(/servicio|n[uú]mero/i, 2);

    const getRowsFromCurrentPage = () => {
      const tb = document.querySelector('table tbody');
      const rows = Array.from(tb ? tb.querySelectorAll('tr') : []);
      return rows
        .map(tr => {
          const tds = tr.querySelectorAll('td');
          return {
            operador: (tds[operatorIndex]?.innerText || '').trim(),
            numero: (tds[numberIndex]?.innerText || '').trim(),
          };
        })
        .filter(r => r.operador || r.numero);
    };

    const allRows = [];

    while (true) {
      allRows.push(...getRowsFromCurrentPage());

      const nextBtn =
        document.querySelector('.dataTables_paginate a.paginate_button.next') ||
        Array.from(document.querySelectorAll('button,a')).find(b =>
          /siguiente/i.test(b.textContent || '')
        );

      if (!nextBtn || nextBtn.classList.contains('disabled')) break;

      nextBtn.click();
      await sleep(randBetween(minPageDelay, maxPageDelay));
      await sleep(randBetween(700, 1500));
    }

    return allRows;
  }, { minPageDelay: HUMAN_PAGE_DELAY_MS[0], maxPageDelay: HUMAN_PAGE_DELAY_MS[1] });
}

// ============================================================
// CONSULTA
// ============================================================

async function prepareQueryHuman(page, rucNorm, tag = '') {
  if (!(await waitIfCaptchaPresent(page, `${tag}antes de consultar`))) {
    console.log(`${tag}No se pudo resolver el CAPTCHA antes de la consulta.`);
    return false;
  }

  await page.bringToFront().catch(() => {});

  const docType = page.locator('#IdTipoDoc').first();
  if (await docType.count() > 0) {
    console.log(`${tag}Seleccionando tipo RUC...`);
    await docType.scrollIntoViewIfNeeded().catch(() => {});
    await humanPause();
    await moveMouseToLocator(page, docType);
    await docType.selectOption('2');
    await page.waitForFunction(() => document.querySelector('#IdTipoDoc')?.value === '2', null, { timeout: 5000 });
    await humanPause([700, 1400]);
  }

  const input = page.locator('#NumeroDocumento').first();
  if (await input.count() === 0) {
    console.log(`${tag}No se encontró el input de documento.`);
    return false;
  }

  console.log(`${tag}Escribiendo NumeroDocumento...`);
  await input.scrollIntoViewIfNeeded().catch(() => {});
  await waitBeforeWritingQuery(tag);
  await humanPause();
  await moveMouseToLocator(page, input);
  await input.click({ clickCount: 3, delay: randBetween(60, 160), timeout: 10000 });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A').catch(() => {});
  await input.press('Backspace').catch(() => {});
  await humanPause([300, 900]);
  await input.type(rucNorm, { delay: randBetween(HUMAN_TYPING_DELAY_MS[0], HUMAN_TYPING_DELAY_MS[1]) });
  await humanPause([900, 1800]);

  let currentValue = await input.inputValue().catch(() => '');
  if (currentValue !== rucNorm) {
    console.log(`${tag}El campo quedó "${currentValue}". Aplicando fallback...`);
    await page.evaluate((value) => {
      const el = document.querySelector('#NumeroDocumento');
      if (!el) return;
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    }, rucNorm);
    await humanPause([500, 1200]);
    currentValue = await input.inputValue().catch(() => '');
  }

  if (currentValue !== rucNorm) {
    console.log(`${tag}No se pudo escribir el RUC. Valor actual="${currentValue}".`);
    return false;
  }

  console.log(`${tag}Click en Consultar...`);
  const btnBuscar = page.locator('#btnBuscar').first();
  if (await btnBuscar.count() === 0) {
    console.log(`${tag}No se encontró #btnBuscar.`);
    return false;
  }

  await page.waitForFunction(() => {
    const btn = document.querySelector('#btnBuscar');
    return btn && !btn.disabled;
  }, null, { timeout: 10000 }).catch(() => {});

  let clicked = false;
  try {
    await btnBuscar.scrollIntoViewIfNeeded().catch(() => {});
    await humanPause();
    await moveMouseToLocator(page, btnBuscar);
    await btnBuscar.click({ delay: randBetween(120, 260), timeout: 10000 });
    clicked = true;
  } catch (e) {
    console.log(`${tag}Click normal falló (${e.message}). Probando click DOM...`);
    clicked = await page.evaluate(() => {
      const btn = document.querySelector('#btnBuscar');
      if (!btn) return false;
      btn.click();
      return true;
    });
  }

  await humanPause([2000, 3500]);
  if (!(await waitIfCaptchaPresent(page, `${tag}después de consultar`))) {
    console.log(`${tag}No se pudo resolver el CAPTCHA después de consultar.`);
    return false;
  }

  return clicked;
}

async function runQueryAttempt(page, ruc, tag = '') {
  const rucNorm = String(ruc).replace(/\D/g, '').padStart(11, '0');
  console.log(`${tag}Consultando RUC=${rucNorm}`);

  const okPrep = await prepareQueryHuman(page, rucNorm, tag);
  if (!okPrep) {
    console.log(`${tag}No se pudo preparar la UI.`);
    return { ok: false, operadores: [], rows: 0 };
  }

  try {
    await setTableTo100Inside(page);
  } catch (e) {
    if (!(await waitIfCaptchaPresent(page, `${tag}esperando resultados`))) {
      console.log(`${tag}No se pudo resolver el CAPTCHA después de resultados.`);
      return { ok: false, operadores: [], rows: 0 };
    }
    throw e;
  }

  await humanPause([1200, 2400]);
  const registros = await collectAllRowsInside(page);
  return { ok: true, registros, operadores: registros.map(r => r.operador), rows: registros.length };
}

async function runQueryResilient(browserRef, ruc) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_RUC; attempt++) {
    try {
      const res = await runQueryAttempt(browserRef.page, ruc, `   [Intento ${attempt}/${MAX_ATTEMPTS_PER_RUC}] `);
      if (res && res.ok) return res;

      console.log('   🔄 Recargando /Consultas (retry) …');
      await reloadConsultas(browserRef, 'Retry:');
    } catch (e) {
      console.warn('   ⚠️ Error en intento:', e.message);
      console.log('   ⏳ Verificando disponibilidad del sitio…');
      try {
        await reloadConsultas(browserRef, 'Retry error:');
      } catch (reloadErr) {
        console.warn('   ⚠️ No se pudo recargar /Consultas:', reloadErr.message);
      }
    }

    await sleep(randBetween(RETRY_DELAY_MS[0], RETRY_DELAY_MS[1]) * attempt);
  }

  if (browserRef.restarts < MAX_BROWSER_RESTARTS) {
    console.log('   ♻️ Reiniciando Chrome y reintentando…');
    try {
      await restartBrowser(browserRef, 'Post-fallos:');
    } catch (e) {
      console.warn('   ❌ Error al reiniciar el navegador:', e.message);
    }
    browserRef.restarts++;

    try {
      const res = await runQueryAttempt(browserRef.page, ruc, `   [Post-Restart ${browserRef.restarts}] `);
      if (res && res.ok) return res;
    } catch (e) {
      console.warn('   ❌ Falló incluso tras restart:', e.message);
    }
  }

  return { ok: false, operadores: [], rows: 0 };
}

module.exports = {
  setTableTo100Inside,
  collectAllRowsInside,
  prepareQueryHuman,
  runQueryAttempt,
  runQueryResilient,
};

'use strict';

const { sleep } = require('./utils');
const { MANUAL_CAPTCHA_TIMEOUT_MS } = require('./config');

// Aviso sonoro de consola para que notes que hace falta tu intervención.
function beep() {
  try { process.stdout.write('\x07'); } catch (_) {}
}

async function isCaptchaChallengeVisible(page) {
  return await page.evaluate(() => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 40 && rect.height > 40 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0';
    };

    // Cubre hCaptcha (el que usa el sitio hoy) y reCAPTCHA.
    // El frame del checkbox invisible mide 0x0; el desafío visible es grande.
    const frames = Array.from(document.querySelectorAll('iframe'));
    const visibleChallenge = frames.some(frame => {
      const src = (frame.getAttribute('src') || '').toLowerCase();
      const title = (frame.getAttribute('title') || '').toLowerCase();
      const haystack = `${src} ${title}`;
      if (!/hcaptcha|recaptcha/.test(haystack)) return false;
      if (!isVisible(frame)) return false;
      if (/bframe|challenge|desaf/.test(haystack)) return true;
      return frame.getBoundingClientRect().height > 100;
    });

    const bodyText = document.body?.innerText || '';
    const hasSecurityText = /captcha|validaci[oó]n de seguridad/i.test(bodyText) &&
      /resolver|verific|robot|seguridad/i.test(bodyText);

    return visibleChallenge || hasSecurityText;
  }).catch(() => false);
}

async function waitIfCaptchaPresent(page, where = '') {
  if (!(await isCaptchaChallengeVisible(page))) return true;

  await page.bringToFront().catch(() => {});
  beep();

  console.log(`   ⚠️ Validación de seguridad detectada ${where ? `(${where})` : ''}.`);
  console.log('   👉 Resuélvela manualmente en la ventana del navegador (hCaptcha/reCAPTCHA).');
  console.log(`   ⏳ Esperando hasta ${Math.round(MANUAL_CAPTCHA_TIMEOUT_MS / 1000)}s a que se complete...`);

  const start = Date.now();
  let lastNotice = start;

  while (Date.now() - start < MANUAL_CAPTCHA_TIMEOUT_MS) {
    await sleep(2000);
    if (!(await isCaptchaChallengeVisible(page))) {
      console.log('   ✅ CAPTCHA resuelto. Continuando...');
      await sleep(1500); // margen para que la página dispare la consulta
      return true;
    }

    if (Date.now() - lastNotice >= 30000) {
      lastNotice = Date.now();
      const remaining = Math.round((MANUAL_CAPTCHA_TIMEOUT_MS - (Date.now() - start)) / 1000);
      console.log(`   ⏳ CAPTCHA aún visible... (${remaining}s restantes)`);
      beep();
    }
  }

  console.log('   ❌ Tiempo de espera agotado. No se pudo resolver el CAPTCHA.');
  return false;
}

module.exports = { isCaptchaChallengeVisible, waitIfCaptchaPresent };

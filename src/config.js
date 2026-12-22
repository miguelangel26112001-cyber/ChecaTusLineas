'use strict';

// ============================================================
// CONFIGURACIÓN GLOBAL
// Valores por defecto + sobreescritura mediante .env / variables de entorno.
// ============================================================

function envInt(name, fallback) {
  const value = parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(value) ? value : fallback;
}

const ORIGIN = 'https://checatuslineas.osiptel.gob.pe';
const CDP_PORT = process.env.CDP_PORT || '9222';

module.exports = {
  // Directorios
  INPUT_DIR: process.env.INPUT_DIR || './Excels',
  OUTPUT_DIR: process.env.OUTPUT_DIR || './resultados_Osiptel',

  // Portal
  ORIGIN,
  CONSULTAS_URL: `${ORIGIN}/Consultas`,

  // Chrome / CDP
  CHROME_PATH: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  CHROME_USER_DATA_DIR: process.env.CHROME_USER_DATA_DIR || 'C:\\MiPerfilChromeOsiptel',
  CDP_PORT,
  CDP_ENDPOINT: process.env.CDP_ENDPOINT || `http://localhost:${CDP_PORT}`,

  // Tiempos e interacción humana (ms)
  NAV_TIMEOUT_MS: 120000,
  HUMAN_ACTION_DELAY_MS: [900, 2400],
  HUMAN_TYPING_DELAY_MS: [140, 320],
  HUMAN_PAGE_DELAY_MS: [2800, 6500],
  HUMAN_PRE_QUERY_WAIT_MS: [8000, 14000],
  DELAY_BETWEEN_RUCS: [16000, 28000],
  LONG_PAUSE_EVERY_RUCS: 12,
  LONG_PAUSE_MS: [70000, 130000],
  REFRESH_EVERY_RUCS: 3,

  // Robustez / guardado
  RESTART_BROWSER_EVERY_RUCS: 100,
  SAVE_EVERY: envInt('SAVE_EVERY', 500),
  CHECKPOINT_EVERY_RUCS: envInt('CHECKPOINT_EVERY_RUCS', 5),
  MAX_ATTEMPTS_PER_RUC: 4,
  MAX_BROWSER_RESTARTS: 3,
  SITE_RETRY_DELAY_MS: 10000,
  RETRY_DELAY_MS: [6000, 12000],
  MANUAL_CAPTCHA_TIMEOUT_MS: envInt('CAPTCHA_TIMEOUT_MS', 5 * 60 * 1000),
  MAX_OPEN_INTENTOS: 6,
};

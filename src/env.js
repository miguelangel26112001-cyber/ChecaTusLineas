'use strict';

const fs = require('fs');
const path = require('path');

// Carga .env desde la raíz del proyecto.
// Usa process.loadEnvFile si está disponible (Node >= 20.12) y, si no,
// un parser mínimo para mantener compatibilidad con Node 18.
function loadEnv(file = '.env') {
  const envPath = path.resolve(process.cwd(), file);
  if (!fs.existsSync(envPath)) return;

  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
    return;
  }

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^([\w.-]+)\s*=\s*(.*)$/);
    if (!match) continue;

    let value = (match[2] || '').trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
}

module.exports = { loadEnv };

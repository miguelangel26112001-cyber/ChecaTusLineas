'use strict';

// Punto de entrada: carga .env antes de leer la configuración y arranca el flujo.
const { loadEnv } = require('./env');

loadEnv();

const { main } = require('./main');

main();

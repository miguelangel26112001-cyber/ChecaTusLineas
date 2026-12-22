'use strict';

const readline = require('readline');
const { listExcelFiles } = require('./excel');

function selectFile(preferred = null) {
  const files = listExcelFiles();
  if (!files.length) {
    console.log('No hay .xlsx en la carpeta de entrada.');
    return null;
  }
  if (preferred && files.includes(preferred)) {
    console.log(`📂 Archivo seleccionado por argumento: ${preferred}`);
    return Promise.resolve(preferred);
  }
  console.log('Archivos Excel disponibles:');
  files.forEach((f, i) => console.log(`${i + 1}. ${f}`));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question('Seleccione el número del archivo: ', ans => {
      rl.close();
      const idx = parseInt(ans, 10) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < files.length) return resolve(files[idx]);
      console.log('Selección no válida.\n');
      resolve(selectFile());
    });
  });
}

module.exports = { selectFile };

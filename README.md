# ChecaTusLineas

Automatiza la consulta de líneas móviles por RUC en el portal **ChecaTusLíneas de Osiptel** (`https://checatuslineas.osiptel.gob.pe/Consultas`), resume las líneas por operador y valida los celulares del Excel contra las líneas encontradas.

## Stack

- Node.js (CommonJS)
- [pnpm](https://pnpm.io) como gestor de paquetes
- [Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright) (Playwright stealth) conectado a un navegador Chromium real vía CDP
- ExcelJS (lectura en streaming y escritura de resultados)

## Requisitos

- Node.js 18+
- pnpm
- Un navegador Chromium instalado (Google Chrome o Microsoft Edge)

## Instalación

```bash
pnpm install
copy .env.example .env   # Windows (bash: cp .env.example .env)
```

## Configuración (`.env`)

El proyecto carga `.env` desde la raíz al arrancar (`src/env.js`). Si no existe, usa los valores por defecto de `src/config.js`.

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `CHROME_PATH` | `C:\Program Files\Google\Chrome\Application\chrome.exe` | Ruta al navegador Chromium (Chrome o Edge) |
| `CHROME_USER_DATA_DIR` | `C:\MiPerfilChromeOsiptel` | Perfil del navegador a usar |
| `CDP_PORT` | `9222` | Puerto de depuración remota |
| `CDP_ENDPOINT` | `http://localhost:<CDP_PORT>` | Endpoint CDP completo (opcional) |
| `INPUT_DIR` | `./Excels` | Carpeta de Excel de entrada |
| `OUTPUT_DIR` | `./resultados_Osiptel` | Carpeta de resultados, checkpoints y journal |
| `SAVE_EVERY` | `500` | Filas por parte de Excel |
| `CHECKPOINT_EVERY_RUCS` | `5` | Cada cuántos RUCs se asegura el progreso en el journal |
| `CAPTCHA_TIMEOUT_MS` | `300000` | Espera máxima (ms) a que resuelvas el CAPTCHA manualmente |

## Uso

1. Coloca los Excel de entrada en `Excels/`. Se espera una hoja con columnas **RUC** y **celular** (se detectan por cabecera; si no hay columna de celular, solo se cuentan líneas).
2. Ejecuta:

```bash
pnpm start
# o directamente
node src/index.js RUC_Celular.xlsx
```

3. Elige el archivo (si no lo pasaste) y el **modo de ejecución**:
   - `1` recorrido completo del Excel,
   - `2`, `3`, `4` prueba con 10, 20 o 50 RUCs (de los primeros RUCs únicos).
   También por argumento: `node src/index.js Libro1.xlsx --limit 20`.
4. Los RUCs duplicados se descartan (se conserva el primero) y cada RUC único queda asociado a todos sus celulares.
5. Salidas en `resultados_Osiptel/`:
   - `<archivo>_Parte_N_Resultado_Osiptel_<fecha>.xlsx` cada `SAVE_EVERY` filas,
   - `checkpoint_<archivo>.json` + `journal_<archivo>.jsonl` para reanudar,
   - en modo prueba los nombres llevan sufijo `_Prueba10/20/50`.

Columnas del resultado: `RUC`, `EstadoConsulta`, `CelularesExcel`, `CelularesCoincidentes`, `CelularesNoCoincidentes`, `LineasCoincidentes`, `LineasNoCoincidentes`, `NoCoincidenciasMovistar`, `NoCoincidenciasClaro`, `NoCoincidenciasEntel`, `NoCoincidenciasOtros`, `LineasMovistar`, `LineasEntel`, `LineasClaro`, `LineasOtros`, `LineasCompetencia`, `LineasTotales`.

Cada parte incluye además una hoja **`Resumen`** con líneas, coincidencias, no coincidencias y **% de coincidencia por empresa** (Movistar, Claro, Entel, Otros) y el total.

### Validación de celulares

ChecaTusLíneas muestra el número de servicio enmascarado (unos primeros dígitos y el resto asteriscos), así que la comparación se hace por **prefijo de los dígitos visibles**: un celular del Excel cuenta como coincidente si algún número de la consulta comparte ese prefijo.

### Resumen final

Al terminar (o al cortar con Ctrl+C) se imprime un resumen con:

- Duración total y ritmo aproximado (s/RUC).
- RUCs: consulta OK / sin datos, con / sin líneas, con / sin celulares y con al menos una coincidencia (con porcentaje).
- Líneas por empresa (Movistar, Claro, Entel, Otros) con coincidencias, no coincidencias y **% por empresa**, más el total general.
- Celulares del Excel: total, coincidentes (con porcentaje) y no coincidentes.
- Detalle de los operadores "Otros" con más no coincidencias.

## Comportamiento

- Simula interacción humana (movimiento de ratón, tiempos de escritura y pausas aleatorias).
- Detecta hCaptcha/reCAPTCHA y espera la resolución manual con aviso sonoro (ver `CAPTCHA_TIMEOUT_MS`).
- Reintenta por RUC (hasta 4 intentos), recarga `/Consultas` cada 3 RUCs y reinicia el navegador cada 100.
- Checkpoint cada 5 RUCs (journal) y partes de Excel cada 500 filas.
- Ante Ctrl+C / cierre, guarda el buffer pendiente y muestra el resumen antes de salir.

## Estructura

```
ChecaTusLineas/
├─ Excels/                 # Excel de entrada
├─ resultados_Osiptel/     # Salidas, checkpoints y journal (generado)
├─ src/
│  ├─ index.js             # Punto de entrada (carga .env y arranca)
│  ├─ env.js               # Carga de .env
│  ├─ config.js            # Constantes y configuración
│  ├─ main.js              # Orquestación, modos, buffer, checkpoints, resumen
│  ├─ query.js             # Consulta, tabla y reintentos por RUC
│  ├─ captcha.js           # Detección y espera del CAPTCHA
│  ├─ excel.js             # Lectura/escritura Excel, checkpoints y journal
│  ├─ ui.js                # Selección de archivo por consola
│  ├─ utils.js             # Tiempos, pausas humanas y memoria
│  └─ browser/
│     ├─ session.js        # Chromium CDP: conexión, apertura, recarga, reinicio
│     └─ human.js          # Ratón y tipeo humanizados
├─ .env.example
├─ package.json
└─ README.md
```

## Aviso

El uso es responsabilidad del usuario: respeta los términos del sitio y úsalo solo para consultas legítimas. Los tiempos largos entre consultas son intencionales para no saturar el portal.

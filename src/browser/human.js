'use strict';

const { sleep, randBetween, humanPause } = require('../utils');
const { HUMAN_PRE_QUERY_WAIT_MS } = require('../config');

// Movimiento de ratón aleatorio con curva de Bézier (simula trazo humano).
async function randomMouseMove(page) {
  const viewport = page.viewportSize?.() || { width: 1280, height: 900 };
  const startX = randBetween(100, viewport.width - 100);
  const startY = randBetween(100, viewport.height - 100);
  const endX = randBetween(100, viewport.width - 100);
  const endY = randBetween(100, viewport.height - 100);

  const steps = randBetween(15, 30);
  const controlX = (startX + endX) / 2 + randBetween(-100, 100);
  const controlY = (startY + endY) / 2 + randBetween(-100, 100);

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round((1 - t) * (1 - t) * startX + 2 * (1 - t) * t * controlX + t * t * endX);
    const y = Math.round((1 - t) * (1 - t) * startY + 2 * (1 - t) * t * controlY + t * t * endY);
    await page.mouse.move(x, y);
    await sleep(randBetween(10, 30));
  }
  await humanPause([200, 400]);
}

// Mueve el ratón hasta el centro de un locator.
async function moveMouseToLocator(page, locator) {
  const box = await locator.boundingBox().catch(() => null);
  if (!box) {
    await randomMouseMove(page);
    return;
  }

  if (Math.random() < 0.4) await randomMouseMove(page);

  const viewport = page.viewportSize() || { width: 1280, height: 900 };
  const startX = randBetween(100, viewport.width - 100);
  const startY = randBetween(100, viewport.height - 100);
  const endX = box.x + box.width / 2 + randBetween(-5, 5);
  const endY = box.y + box.height / 2 + randBetween(-5, 5);

  const steps = randBetween(20, 35);
  const controlX = (startX + endX) / 2 + randBetween(-150, 150);
  const controlY = (startY + endY) / 2 + randBetween(-150, 150);

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round((1 - t) * (1 - t) * startX + 2 * (1 - t) * t * controlX + t * t * endX);
    const y = Math.round((1 - t) * (1 - t) * startY + 2 * (1 - t) * t * controlY + t * t * endY);
    await page.mouse.move(x, y);
    await sleep(randBetween(5, 20));
  }
  await humanPause([200, 500]);
}

async function waitBeforeWritingQuery(tag = '') {
  const waitMs = randBetween(HUMAN_PRE_QUERY_WAIT_MS[0], HUMAN_PRE_QUERY_WAIT_MS[1]);
  console.log(`${tag}Esperando ${Math.round(waitMs / 1000)}s antes de escribir la consulta...`);
  await sleep(waitMs);
}

module.exports = { randomMouseMove, moveMouseToLocator, waitBeforeWritingQuery };

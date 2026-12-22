'use strict';

const { HUMAN_ACTION_DELAY_MS } = require('./config');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const randBetween = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

const humanPause = (range = HUMAN_ACTION_DELAY_MS) => sleep(randBetween(range[0], range[1]));

function logMemory(tag = '') {
  const m = process.memoryUsage();
  const mb = (n) => Math.round(n / 1024 / 1024);
  console.log(`${tag}Memoria Node: heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} MB | RSS ${mb(m.rss)} MB`);
}

function tryGarbageCollect(tag = '') {
  if (typeof global.gc === 'function') {
    global.gc();
    console.log(`${tag}GC manual ejecutado.`);
  }
}

module.exports = { sleep, randBetween, humanPause, logMemory, tryGarbageCollect };

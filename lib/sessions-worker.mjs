import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as sessions from './sessions.mjs';

// Las sesiones se leen en un hilo aparte (worker). Recorrerlas por la ruta de red de WSL son
// lecturas sincronas de cientos de ficheros (~1-2 s): en el hilo principal bloqueaban el servidor
// entero, y mientras tanto no salian ni los ficheros de la pagina ni las respuestas de GitHub.
// Aqui el hilo principal solo pide y espera; el trabajo pesado (y la cache de sesiones de
// sessions.mjs) vive en el worker.

// ---- Dentro del worker: atiende cada peticion con sessions.mjs ----
if (!isMainThread && workerData?.klawmoSessions) {
  const { config } = workerData;
  const CALLS = {
    summaries: () => sessions.getSessionSummaries(config),
    detail: (id) => sessions.getSessionDetail(id, config),
    remove: (id) => sessions.deleteSession(id, config),
    // cada review con la ruta de su .jsonl: el chat la necesita y asi no hay que volver a pedirla
    // y, de paso (las sesiones ya estan leidas), los git push en marcha
    reviews: (pinnedIds = []) => ({
      list: sessions.getReviewActivity(config)
        .map((r) => ({ ...r, filePath: sessions.sessionFilePath(r.sessionId, config) })),
      pushes: sessions.getPushActivity(config),
      pinned: sessions.getSessionStates(pinnedIds, config),
    }),
    filePath: (id) => sessions.sessionFilePath(id, config),
    findByTitle: (title, where) => sessions.findSessionByTitle(title, where, config),
  };
  parentPort.on('message', ({ id, call, args }) => {
    try {
      parentPort.postMessage({ id, result: CALLS[call](...args) });
    } catch (err) {
      parentPort.postMessage({ id, error: err.message });
    }
  });
}

// ---- Desde el hilo principal: las mismas funciones, pero devuelven una promesa ----
export function createSessionsWorker(config) {
  let worker = null;
  let nextId = 0;
  const pending = new Map(); // id -> { resolve, reject }
  const knownFiles = new Map(); // sessionId -> ruta del .jsonl (de las reviews en curso)
  let lastPushes = []; // git push en marcha, del ultimo calculo de reviews
  let lastPinned = []; // estado de las sesiones fijadas, del mismo calculo

  function start() {
    worker = new Worker(new URL(import.meta.url), { workerData: { klawmoSessions: true, config } });
    worker.on('message', ({ id, result, error }) => {
      const p = pending.get(id);
      pending.delete(id);
      if (error) p?.reject(new Error(error));
      else p?.resolve(result);
    });
    // si el worker se cae, lo pendiente falla y la siguiente peticion arranca otro
    const fail = (err) => {
      worker = null;
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    };
    worker.on('error', (err) => { console.warn(`[klawMo] lector de sesiones: ${err.message}`); fail(err); });
    worker.on('exit', (code) => fail(new Error(`el lector de sesiones se ha cerrado (${code})`)));
    worker.unref(); // no impide que el proceso termine (Ctrl+C)
  }

  function call(name, ...args) {
    if (!worker) start();
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, call: name, args });
    });
  }

  return {
    getSessionSummaries: () => call('summaries'),
    // los del ultimo /api/reviews (que la pagina pide cada 5 s): sin recalcular
    getPushActivity: () => lastPushes,
    getPinnedStates: () => lastPinned,
    getSessionDetail: (id) => call('detail', id),
    findSessionByTitle: (title, where) => call('findByTitle', title, where),
    deleteSession: (id) => call('remove', id),
    // la ruta de cada .jsonl se queda aqui y no viaja a la pagina
    async getReviewActivity(pinnedIds = []) {
      const { list, pushes, pinned } = await call('reviews', pinnedIds);
      lastPushes = pushes;
      lastPinned = pinned.map(({ filePath, ...state }) => {
        if (filePath) knownFiles.set(state.sessionId, filePath);
        return state;
      });
      return list.map(({ filePath, ...review }) => {
        if (filePath) knownFiles.set(review.sessionId, filePath);
        return review;
      });
    },
    async sessionFilePath(sessionId) {
      if (knownFiles.has(sessionId)) return knownFiles.get(sessionId);
      const file = await call('filePath', sessionId);
      if (file) knownFiles.set(sessionId, file);
      return file;
    },
  };
}

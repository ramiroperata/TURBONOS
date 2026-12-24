#!/usr/bin/env node
/**
 * perf-audit.mjs — Benchmark de fluidez de TURBONOS (script temporal de auditoría).
 *
 * Uso:
 *   1) npm run build && npm run start          (build de producción, puerto 3000)
 *   2) node scripts/perf-audit.mjs --label baseline [--url http://localhost:3000]
 *        [--runs 3] [--cpu 1,4] [--headed]
 *
 * Mide (PerformanceObserver + Chrome DevTools Protocol):
 *   - Long Tasks (>50 ms): cantidad, total y máxima, por fase.
 *   - FPS promedio / mínimo (buckets de 1 s) y peor frame durante 10 s de datos
 *     en vivo, con la ventana alineada para incluir un tick del polling (15 s).
 *   - Latencia de interacción: Event Timing (duración INP-like por interactionId)
 *     y "clic → siguiente paint" medido a mano (rAF + MessageChannel).
 *   - JS Heap usado (tras GC forzado) y cantidad de nodos DOM (CDP).
 *
 * Resultado: perf-results/<label>.json + tabla en consola.
 * Requiere el paquete `playwright` resoluble (npm i --no-save playwright).
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- args
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
};
const BASE_URL = String(arg("url", "http://localhost:3000"));
const LABEL = String(arg("label", "baseline"));
const RUNS = Number(arg("runs", 3));
const CPU_RATES = String(arg("cpu", "1,4"))
  .split(",")
  .map(Number)
  .filter((n) => n >= 1);
const HEADED = Boolean(arg("headed", false));
const POLL_MS = 15_000;
const LIVE_WINDOW_MS = 10_000;

// Busca un chromium instalado por Playwright si el que espera la versión del
// paquete no está (evita descargar navegadores).
function findChromium() {
  const base =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "win32"
      ? join(homedir(), "AppData", "Local", "ms-playwright")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Caches", "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright"));
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const d of dirs) {
    const candidates = [
      join(base, d, "chrome-win64", "chrome.exe"),
      join(base, d, "chrome-win", "chrome.exe"),
      join(base, d, "chrome-linux", "chrome"),
      join(base, d, "chrome-linux64", "chrome"),
      join(base, d, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
    ];
    const hit = candidates.find((c) => existsSync(c));
    if (hit) return hit;
  }
  return undefined;
}

// ------------------------------------------------- instrumentación en página
const INIT_SCRIPT = `
(() => {
  const P = (window.__perf = {
    longTasks: [],
    events: [],
    frames: [],
    fpsOn: false,
    marks: {},
  });
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries())
        P.longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (!e.interactionId) continue;
        P.events.push({
          id: e.interactionId,
          name: e.name,
          start: e.startTime,
          duration: e.duration,
          inputDelay: e.processingStart - e.startTime,
          processing: e.processingEnd - e.processingStart,
          presentation: e.startTime + e.duration - e.processingEnd,
        });
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  } catch {}
  const loop = (t) => {
    if (P.fpsOn) P.frames.push(t);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
})();
`;

// ------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

async function cdpMetrics(cdp, gc = false) {
  if (gc) {
    await cdp.send("HeapProfiler.collectGarbage");
    await sleep(200);
  }
  const { metrics } = await cdp.send("Performance.getMetrics");
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  const dom = await cdp.send("Runtime.evaluate", {
    expression: "document.getElementsByTagName('*').length",
    returnByValue: true,
  });
  return {
    jsHeapUsedMB: r1(m.JSHeapUsedSize / 1048576),
    jsHeapTotalMB: r1(m.JSHeapTotalSize / 1048576),
    domNodesCDP: m.Nodes, // incluye nodos de texto y desconectados aún no recolectados
    domElements: dom.result.value,
    scriptDurationS: m.ScriptDuration,
    taskDurationS: m.TaskDuration,
    layoutCount: m.LayoutCount,
    recalcStyleCount: m.RecalcStyleCount,
  };
}

const longTasksSince = (page, t0) =>
  page.evaluate((t0) => {
    const lt = window.__perf.longTasks.filter((x) => x.start >= t0);
    return {
      count: lt.length,
      totalMs: lt.reduce((a, x) => a + x.duration, 0),
      maxMs: lt.reduce((a, x) => Math.max(a, x.duration), 0),
      // tiempo de bloqueo total (TBT): exceso sobre 50 ms
      tbtMs: lt.reduce((a, x) => a + Math.max(0, x.duration - 50), 0),
    };
  }, t0);

const now = (page) => page.evaluate(() => performance.now());

/**
 * Ejecuta una interacción y mide:
 *  - clickToPaintMs: desde justo antes del evento hasta el primer frame
 *    pintado después de que el main thread procesó el handler.
 *  - inpMs: duración Event Timing máxima de los interactionId generados.
 *  - longTasks durante la interacción (incluye 1.5 s de "cola").
 */
async function measureInteraction(page, name, action) {
  const t0 = await now(page);
  // Arma un medidor "siguiente paint" que se dispara en la fase de captura del
  // primer pointerdown/keydown posterior.
  await page.evaluate(() => {
    window.__perf.marks.c2p = null;
    const once = (ev) => {
      const tIn = ev.timeStamp;
      window.removeEventListener("pointerdown", once, true);
      window.removeEventListener("keydown", once, true);
      // tras el handler de click/keyup: rAF → siguiente task = frame presentado
      const done = () =>
        requestAnimationFrame(() => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            window.__perf.marks.c2p = performance.now() - tIn;
          };
          ch.port2.postMessage(0);
        });
      const evName = ev.type === "keydown" ? "input" : "click";
      window.addEventListener(evName, () => setTimeout(done, 0), {
        once: true,
        capture: false,
      });
    };
    window.addEventListener("pointerdown", once, true);
    window.addEventListener("keydown", once, true);
  });

  await action();
  // espera a que se asiente el trabajo
  await page.waitForFunction(() => window.__perf.marks.c2p !== null, null, {
    timeout: 30_000,
  });
  await sleep(1500);

  const res = await page.evaluate((t0) => {
    const ev = window.__perf.events.filter((e) => e.start >= t0);
    const byId = new Map();
    for (const e of ev) {
      const prev = byId.get(e.id);
      if (!prev || e.duration > prev.duration) byId.set(e.id, e);
    }
    const worst = [...byId.values()].sort((a, b) => b.duration - a.duration)[0];
    return {
      clickToPaintMs: window.__perf.marks.c2p,
      inpMs: worst ? worst.duration : null,
      inputDelayMs: worst ? worst.inputDelay : null,
      processingMs: worst ? worst.processing : null,
      presentationMs: worst ? worst.presentation : null,
      interactions: byId.size,
    };
  }, t0);
  const lt = await longTasksSince(page, t0);
  return { name, ...res, longTasks: lt };
}

/** Teclea un valor en un input y mide la peor latencia por tecla. */
async function measureTyping(page, selectors, text) {
  // El input visible depende del modo de curva (flat muestra la TNA ARS).
  let selector = selectors[0];
  for (const sel of selectors) {
    if (await page.locator(sel).isVisible().catch(() => false)) {
      selector = sel;
      break;
    }
  }
  const t0 = await now(page);
  await page.click(selector);
  await page.keyboard.press("Control+A");
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(120); // ritmo humano rápido
  }
  await sleep(1500);
  const res = await page.evaluate((t0) => {
    const ev = window.__perf.events.filter(
      (e) => e.start >= t0 && (e.name === "keydown" || e.name === "keypress" || e.name === "keyup" || e.name === "input" || e.name === "beforeinput")
    );
    const byId = new Map();
    for (const e of ev) {
      const prev = byId.get(e.id);
      if (!prev || e.duration > prev.duration) byId.set(e.id, e);
    }
    const ds = [...byId.values()].map((e) => e.duration).sort((a, b) => b - a);
    const worst = [...byId.values()].sort((a, b) => b.duration - a.duration)[0];
    return {
      inpMs: ds[0] ?? null,
      avgKeyMs: ds.length ? ds.reduce((a, x) => a + x, 0) / ds.length : null,
      processingMs: worst ? worst.processing : null,
      interactions: ds.length,
    };
  }, t0);
  const lt = await longTasksSince(page, t0);
  return { name: "Recálculo: tipear tasa de descuento", clickToPaintMs: null, ...res, longTasks: lt };
}

// ---------------------------------------------------------- una corrida
async function runOnce(browser, cpuRate, runIdx) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.addInitScript(INIT_SCRIPT);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain: "timeTicks" });
  if (cpuRate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });

  // registra cada respuesta de /api/prices (ticks del polling)
  const priceTicks = [];
  let pricesBytes = 0;
  page.on("response", async (res) => {
    if (res.url().includes("/api/prices")) {
      priceTicks.push(Date.now());
      try {
        const b = await res.body();
        pricesBytes = b.length;
      } catch {}
    }
  });

  const tNav = Date.now();
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  // datos en vivo cargados: llegó /api/prices y la tabla muestra filas con precio
  await page.waitForResponse((r) => r.url().includes("/api/prices") && r.ok(), {
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => document.querySelectorAll("table tbody tr").length >= 10,
    null,
    { timeout: 60_000 }
  );
  const firstTickAt = priceTicks[priceTicks.length - 1] ?? Date.now();
  const dataReadyMs = Date.now() - tNav;
  await sleep(1500);
  const loadLT = await longTasksSince(page, 0);
  const afterLoad = await cdpMetrics(cdp, true);

  // ----------- ventana en vivo de 10 s que contiene el próximo tick (t+15 s)
  const startAt = firstTickAt + POLL_MS - 4_000;
  const wait = startAt - Date.now();
  if (wait > 0) await sleep(wait);
  const ticksBefore = priceTicks.length;
  const tLive0 = await now(page);
  await page.evaluate(() => {
    window.__perf.frames = [];
    window.__perf.fpsOn = true;
  });
  await sleep(LIVE_WINDOW_MS);
  const fps = await page.evaluate(() => {
    const P = window.__perf;
    P.fpsOn = false;
    const f = P.frames;
    if (f.length < 2) return { avg: 0, min: 0, worstFrameMs: null, dropped: null };
    const span = f[f.length - 1] - f[0];
    const avg = ((f.length - 1) / span) * 1000;
    const buckets = new Map();
    for (const t of f) {
      const k = Math.floor((t - f[0]) / 1000);
      buckets.set(k, (buckets.get(k) || 0) + 1);
    }
    const full = [...buckets.entries()].filter(([k]) => (k + 1) * 1000 <= span);
    const min = full.length ? Math.min(...full.map(([, v]) => v)) : avg;
    let worst = 0;
    let dropped = 0;
    for (let i = 1; i < f.length; i++) {
      const d = f[i] - f[i - 1];
      worst = Math.max(worst, d);
      if (d > 34) dropped += Math.round(d / 16.67) - 1;
    }
    return { avg, min, worstFrameMs: worst, dropped };
  });
  const liveLT = await longTasksSince(page, tLive0);
  const liveTicks = priceTicks.length - ticksBefore;
  const afterLive = await cdpMetrics(cdp, false);

  // ----------------------------------------------------------- interacciones
  const interactions = [];
  // 1) Cambiar filtro de familia (pestaña Soberanos) y volver a Todos
  interactions.push(
    await measureInteraction(page, "Filtro: pestaña Soberanos", () =>
      page.click("#nav-tab-soberanos")
    )
  );
  interactions.push(
    await measureInteraction(page, "Filtro: volver a Todos (DCF)", () =>
      page.click("#nav-tab-all")
    )
  );
  // 2) Ordenar la tabla (TIR nativa, luego MD)
  interactions.push(
    await measureInteraction(page, "Ordenar tabla: TIR Nativa", () =>
      page.locator("thead button", { hasText: "TIR Nativa" }).first().click()
    )
  );
  interactions.push(
    await measureInteraction(page, "Ordenar tabla: MD", () =>
      page.locator("thead button", { hasText: /^MD/ }).first().click()
    )
  );
  // 3) Recálculo de estrategia/valuación: modo de precio ASK→MID y tasa de descuento
  interactions.push(
    await measureInteraction(page, "Recálculo: precio ASK→MID", () =>
      page.click("#btn-price-mid")
    )
  );
  await page.click("#toggle-global-scenario");
  await sleep(800);
  interactions.push(await measureTyping(
      page,
      ["#global-discount-tna", "#global-discount-usd", "#global-cer-current"],
      "35.5"
    ));
  // 4) Abrir vista Estrategias (cálculo de carry / estrategias)
  interactions.push(
    await measureInteraction(page, "Vista Estrategias", () =>
      page.click("#workspace-tab-strategies")
    )
  );
  const afterInteract = await cdpMetrics(cdp, true);

  // restaurar estado persistido para la próxima corrida
  await page.evaluate(() => localStorage.clear());
  await context.close();

  return {
    cpuRate,
    run: runIdx,
    dataReadyMs,
    pricesPayloadKB: r1(pricesBytes / 1024),
    load: { longTasks: loadLT, metrics: afterLoad },
    live: {
      windowMs: LIVE_WINDOW_MS,
      ticksInWindow: liveTicks,
      fpsAvg: r1(fps.avg),
      fpsMin: fps.min,
      worstFrameMs: r1(fps.worstFrameMs),
      droppedFrames: fps.dropped,
      longTasks: liveLT,
      metrics: afterLive,
    },
    interactions,
    afterInteractions: afterInteract,
  };
}

// --------------------------------------------------------------- resumen
function summarize(runs) {
  const pick = (f) => r1(median(runs.map(f)));
  const names = runs[0].interactions.map((i) => i.name);
  return {
    dataReadyMs: pick((r) => r.dataReadyMs),
    pricesPayloadKB: pick((r) => r.pricesPayloadKB),
    loadLongTasks: pick((r) => r.load.longTasks.count),
    loadLongTaskTotalMs: pick((r) => r.load.longTasks.totalMs),
    loadTbtMs: pick((r) => r.load.longTasks.tbtMs),
    liveTicks: pick((r) => r.live.ticksInWindow),
    liveFpsAvg: pick((r) => r.live.fpsAvg),
    liveFpsMin: pick((r) => r.live.fpsMin),
    liveWorstFrameMs: pick((r) => r.live.worstFrameMs),
    liveLongTasks: pick((r) => r.live.longTasks.count),
    liveLongTaskMaxMs: pick((r) => r.live.longTasks.maxMs),
    liveLongTaskTotalMs: pick((r) => r.live.longTasks.totalMs),
    heapAfterLoadMB: pick((r) => r.load.metrics.jsHeapUsedMB),
    heapAfterInteractionsMB: pick((r) => r.afterInteractions.jsHeapUsedMB),
    domElementsMonitor: pick((r) => r.load.metrics.domElements),
    domNodesCDPMonitor: pick((r) => r.load.metrics.domNodesCDP),
    domElementsStrategies: pick((r) => r.afterInteractions.domElements),
    interactions: names.map((n, idx) => ({
      name: n,
      inpMs: pick((r) => r.interactions[idx].inpMs),
      clickToPaintMs: pick((r) => r.interactions[idx].clickToPaintMs),
      processingMs: pick((r) => r.interactions[idx].processingMs),
      longTasks: pick((r) => r.interactions[idx].longTasks.count),
      longTaskMaxMs: pick((r) => r.interactions[idx].longTasks.maxMs),
    })),
    inpOverallMs: r1(
      median(runs.map((r) => Math.max(...r.interactions.map((i) => i.inpMs ?? 0))))
    ),
  };
}

function printSummary(cpu, s) {
  console.log(`\n=== ${LABEL} · CPU x${cpu} · mediana de ${RUNS} corridas ===`);
  console.table({
    "Datos listos (ms)": s.dataReadyMs,
    "Payload /api/prices (KB)": s.pricesPayloadKB,
    "Carga: long tasks": s.loadLongTasks,
    "Carga: TBT (ms)": s.loadTbtMs,
    "Vivo: ticks en ventana": s.liveTicks,
    "Vivo: FPS promedio": s.liveFpsAvg,
    "Vivo: FPS mínimo (1 s)": s.liveFpsMin,
    "Vivo: peor frame (ms)": s.liveWorstFrameMs,
    "Vivo: long tasks": s.liveLongTasks,
    "Vivo: long task máx (ms)": s.liveLongTaskMaxMs,
    "Heap tras carga (MB)": s.heapAfterLoadMB,
    "Heap tras interacciones (MB)": s.heapAfterInteractionsMB,
    "DOM elementos (Renta fija)": s.domElementsMonitor,
    "DOM elementos (Estrategias)": s.domElementsStrategies,
    "INP global (ms)": s.inpOverallMs,
  });
  console.table(
    Object.fromEntries(
      s.interactions.map((i) => [
        i.name,
        {
          "INP (ms)": i.inpMs,
          "clic→paint (ms)": i.clickToPaintMs,
          "proceso (ms)": i.processingMs,
          "long tasks": i.longTasks,
          "LT máx (ms)": i.longTaskMaxMs,
        },
      ])
    )
  );
}

// ------------------------------------------------------------------ main
const executablePath = process.env.PW_CHROMIUM || undefined;
let browser;
try {
  browser = await chromium.launch({ headless: !HEADED, executablePath });
} catch {
  const fallback = findChromium();
  if (!fallback) throw new Error("No encontré Chromium de Playwright instalado");
  browser = await chromium.launch({ headless: !HEADED, executablePath: fallback });
}

const out = {
  label: LABEL,
  url: BASE_URL,
  date: new Date().toISOString(),
  browser: browser.version(),
  runs: RUNS,
  byCpu: {},
};
for (const cpu of CPU_RATES) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    process.stdout.write(`CPU x${cpu} corrida ${i + 1}/${RUNS}… `);
    const r = await runOnce(browser, cpu, i + 1);
    runs.push(r);
    console.log(`ok (FPS ${r.live.fpsAvg}, LT vivo ${r.live.longTasks.count})`);
  }
  const summary = summarize(runs);
  out.byCpu[`x${cpu}`] = { summary, runs };
  printSummary(cpu, summary);
}
await browser.close();

const dir = join(__dirname, "..", "perf-results");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${LABEL}.json`);
writeFileSync(file, JSON.stringify(out, null, 2));
console.log(`\nResultados guardados en ${file}`);

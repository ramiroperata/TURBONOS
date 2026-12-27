import { describe, expect, it } from "vitest";
import {
  BACKUP_MAX_BYTES,
  createBackupPayload,
  mergeBenchmarks,
  mergeInstrumentAliases,
  mergeKnownSplits,
  mergePortfolioAssets,
  mergePortfolioPositions,
  mergePortfolioTrades,
  mergeScenarios,
  parseAndValidateBackup,
  selectSettingsToRestore,
  serializeBackup,
} from "@/lib/portfolioBackup";
import remJson from "@/data/rem_defaults.json";
import { parseCaucionTakerMargin, parseGlobalScenario } from "@/lib/storage";
import type { PortfolioAssets } from "@/types/portfolio";
import type { AlertRule, PortfolioPosition, PortfolioTrade, RemDefaults } from "@/types/turbonos";

const rem = remJson as RemDefaults;

const trades: PortfolioTrade[] = [
  {
    id: "AL30-BUY-1",
    date: "2026-11-03",
    side: "BUY",
    ticker: "AL30",
    species: "mep",
    nominalVN: 10_000,
    pricePer100: 62.5,
    feePct: 0.25,
    fxMepAtTrade: 1450,
    notes: "base",
  },
  {
    id: "S16A7-BUY-1",
    date: "2026-12-01",
    side: "BUY",
    ticker: "S16A7",
    species: "ars",
    nominalVN: 1_000_000,
    pricePer100: 112.3,
    feePct: 0.1,
    fxMepAtTrade: 1480,
  },
];

function payloadText(overrides: Record<string, unknown> = {}): string {
  const base = createBackupPayload({
    portfolioTrades: trades,
    now: new Date("2026-12-20T22:00:00Z"),
  });
  return JSON.stringify({ ...base, ...overrides });
}

function withTrade(patch: Partial<Record<keyof PortfolioTrade, unknown>>): string {
  return payloadText({ portfolioTrades: [{ ...trades[0], ...patch }] });
}

describe("serializeBackup / parseAndValidateBackup", () => {
  it("round-trip exacto con escenario, overrides y costos", () => {
    const payload = createBackupPayload({
      portfolioTrades: trades,
      globalScenario: {
        discountRateTNA: 32,
        discountCurveMode: "market_curve",
        longTerm: { inflationMonthlyPct: 1.8 },
        monthly: { "2027-01": { inflationMonthlyPct: 2.1, devalMonthlyPct: 1.5 } },
      },
      tickerOverrides: { TX26: { spreadTNA: 2, cerCurrent: 600 } },
      costProfile: {
        brokerFeeBps: 25,
        bymaFeeBps: 1,
        shortBorrowTnaPct: 30,
        shortHorizonDays: 30,
        ivaOnBroker: true,
      },
      now: new Date("2026-12-20T22:00:00Z"),
    });
    const text = serializeBackup(payload);
    expect(text).toContain('\n  "schemaVersion": 3');
    const res = parseAndValidateBackup(text);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toEqual(payload);
    expect(res.warnings).toEqual([]);
  });

  it("JSON malformado se rechaza limpio", () => {
    const res = parseAndValidateBackup("{ schemaVersion: 3,");
    expect(res).toEqual({ ok: false, errors: ["El archivo no es un JSON válido."] });
  });

  it("acepta respaldo v2 y rechaza versiones 1 o 4", () => {
    const v2 = parseAndValidateBackup(payloadText({ schemaVersion: 2 }));
    expect(v2.ok).toBe(true);
    if (v2.ok) expect(v2.data.schemaVersion).toBe(3);

    for (const v of [1, 4]) {
      const res = parseAndValidateBackup(payloadText({ schemaVersion: v }));
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors[0]).toContain(`Versión de respaldo no soportada (${v})`);
    }
  });

  it("nominales cero o negativos se rechazan con el número de operación", () => {
    for (const nominalVN of [0, -100]) {
      const res = parseAndValidateBackup(withTrade({ nominalVN }));
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors).toContain("Operación #1 (AL30): los nominales tienen que ser mayores a 0.");
    }
  });

  it("fechas inválidas se rechazan (formato y calendario)", () => {
    for (const date of ["03/11/2026", "2026-02-30", "2026-13-01", 20261103]) {
      const res = parseAndValidateBackup(withTrade({ date }));
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.errors[0]).toContain("fecha inválida");
    }
  });

  it("lado, especie, precio y ticker inválidos se reportan juntos", () => {
    const res = parseAndValidateBackup(
      withTrade({ side: "HOLD", species: "usd", pricePer100: 0, ticker: "" })
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors).toEqual([
      "Operación #1: falta el ticker.",
      "Operación #1: tipo de operación inválido (BUY o SELL).",
      "Operación #1: especie/moneda inválida (ars, mep o ccl).",
      "Operación #1: el precio tiene que ser mayor a 0.",
    ]);
  });

  it("payload mayor a 10 MB se rechaza antes de parsear", () => {
    const big = payloadText({ padding: "x".repeat(BACKUP_MAX_BYTES) });
    const res = parseAndValidateBackup(big);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors[0]).toContain("10 MB");
  });

  it("archivo de otra app o sin operaciones se rechaza", () => {
    const res = parseAndValidateBackup(payloadText({ app: "OTRA", portfolioTrades: null }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors).toContain("El archivo no fue generado por TURBONOS.");
    expect(res.errors).toContain("Falta la lista de operaciones (portfolioTrades).");
  });

  it("escenario fuera de rango se acota con scenarioLimits y avisa", () => {
    const res = parseAndValidateBackup(
      payloadText({
        globalScenario: {
          discountRateTNA: 1e9,
          cerCurrent: -5,
          discountRateUSD: 12,
          longTerm: { inflationMonthlyPct: 500, tamarTNA: 30 },
          monthly: { "2027-01": { devalMonthlyPct: 999 }, "__proto__": { tamarTNA: 10 } },
        },
        tickerOverrides: { TX26: { spreadTNA: 900, cerCurrent: 600 }, "bad key": { spreadTNA: 1 } },
        costProfile: { brokerFeeBps: 5000, bymaFeeBps: 1, shortBorrowTnaPct: 30, shortHorizonDays: 30 },
      })
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.globalScenario).toEqual({
      discountRateUSD: 12,
      longTerm: { tamarTNA: 30 },
    });
    expect(res.data.tickerOverrides).toEqual({ TX26: { cerCurrent: 600 } });
    expect(res.data.costProfile?.brokerFeeBps).toBe(200);
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        "Escenario: discountRateTNA fuera de rango, se descarta.",
        "Escenario: cerCurrent fuera de rango, se descarta.",
        "Escenario: largo plazo.inflationMonthlyPct fuera de rango, se descarta.",
        "Escenario: 2027-01.devalMonthlyPct fuera de rango, se descarta.",
        "Override de TX26: 1 valor(es) fuera de rango descartado(s).",
        'Override con ticker inválido "bad key": se descarta.',
        "Perfil de costos: brokerFeeBps fuera de rango, se ajusta.",
      ])
    );
  });

  it("operación sin id ni MEP se acepta con id determinístico, fxMepAtTrade null y advertencia", () => {
    const { id: _id, fxMepAtTrade: _fx, ...rest } = trades[0];
    void _id;
    void _fx;
    const res = parseAndValidateBackup(payloadText({ portfolioTrades: [rest] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.portfolioTrades[0].id).toBe("imp-AL30|2026-11-03|BUY|10000|62.5");
    expect(res.data.portfolioTrades[0].fxMepAtTrade).toBeNull();
    expect(res.warnings[0]).toContain("sin MEP histórico");
  });

  it("valida fxCclAtTrade en operaciones en especie cable", () => {
    const ok = parseAndValidateBackup(
      payloadText({ portfolioTrades: [{ ...trades[0], species: "ccl", fxCclAtTrade: 1510 }] })
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.portfolioTrades[0].fxCclAtTrade).toBe(1510);
      expect(ok.warnings).toEqual([]);
    }

    const sinCcl = parseAndValidateBackup(
      payloadText({ portfolioTrades: [{ ...trades[0], species: "ccl" }] })
    );
    expect(sinCcl.ok).toBe(true);
    if (sinCcl.ok) {
      expect(sinCcl.data.portfolioTrades[0].fxCclAtTrade).toBeUndefined();
      expect(sinCcl.warnings.some((w) => w.includes("sin CCL histórico"))).toBe(true);
    }

    const malo = parseAndValidateBackup(
      payloadText({ portfolioTrades: [{ ...trades[0], species: "ccl", fxCclAtTrade: -5 }] })
    );
    expect(malo.ok).toBe(false);
  });
});

describe("longEndSpreadBps en el respaldo", () => {
  it("un respaldo viejo sin la prima importa sin error y rige el default de 200 pb", () => {
    const res = parseAndValidateBackup(payloadText({ globalScenario: { discountRateTNA: 30 } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.globalScenario).toEqual({ discountRateTNA: 30 });
    expect(res.warnings).toEqual([]);
    const restored = parseGlobalScenario(JSON.stringify(res.data.globalScenario), rem);
    expect(restored.longEndSpreadBps).toBe(200);
  });

  it("acepta el nombre anterior y acota fuera de rango con advertencia", () => {
    const legacy = parseAndValidateBackup(payloadText({ globalScenario: { longTermTamarSpreadBps: 325 } }));
    expect(legacy.ok && legacy.data.globalScenario).toEqual({ longEndSpreadBps: 325 });
    const wild = parseAndValidateBackup(payloadText({ globalScenario: { longEndSpreadBps: 4000 } }));
    expect(wild.ok).toBe(true);
    if (!wild.ok) return;
    expect(wild.data.globalScenario).toEqual({ longEndSpreadBps: 1500 });
    expect(wild.warnings).toContain("Escenario: longEndSpreadBps acotado a 1500 pb.");
  });
});

describe("mergePortfolioTrades", () => {
  it("deduplica por id y por clave natural, contando agregadas y salteadas", () => {
    const incoming: PortfolioTrade[] = [
      { ...trades[0] },
      { ...trades[1], id: "otro-id" },
      {
        id: "GD30-SELL-9",
        date: "2026-12-10",
        side: "SELL",
        ticker: "GD30",
        species: "mep",
        nominalVN: 2_000,
        pricePer100: 65,
        feePct: 0.25,
        fxMepAtTrade: 1470,
      },
      {
        id: "GD30-SELL-9-bis",
        date: "2026-12-10",
        side: "SELL",
        ticker: "GD30",
        species: "mep",
        nominalVN: 2_000,
        pricePer100: 65,
        feePct: 0.25,
        fxMepAtTrade: 1470,
      },
    ];
    const res = mergePortfolioTrades(trades, incoming);
    expect(res.addedCount).toBe(1);
    expect(res.skippedDuplicates).toBe(3);
    expect(res.merged.map((t) => t.id)).toEqual(["AL30-BUY-1", "S16A7-BUY-1", "GD30-SELL-9"]);
  });

  it("con cartera vacía agrega todo", () => {
    const res = mergePortfolioTrades([], trades);
    expect(res).toMatchObject({ addedCount: 2, skippedDuplicates: 0 });
    expect(res.merged).toHaveLength(2);
  });
});

describe("alertas y plazo de liquidación en el respaldo", () => {
  const alerts: AlertRule[] = [
    {
      id: "a1",
      type: "PAIR_SPREAD_BPS",
      enabled: true,
      tickerA: "AL30",
      tickerB: "GD30",
      operator: "ABOVE",
      threshold: 150,
      cooldownMinutes: 30,
      onlyFreshQuotes: true,
      createdAt: "2026-12-20T10:00:00.000Z",
    },
    {
      id: "a2",
      type: "MARKET_METRIC",
      enabled: false,
      marketMetric: "EMBI_BPS",
      operator: "BELOW",
      threshold: 600,
      cooldownMinutes: 60,
      onlyFreshQuotes: false,
      createdAt: "2026-12-20T10:05:00.000Z",
      lastTriggeredAt: "2026-12-20T12:00:00.000Z",
    },
  ];

  it("round-trip exacto con alertas y operaciones con plazo", () => {
    const payload = createBackupPayload({
      portfolioTrades: [{ ...trades[0], settlementTerm: "24H" }, { ...trades[1], settlementDate: "2026-12-02" }],
      alerts,
      now: new Date("2026-12-20T22:00:00Z"),
    });
    const res = parseAndValidateBackup(serializeBackup(payload));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toEqual(payload);
    expect(res.data.alerts).toEqual(alerts);
    expect(res.warnings).toEqual([]);
  });

  it("un backup viejo sin alertas sigue siendo válido y no trae alertas", () => {
    const res = parseAndValidateBackup(payloadText());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.alerts).toBeUndefined();
    expect(selectSettingsToRestore(res.data, true).alerts).toBeUndefined();
  });

  it("descarta alertas inválidas con advertencia sin rechazar el respaldo", () => {
    const res = parseAndValidateBackup(
      payloadText({ alerts: [...alerts, { ...alerts[0], id: "mala", threshold: "x" }] })
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.alerts?.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(res.warnings.some((w) => w.startsWith("Alertas:"))).toBe(true);
  });

  it("las alertas solo se restauran con la casilla de ajustes tildada", () => {
    const res = parseAndValidateBackup(payloadText({ alerts }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(selectSettingsToRestore(res.data, false)).toEqual({});
    expect(selectSettingsToRestore(res.data, true).alerts).toEqual(alerts);
  });

  it("plazo de liquidación inválido se ignora con advertencia", () => {
    const res = parseAndValidateBackup(withTrade({ settlementTerm: "48H", settlementDate: "2026-11-01" }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.portfolioTrades[0].settlementTerm).toBeUndefined();
    expect(res.data.portfolioTrades[0].settlementDate).toBeUndefined();
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe("margen tomador de la caución", () => {
  it("round-trip y restauración solo con la casilla de ajustes tildada", () => {
    const payload = createBackupPayload({ portfolioTrades: trades, caucionTakerMarginPct: 2.25 });
    const res = parseAndValidateBackup(serializeBackup(payload));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.caucionTakerMarginPct).toBe(2.25);
    expect(selectSettingsToRestore(res.data, true).caucionTakerMarginPct).toBe(2.25);
    expect(selectSettingsToRestore(res.data, false)).toEqual({});
  });

  it("un backup viejo sin margen sigue siendo válido", () => {
    const res = parseAndValidateBackup(payloadText());
    expect(res.ok && res.warnings).toEqual([]);
    expect(res.ok && "caucionTakerMarginPct" in res.data).toBe(false);
  });

  it("acota fuera de [0, 15] y descarta lo que no es número, con advertencia", () => {
    for (const [raw, expected] of [[40, 15], [-1, 0], ["2", undefined]] as const) {
      const res = parseAndValidateBackup(payloadText({ caucionTakerMarginPct: raw }));
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.data.caucionTakerMarginPct).toBe(expected);
      expect(res.warnings).toHaveLength(1);
    }
  });

  it("lectura guardada: default 1,5 sin dato o con dato roto, 0 es válido", () => {
    expect(parseCaucionTakerMargin(null)).toBe(1.5);
    expect(parseCaucionTakerMargin("{roto")).toBe(1.5);
    expect(parseCaucionTakerMargin("0")).toBe(0);
    expect(parseCaucionTakerMargin("99")).toBe(15);
  });
});

describe("tenencias sin fecha y activos que no son bonos", () => {
  const positions: PortfolioPosition[] = [
    { id: "p1", ticker: "GD35", species: "mep", nominalVN: 5_000, avgCostPrice: 70, notes: "vieja" },
    { id: "p2", ticker: "TX28", species: "ars", nominalVN: 100_000 },
  ];
  const assets: PortfolioAssets = {
    positions: [{ id: "c1", assetClass: "cash", symbol: "USD", currency: "USD", quantity: 300, source: "manual" }],
    trades: [
      {
        id: "t1",
        date: "2026-10-01",
        side: "BUY",
        assetClass: "cedear",
        symbol: "AAPL",
        currency: "ARS",
        quantity: 10,
        price: 12_000,
        feeAmount: 100,
        fxMepAtTrade: 1450,
        source: "cocos",
      },
    ],
    incomes: [],
  };
  const parsed = (text: string) => {
    const res = parseAndValidateBackup(text);
    if (!res.ok) throw new Error(res.errors.join(" "));
    return res;
  };

  it("van y vuelven enteras en el respaldo", () => {
    const text = serializeBackup(createBackupPayload({ portfolioTrades: [], portfolioPositions: positions, portfolioAssets: assets }));
    const res = parsed(text);
    expect(res.data.portfolioPositions).toEqual(positions);
    expect(res.data.portfolioAssets).toEqual(assets);
    expect(res.warnings).toEqual([]);
  });

  it("un respaldo viejo, que no las guardaba, se distingue de uno con la lista vacía", () => {
    expect(parsed(payloadText()).data.portfolioPositions).toBeUndefined();
    expect(parsed(payloadText()).data.portfolioAssets).toBeUndefined();
    const empty = serializeBackup(
      createBackupPayload({ portfolioTrades: [], portfolioPositions: [], portfolioAssets: { positions: [], trades: [], incomes: [] } })
    );
    expect(parsed(empty).data.portfolioPositions).toEqual([]);
    expect(parsed(empty).data.portfolioAssets).toEqual({ positions: [], trades: [], incomes: [] });
  });

  it("descarta lo ilegible y lo avisa, sin tirar el resto", () => {
    const res = parsed(
      payloadText({
        portfolioPositions: [positions[0], { ticker: "GD35", species: "mep", nominalVN: -1 }],
        portfolioAssets: { ...assets, trades: [...assets.trades, { ...assets.trades[0], id: "t2", quantity: 0 }] },
      })
    );
    expect(res.data.portfolioPositions).toEqual([positions[0]]);
    expect(res.data.portfolioAssets?.trades).toHaveLength(1);
    expect(res.warnings).toHaveLength(2);
  });

  it("al fusionar no duplica ni pisa lo cargado", () => {
    const same = { ...positions[0], id: "otro", nominalVN: 1 };
    expect(mergePortfolioPositions(positions, [same, { ...same, id: "p3", ticker: "AE38" }]).map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
    const merged = mergePortfolioAssets(assets, {
      positions: [{ ...assets.positions[0], id: "c2", quantity: 9 }],
      trades: [assets.trades[0], { ...assets.trades[0], id: "t9" }],
      incomes: [],
    });
    expect(merged.positions).toEqual(assets.positions);
    expect(merged.trades.map((t) => t.id)).toEqual(["t1", "t9"]);
  });
});

describe("respaldo v3: benchmarks, escenarios, alias y splits", () => {
  const benchmarks = {
    custom: [{ id: "b1", name: "Mi mix", components: [{ ref: { kind: "fx" as const, route: "mep" as const }, weightPct: 100 }], custom: true }],
    selectedId: "b1",
  };
  const scenarios = [
    { id: "s1", name: "Salto", fxPct: 20, countryRiskBps: 100, arsRateBps: 0, ipcPp: 0, ipcMonths: 1, argStocksPct: 0, spxPct: 0 },
  ];
  const aliases = { "mi fondo": { kind: "asset" as const, assetClass: "fci" as const, symbol: "COCOS AHORRO" } };
  const splits = { keys: ["cedears:AAPL" as const], adjustments: [{ key: "cedears:AAPL" as const, date: "2026-08-03", factor: 0.5 }] };

  it("round-trip completo de los 4 campos nuevos", () => {
    const payload = createBackupPayload({
      portfolioTrades: trades,
      portfolioBenchmarks: benchmarks,
      portfolioScenarios: scenarios,
      portfolioAliases: aliases,
      portfolioSplits: splits,
      now: new Date("2026-12-20T22:00:00Z"),
    });
    const res = parseAndValidateBackup(serializeBackup(payload));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.schemaVersion).toBe(3);
    expect(res.data.portfolioBenchmarks).toEqual(benchmarks);
    expect(res.data.portfolioScenarios).toEqual(scenarios);
    expect(res.data.portfolioAliases).toEqual(aliases);
    expect(res.data.portfolioSplits).toEqual(splits);
    expect(res.warnings).toEqual([]);
  });

  it("avisa cuando llegan formatos inválidos en campos v3 sin descartar las operaciones", () => {
    const res = parseAndValidateBackup(
      payloadText({
        portfolioBenchmarks: "mal",
        portfolioScenarios: [{ id: "", name: "" }],
        portfolioAliases: { ok: { kind: "ignore" }, bad: { kind: "unknown" } },
        portfolioSplits: { keys: ["cedears:AAPL"], adjustments: [{ key: "cedears:AAPL", date: "2026-08-03", factor: -1 }] },
      })
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.portfolioTrades).toHaveLength(2);
    expect(res.data.portfolioAliases).toEqual({ ok: { kind: "ignore" } });
    expect(res.warnings).toHaveLength(4);
  });

  it("fusiona benchmarks, escenarios, alias y splits dando prioridad a lo local", () => {
    const mb = mergeBenchmarks(benchmarks, {
      custom: [
        { id: "b1", name: "Remoto", components: [{ ref: { kind: "cer" as const }, weightPct: 100 }], custom: true },
        { id: "b2", name: "Otro", components: [{ ref: { kind: "cer" as const }, weightPct: 100 }], custom: true },
      ],
      selectedId: "b2",
    });
    expect(mb.selectedId).toBe("b1");
    expect(mb.custom.map((b) => b.name)).toEqual(["Mi mix", "Otro"]);

    const ms = mergeScenarios(scenarios, [
      { ...scenarios[0], name: "Remoto" },
      { ...scenarios[0], id: "s2", name: "Segundo" },
    ]);
    expect(ms.map((s) => s.name)).toEqual(["Salto", "Segundo"]);

    const ma = mergeInstrumentAliases(aliases, {
      "mi fondo": { kind: "ignore" },
      otro: { kind: "bond", ticker: "AL30" },
    });
    expect(ma["mi fondo"]).toEqual(aliases["mi fondo"]);
    expect(ma.otro).toEqual({ kind: "bond", ticker: "AL30" });

    const msp = mergeKnownSplits(splits, {
      keys: ["cedears:AAPL", "stocks:GGAL"],
      adjustments: [
        { key: "cedears:AAPL", date: "2026-08-03", factor: 0.25 },
        { key: "stocks:GGAL", date: "2026-05-01", factor: 0.5 },
      ],
    });
    expect(msp.keys).toEqual(["cedears:AAPL", "stocks:GGAL"]);
    expect(msp.adjustments).toEqual([
      { key: "cedears:AAPL", date: "2026-08-03", factor: 0.5 },
      { key: "stocks:GGAL", date: "2026-05-01", factor: 0.5 },
    ]);
  });
});

/**
 * Codec de URL para compartir una Radiografía de cartera en solo lectura
 * (`?view=investigacion&tab=radiografia&c=yahoo:SPY:60,yahoo:AGG:40&...`).
 */
import { MAX_RESEARCH_ASSETS, type ResearchAssetId } from "@/types/research";
import { toHundred, type LabPortfolio, type LabRange, type LabSettings, type LabWeight } from "./lab";

export const XRAY_URL_PARAMS = ["tab", "c", "n", "cap", "b", "r"] as const;

const ASSET_ID_RE = /^(yahoo:[A-Z0-9.-]{1,12}|turbonos:(bonds|stocks|cedears):[A-Z0-9.-]{1,12})$/;
const VALID_RANGES: ReadonlySet<LabRange> = new Set(["all", "10", "5", "3", "1"]);

export interface XrayQuickPreset {
  id: string;
  label: string;
  name: string;
  weights: LabWeight[];
}

export const XRAY_QUICK_PRESETS: readonly XrayQuickPreset[] = [
  {
    id: "solo-argentina",
    label: "Solo Argentina",
    name: "Solo Argentina (AL30 + GGAL + YPF)",
    weights: [
      { id: "turbonos:bonds:AL30D", pct: 40 },
      { id: "yahoo:GGAL", pct: 30 },
      { id: "yahoo:YPF", pct: 30 },
    ],
  },
  {
    id: "global-60-40",
    label: "60/40 Global",
    name: "60/40",
    weights: [
      { id: "yahoo:SPY", pct: 60 },
      { id: "yahoo:AGG", pct: 40 },
    ],
  },
  {
    id: "global-ar",
    label: "Global + Argentina",
    name: "Global + Argentina",
    weights: [
      { id: "yahoo:VT", pct: 50 },
      { id: "yahoo:AGG", pct: 20 },
      { id: "yahoo:GLD", pct: 10 },
      { id: "turbonos:bonds:GD35D", pct: 10 },
      { id: "yahoo:YPF", pct: 10 },
    ],
  },
];

export function clearXrayParams(params: URLSearchParams): void {
  for (const key of XRAY_URL_PARAMS) {
    params.delete(key);
  }
}

export function encodeXrayParams(portfolio: LabPortfolio, settings: LabSettings): URLSearchParams {
  const params = new URLSearchParams();
  params.set("view", "investigacion");
  params.set("tab", "radiografia");

  const encoded = portfolio.weights
    .filter((w) => w.pct > 0 && ASSET_ID_RE.test(w.id))
    .slice(0, MAX_RESEARCH_ASSETS)
    .map((w) => `${w.id}:${Number(w.pct.toFixed(2))}`)
    .join(",");
  if (encoded) params.set("c", encoded);

  const trimmedName = portfolio.name.trim();
  if (trimmedName) params.set("n", trimmedName.slice(0, 60));
  if (Number.isFinite(settings.initialCapital) && settings.initialCapital > 0) {
    params.set("cap", String(Math.round(settings.initialCapital)));
  }
  if (settings.benchmark && ASSET_ID_RE.test(settings.benchmark)) {
    params.set("b", settings.benchmark);
  }
  if (settings.range !== "all" && VALID_RANGES.has(settings.range)) {
    params.set("r", settings.range);
  }
  return params;
}

export interface ParsedXrayUrl {
  openXray: boolean;
  portfolio: LabPortfolio | null;
  settingsPatch: Partial<LabSettings>;
}

/** Nunca lanza ante parámetros malformados o basura en la URL. */
export function parseXrayParams(params: URLSearchParams): ParsedXrayUrl {
  const tabRaw = params.get("tab")?.toLowerCase();
  const cRaw = params.get("c");
  const settingsPatch: Partial<LabSettings> = {};

  const capRaw = params.get("cap");
  if (capRaw !== null) {
    const cap = Number(capRaw);
    if (Number.isFinite(cap) && cap > 0 && cap <= 1_000_000_000) {
      settingsPatch.initialCapital = cap;
    }
  }

  const benchRaw = params.get("b");
  if (benchRaw !== null) {
    if (benchRaw === "" || benchRaw === "none") settingsPatch.benchmark = null;
    else if (ASSET_ID_RE.test(benchRaw)) settingsPatch.benchmark = benchRaw as ResearchAssetId;
  }

  const rangeRaw = params.get("r") as LabRange | null;
  if (rangeRaw && VALID_RANGES.has(rangeRaw)) {
    settingsPatch.range = rangeRaw;
  }

  let portfolio: LabPortfolio | null = null;
  if (cRaw) {
    const byId = new Map<ResearchAssetId, number>();
    for (const part of cRaw.split(",")) {
      const idx = part.lastIndexOf(":");
      if (idx <= 0) continue;
      const id = part.slice(0, idx).trim();
      const weight = Number(part.slice(idx + 1).trim());
      if (!ASSET_ID_RE.test(id) || !Number.isFinite(weight) || weight <= 0) continue;
      const typedId = id as ResearchAssetId;
      if (!byId.has(typedId) && byId.size >= MAX_RESEARCH_ASSETS) continue;
      byId.set(typedId, (byId.get(typedId) ?? 0) + weight);
    }
    if (byId.size > 0) {
      const rawWeights: LabWeight[] = [...byId.entries()].map(([id, pct]) => ({ id, pct }));
      const name = (params.get("n") ?? "").trim().slice(0, 60) || "Cartera compartida";
      portfolio = {
        slot: 0,
        name,
        weights: toHundred(rawWeights),
        rebalance: "quarterly",
        origin: "manual",
      };
    }
  }

  return {
    openXray: tabRaw === "radiografia" || portfolio !== null,
    portfolio,
    settingsPatch,
  };
}

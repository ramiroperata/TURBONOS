import type {
  BondCatalogItem,
  LiveFxSnapshot,
  MarketQuote,
  TopVolumeBondRow,
  VolumeAnalytics,
  VolumeFamilyBucket,
} from "@/types/turbonos";
import { ASSET_COLOR } from "./assetColors";

interface FamilyMeta {
  key: string;
  label: string;
  color: string;
}

const FAMILY_META: Record<string, FamilyMeta> = {
  FIXED: { key: "FIXED", label: "Tasa fija", color: ASSET_COLOR.fija },
  CER: { key: "CER", label: "CER", color: ASSET_COLOR.cer },
  TAMAR: { key: "TAMAR", label: "TAMAR", color: ASSET_COLOR.tamar },
  DUAL: { key: "DUAL", label: "Duales", color: ASSET_COLOR.dual },
  DOLLAR_LINKED: { key: "DOLLAR_LINKED", label: "Dólar linked", color: ASSET_COLOR.linked },
  BONARES: { key: "BONARES", label: "Bonares (sin AL30)", color: ASSET_COLOR.leyArg },
  GLOBALES: { key: "GLOBALES", label: "Globales", color: ASSET_COLOR.leyNy },
  BOPREAL: { key: "BOPREAL", label: "BOPREAL", color: ASSET_COLOR.bopreal },
};

function getFamilyKey(bond: BondCatalogItem): string {
  switch (bond.type) {
    case "FIXED":
      return "FIXED";
    case "DOLLAR_LINKED":
      return "DOLLAR_LINKED";
    case "CER":
      return "CER";
    case "TAMAR":
      return "TAMAR";
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
      return "DUAL";
    case "BOPREAL":
      return "BOPREAL";
    case "HARD_DOLLAR":
      return bond.law === "NY" ? "GLOBALES" : "BONARES";
  }
}

function tickerVolumeArsM(
  ticker: string | undefined,
  quotes: Record<string, MarketQuote>,
  fxRate: number,
  isUsd: boolean
): { arsM: number; ops: number } {
  if (!ticker) return { arsM: 0, ops: 0 };
  const q = quotes[ticker];
  if (!q || !q.volume || q.volume <= 0) return { arsM: 0, ops: 0 };
  const px = q.last ?? q.mid ?? q.ask ?? q.bid;
  if (px === null || px <= 0) return { arsM: 0, ops: 0 };
  const money = (q.volume * px) / 100;
  const arsMoney = isUsd ? money * fxRate : money;
  return {
    arsM: arsMoney / 1_000_000,
    ops: q.operationsCount ?? 0,
  };
}

function fmtMoneyB(arsM: number): string {
  return `$${arsM.toLocaleString("es-AR", {
    maximumFractionDigits: 0,
  })} M`;
}

export function computeVolumeAnalytics(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
}): VolumeAnalytics {
  const { catalog, quotes, liveFx } = params;
  const fxMep = liveFx.mep ?? 1500;
  const fxCcl = liveFx.ccl ?? fxMep;

  const bucketMap = new Map<
    string,
    { volumeArsM: number; bondCount: number; operationsCount: number }
  >();
  for (const key of Object.keys(FAMILY_META)) {
    bucketMap.set(key, { volumeArsM: 0, bondCount: 0, operationsCount: 0 });
  }

  let al30TotalArsM = 0;
  const al30Breakdown = { arsM: 0, mepM: 0, cclM: 0 };
  const bondRows: TopVolumeBondRow[] = [];
  const volumeArsMByTicker: Record<string, number> = {};

  for (const bond of catalog) {
    const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
    let volArsM = 0;
    let ops = 0;
    let pctChange: number | null = null;

    if (bond.ticker === "AL30") {
      const a = tickerVolumeArsM("AL30", quotes, fxMep, false);
      const d = tickerVolumeArsM(bond.tickerMEP, quotes, fxMep, true);
      const c = tickerVolumeArsM(bond.tickerCCL, quotes, fxCcl, true);
      al30Breakdown.arsM = a.arsM;
      al30Breakdown.mepM = d.arsM;
      al30Breakdown.cclM = c.arsM;
      volArsM = a.arsM + d.arsM + c.arsM;
      ops = a.ops + d.ops + c.ops;
      al30TotalArsM = volArsM;
      pctChange =
        quotes[bond.tickerMEP ?? "AL30D"]?.pctChange ??
        quotes["AL30"]?.pctChange ??
        null;

      if (volArsM > 0) {
        volumeArsMByTicker[bond.ticker] = volArsM;
        bondRows.push({
          ticker: "AL30 (ARS+D+C)",
          familyLabel: "AL30 (dólar MEP/CCL)",
          color: "var(--ink-muted)",
          volumeArsM: volArsM,
          volumeUsdM: fxMep > 0 ? volArsM / fxMep : null,
          pctChange,
          operationsCount: ops > 0 ? ops : null,
          isAl30: true,
        });
      }
      continue;
    }

    if (isUsdBond) {
      const a = tickerVolumeArsM(bond.ticker, quotes, fxMep, false);
      const d = tickerVolumeArsM(bond.tickerMEP, quotes, fxMep, true);
      const c = tickerVolumeArsM(bond.tickerCCL, quotes, fxCcl, true);
      volArsM = a.arsM + d.arsM + c.arsM;
      ops = a.ops + d.ops + c.ops;
      pctChange =
        quotes[bond.tickerMEP ?? ""]?.pctChange ??
        quotes[bond.ticker]?.pctChange ??
        null;
    } else {
      const a = tickerVolumeArsM(bond.ticker, quotes, fxMep, false);
      volArsM = a.arsM;
      ops = a.ops;
      pctChange = quotes[bond.ticker]?.pctChange ?? null;
    }

    const famKey = getFamilyKey(bond);
    const meta = FAMILY_META[famKey];
    const bucket = bucketMap.get(famKey)!;
    bucket.volumeArsM += volArsM;
    bucket.operationsCount += ops;
    if (volArsM > 0) bucket.bondCount += 1;

    if (volArsM > 0) {
      volumeArsMByTicker[bond.ticker] = volArsM;
      bondRows.push({
        ticker: bond.ticker,
        familyLabel: meta.label,
        color: meta.color,
        volumeArsM: volArsM,
        volumeUsdM: fxMep > 0 ? volArsM / fxMep : null,
        pctChange,
        operationsCount: ops > 0 ? ops : null,
        isAl30: false,
      });
    }
  }

  const totalExAl30ArsM = Array.from(bucketMap.values()).reduce(
    (sum, b) => sum + b.volumeArsM,
    0
  );
  const grandTotalArsM = totalExAl30ArsM + al30TotalArsM;
  const al30ShareOfGrandTotalPct =
    grandTotalArsM > 0 ? (al30TotalArsM / grandTotalArsM) * 100 : 0;

  const families: VolumeFamilyBucket[] = Object.entries(FAMILY_META)
    .map(([key, meta]) => {
      const b = bucketMap.get(key)!;
      return {
        key,
        label: meta.label,
        color: meta.color,
        volumeArsM: b.volumeArsM,
        shareExAl30Pct:
          totalExAl30ArsM > 0 ? (b.volumeArsM / totalExAl30ArsM) * 100 : 0,
        bondCount: b.bondCount,
        operationsCount: b.operationsCount,
      };
    })
    .sort((a, b) => b.volumeArsM - a.volumeArsM);

  const topBonds = bondRows
    .sort((a, b) => b.volumeArsM - a.volumeArsM)
    .slice(0, 20);

  const topFam = families[0];
  const headline =
    totalExAl30ArsM > 0
      ? `${fmtMoneyB(totalExAl30ArsM)} en renta fija (sin contar AL30, que movió ${fmtMoneyB(al30TotalArsM)}) · lidera ${topFam.label} (${topFam.shareExAl30Pct.toFixed(0)}%)`
      : "Sin operado";

  return {
    families,
    totalExAl30ArsM,
    al30TotalArsM,
    al30Breakdown,
    grandTotalArsM,
    al30ShareOfGrandTotalPct,
    topBonds,
    volumeArsMByTicker,
    headline,
  };
}

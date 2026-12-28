import { formatNumberAR, formatShortDateAR } from "@/lib/format";
import type {
  AuctionAnalytics,
  AuctionInstrumentEnriched,
  BondValuation,
  TreasuryAuction,
  TreasuryAuctionInstrument,
} from "@/types/turbonos";
import { ASSET_COLOR } from "./assetColors";

const FAMILY_CONFIG: Record<
  TreasuryAuctionInstrument["family"],
  { label: string; color: string; rateNote: string }
> = {
  FIXED: {
    label: "Tasa fija",
    color: ASSET_COLOR.fija,
    rateNote: "TIREA",
  },
  CER: {
    label: "CER",
    color: ASSET_COLOR.cer,
    rateNote: "real",
  },
  DOLLAR_LINKED: {
    label: "Dólar",
    color: ASSET_COLOR.linked,
    rateNote: "en dólares",
  },
  TAMAR: {
    label: "TAMAR",
    color: ASSET_COLOR.tamar,
    rateNote: "TEA",
  },
};

function getSecondaryRateForInstrument(
  inst: TreasuryAuctionInstrument,
  val: BondValuation | undefined,
  cerLegRealPct: number | null
): number | null {
  if (!val || val.isAnomalousQuote) return null;
  if (inst.cutoffRateType === "REAL") return val.realTIR ?? cerLegRealPct;
  if (inst.cutoffRateType === "USD_DL") return val.usdOfficialTIR;
  if (inst.cutoffRateType === "TEM") return val.impliedTEM;
  return val.impliedTEA;
}

export function computeAuctionAnalytics(
  auction: TreasuryAuction,
  valuations: BondValuation[],
  /** De `computeFloatingMargins`: la tasa real de los duales por su pata CER, que es como se licitan. */
  margins: Readonly<Record<string, { cerLegRealPct: number | null }>> = {}
): AuctionAnalytics {
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const totalAwarded =
    auction.awardedBillionsArs > 0
      ? auction.awardedBillionsArs
      : auction.instruments.reduce((sum, i) => sum + i.awardedBillionsArs, 0);

  const rolloverPct =
    auction.maturingBillionsArs > 0
      ? (totalAwarded / auction.maturingBillionsArs) * 100
      : 0;
  const bidToCover =
    totalAwarded > 0 ? auction.offeredBillionsArs / totalAwarded : 0;

  const order: Array<TreasuryAuctionInstrument["family"]> = [
    "FIXED",
    "CER",
    "TAMAR",
    "DOLLAR_LINKED",
  ];

  const mixByFamily: AuctionAnalytics["mixByFamily"] = [];
  const groupedInstruments: AuctionAnalytics["groupedInstruments"] = [];

  for (const family of order) {
    const insts = auction.instruments.filter((i) => i.family === family);
    if (insts.length === 0) continue;

    const cfg = FAMILY_CONFIG[family];
    const famAwarded = insts.reduce((sum, i) => sum + i.awardedBillionsArs, 0);
    const sharePct = totalAwarded > 0 ? (famAwarded / totalAwarded) * 100 : 0;

    mixByFamily.push({
      family,
      label: cfg.label,
      color: cfg.color,
      awardedBillionsArs: Number(famAwarded.toFixed(2)),
      sharePct: Number(sharePct.toFixed(1)),
    });

    const rows: AuctionInstrumentEnriched[] = insts.map((inst) => {
      const val = byTicker.get(inst.ticker);
      const secondaryRatePct = getSecondaryRateForInstrument(inst, val, margins[inst.ticker]?.cerLegRealPct ?? null);
      const vsMarketBps =
        !inst.isNew && secondaryRatePct !== null
          ? (inst.cutoffRatePct - secondaryRatePct) * 100
          : null;
      const cutoffDisplayLabel = `${formatNumberAR(inst.cutoffRatePct, 2)}%`;

      return {
        ...inst,
        secondaryRatePct,
        vsMarketBps,
        cutoffDisplayLabel,
      };
    });

    groupedInstruments.push({
      family,
      label: cfg.label,
      color: cfg.color,
      awardedBillionsArs: Number(famAwarded.toFixed(2)),
      sharePct: Number(sharePct.toFixed(1)),
      rateNote: cfg.rateNote,
      rows,
    });
  }

  const shortDate = formatShortDateAR(auction.date).replace(/ \d{2}$/, "");
  const headline = `El ${shortDate} tomó $${formatNumberAR(totalAwarded, 2)} bill. · renovó el ${formatNumberAR(rolloverPct, 0)}% · le ofrecieron ${formatNumberAR(bidToCover, 2)} veces`;

  return {
    auction,
    rolloverPct,
    bidToCover,
    mixByFamily,
    groupedInstruments,
    headline,
  };
}

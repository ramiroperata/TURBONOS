"use client";

import dynamic from "next/dynamic";
import { memo, useMemo } from "react";
import { useDetailSelection, type DetailSelection } from "@/lib/detailSelection";
import type { EquityList } from "@/types/equity";
import type {
  ArsYieldMetric,
  BondCatalogItem,
  BondHistoryStats,
  BondValuation,
  CorporateBondRow,
  CorporatePurchase,
  CrossCurveBondMetrics,
  ExecutionCostConfig,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  OverridesByTicker,
  RemDefaults,
  ScenarioAssumptions,
  TickerOverride,
  UsdPriceBasis,
  UsdYieldConvention,
  UstCurve,
} from "@/types/turbonos";
import { BondDetailDrawer } from "./BondDetailDrawer";
import { CorporateBondDrawer } from "./CorporateBondDrawer";

const IssuerDrawer = dynamic(() => import("./credit/IssuerDrawer").then((m) => m.IssuerDrawer), { ssr: false });

interface DetailDrawersProps {
  detail: DetailSelection;
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  overridesByTicker: OverridesByTicker;
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  executionCosts: ExecutionCostConfig;
  onChangeExecutionCosts: (next: ExecutionCostConfig) => void;
  metricsByTicker: Record<string, CrossCurveBondMetrics>;
  statsByTicker: Record<string, BondHistoryStats> | undefined;
  seriesByTicker: Record<string, HistoricalPoint[]> | undefined;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  onChangeUsdYieldConvention: (conv: UsdYieldConvention) => void;
  arsYieldMetric: ArsYieldMetric;
  onChangeArsYieldMetric: (metric: ArsYieldMetric) => void;
  onUpdateOverride: (ticker: string, nextOverride: TickerOverride | undefined) => void;
  onClearOverride: (ticker: string) => void;
  onCreateAlert: (ticker: string) => void;
  corporateRows: CorporateBondRow[];
  corporateValuations: BondValuation[];
  corporatePurchases: Record<string, CorporatePurchase>;
  corporateQuotes: Record<string, MarketQuote>;
  corporatePriceBasis: UsdPriceBasis;
  onChangeCorporatePriceBasis: (basis: UsdPriceBasis) => void;
  marketOpen: boolean;
  ust: UstCurve;
  valuationDateISO: string;
  onOpenPaper: (paper: { list: EquityList; symbol: string }) => void;
}

/**
 * Paneles laterales de detalle. Es quien lee qué ficha está abierta, para que abrir, cambiar o cerrar
 * una no vuelva a dibujar la pantalla de atrás.
 */
export const DetailDrawers = memo(function DetailDrawers({
  detail,
  catalog,
  valuations,
  rem,
  globalScenario,
  overridesByTicker,
  quotes,
  liveFx,
  executionCosts,
  onChangeExecutionCosts,
  metricsByTicker,
  statsByTicker,
  seriesByTicker,
  usdPriceBasis,
  usdYieldConvention,
  onChangeUsdYieldConvention,
  arsYieldMetric,
  onChangeArsYieldMetric,
  onUpdateOverride,
  onClearOverride,
  onCreateAlert,
  corporateRows,
  corporateValuations,
  corporatePurchases,
  corporateQuotes,
  corporatePriceBasis,
  onChangeCorporatePriceBasis,
  marketOpen,
  ust,
  valuationDateISO,
  onOpenPaper,
}: DetailDrawersProps) {
  const { ticker, issuer } = useDetailSelection(detail);
  const corporateCatalog = useMemo(() => corporateValuations.map((v) => v.bond), [corporateValuations]);

  const valuation = ticker ? (valuations.find((v) => v.bond.ticker === ticker) ?? null) : null;
  const corporateValuation = ticker ? corporateValuations.find((v) => v.bond.ticker === ticker) : undefined;
  const corporateRow = ticker ? corporateRows.find((r) => r.item.ticker === ticker) : undefined;

  return (
    <>
      <BondDetailDrawer
        valuation={valuation}
        catalog={catalog}
        rem={rem}
        globalScenario={globalScenario}
        tickerOverride={valuation ? overridesByTicker[valuation.bond.ticker] : undefined}
        quotes={quotes}
        liveFx={liveFx}
        executionCosts={executionCosts}
        spreadVsCurveBps={valuation ? (metricsByTicker[valuation.bond.ticker]?.spreadVsCurveBps ?? null) : null}
        bondHistoryStats={valuation ? (statsByTicker?.[valuation.bond.ticker] ?? null) : null}
        bondHistorySeries={valuation ? seriesByTicker?.[valuation.bond.ticker] : undefined}
        usdPriceBasis={usdPriceBasis}
        usdYieldConvention={usdYieldConvention}
        arsYieldMetric={arsYieldMetric}
        onChangeArsYieldMetric={onChangeArsYieldMetric}
        onChangeUsdYieldConvention={onChangeUsdYieldConvention}
        onSelectBond={detail.openBond}
        onUpdateOverride={onUpdateOverride}
        onClearOverride={onClearOverride}
        onClose={detail.closeBond}
        onCreateAlert={onCreateAlert}
      />

      {corporateValuation && corporateRow && (
        <CorporateBondDrawer
          row={corporateRow}
          purchase={corporatePurchases[corporateRow.item.ticker]}
          marketOpen={marketOpen}
          executionCosts={executionCosts}
          onChangeExecutionCosts={onChangeExecutionCosts}
          valuation={corporateValuation}
          catalog={corporateCatalog}
          quotes={corporateQuotes}
          ust={ust}
          rem={rem}
          globalScenario={globalScenario}
          liveFx={liveFx}
          usdPriceBasis={corporatePriceBasis}
          onChangeUsdPriceBasis={onChangeCorporatePriceBasis}
          usdYieldConvention={usdYieldConvention}
          onChangeUsdYieldConvention={onChangeUsdYieldConvention}
          valuationDateISO={valuationDateISO}
          onSelectBond={detail.openBond}
          onOpenIssuer={(name) => {
            detail.closeBond();
            detail.openIssuer(name);
          }}
          onClose={detail.closeBond}
        />
      )}

      {issuer && (
        <IssuerDrawer
          issuerName={issuer}
          corporateRows={corporateRows}
          usdYieldConvention={usdYieldConvention}
          onSelectBond={(selected) => {
            detail.closeIssuer();
            detail.openBond(selected);
          }}
          onOpenPaper={(paper) => {
            detail.closeIssuer();
            onOpenPaper(paper);
          }}
          onClose={detail.closeIssuer}
        />
      )}
    </>
  );
});

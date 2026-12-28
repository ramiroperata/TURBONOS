"use client";

import { useState } from "react";
import { formatTamarPlusSpread } from "@/engine/curveNodes";
import {
  CartesianGrid,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import type {
  ArsYieldMetric,
  BondType,
  BondValuation,
  CrossCurveAnalytics,
  CurvePoint,
  DiscountTermStructureSummary,
  FamilyKey,
  UsdYieldConvention,
} from "@/types/turbonos";
import { durationDays, isNewBonar } from "@/engine/analyticsEngine";
import { teaToSemiannualYield } from "@/engine/dcfEngine";
import { atPutHorizon, horizonTicker, putHorizonNote } from "@/engine/putHorizon";
import { ARS_METRIC_LABEL, teaToUnit, unitToTea, usdYieldLabel } from "@/engine/yieldDisplay";
import { formatCompactVolume, formatNumberAR, formatPct } from "@/lib/format";
import { buildLinearAxis } from "@/lib/axisTicks";
import { placeLabels, type LabelSide } from "@/lib/labelPlacement";
import { ModelTransparencyStrip } from "./ModelTransparencyStrip";
import { nelsonSiegelTransparency } from "@/engine/zeroCurve";
import { ASSET_COLOR, lighter } from "@/engine/assetColors";

interface ScatterDatum {
  ticker: string;
  label: string;
  x: number;
  y: number;
  z: number;
  series: string;
  extra?: string;
  /** Nodo fuera de la calibración por calidad de cotización. */
  excluded?: boolean;
  qualityReason?: string;
}

interface YieldCurveChartProps {
  family: Exclude<FamilyKey, "PROVINCIALES" | "CORPORATES">;
  valuations: BondValuation[];
  analytics: CrossCurveAnalytics;
  usdYieldConvention: UsdYieldConvention;
  arsYieldMetric: ArsYieldMetric;
  cerMode?: "curve" | "vs_fixed";
  dlMode?: "curve" | "vs_fixed";
  /** TAMAR y duales: tasa proyectada o margen de mercado sobre TAMAR. */
  floatingMode?: "curve" | "margin";
  tamarSpotTNA?: number;
  caucion1dTna?: number | null;
  /** Curva de descuento en pesos (market_curve): tramo líquido sólido y empalme largo punteado. */
  arsDiscountCurve?: DiscountTermStructureSummary;
  onSelectBond: (ticker: string) => void;
}

const renderNoDot = () => <g />;

/** AO27, AO28, AO29 y AN29: pagan el capital al final y cotizan aparte de los del canje. */
const NEW_BONARS = "Bonares 2026";

/** Lo que se llevan los ejes y los márgenes del gráfico: el resto es el área útil, donde se decide qué etiquetas entran. */
const FRAME_PX = { width: 80, height: 60 };
const LABEL_SIDES: LabelSide[] = ["top", "bottom", "right", "left"];

interface DotShapeProps {
  cx?: number;
  cy?: number;
  size?: number;
  fill?: string;
  payload?: ScatterDatum;
}

/** Punto sólido si calibra la curva; hueco y atenuado si quedó afuera por calidad de precio. */
function renderQualityDot(props: unknown) {
  const { cx, cy, size, fill, payload } = props as DotShapeProps;
  if (cx === undefined || cy === undefined) return <g />;
  const r = Math.max(3, Math.sqrt((size ?? 64) / Math.PI));
  const color = fill ?? "var(--brand-accent)";
  return payload?.excluded ? (
    <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="2 2" opacity={0.55} />
  ) : (
    <circle cx={cx} cy={cy} r={r} fill={color} fillOpacity={0.86} />
  );
}

function toLineData(points: CurvePoint[]): ScatterDatum[] {
  return points.map((p) => ({
    ticker: "",
    label: "",
    x: Number(p.x.toFixed(4)),
    y: Number(p.y.toFixed(4)),
    z: 0,
    series: "curve",
  }));
}

function getUsdYield(v: BondValuation, conv: UsdYieldConvention): number | null {
  return conv === "sa" ? v.impliedTirSA : v.impliedTEA;
}

export function YieldCurveChart({
  family,
  valuations,
  analytics,
  usdYieldConvention,
  arsYieldMetric,
  cerMode = "curve",
  dlMode = "curve",
  floatingMode = "curve",
  tamarSpotTNA,
  caucion1dTna,
  arsDiscountCurve,
  onSelectBond,
}: YieldCurveChartProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const valid = valuations.filter((v) => !v.isAnomalousQuote);

  const arsLabel = ARS_METRIC_LABEL[arsYieldMetric];
  const inArsUnit = (teaPct: number) => teaToUnit(teaPct, arsYieldMetric);
  const teaCurveLine = (points: CurvePoint[]) =>
    toLineData(points.map((p) => ({ x: p.x, y: inArsUnit(p.y) })));

  let xLabel = "Días al vto.";
  let yLabel = "%";
  let xFormatter = (v: number) => `${Math.round(v)}d`;
  let xUnit = "d";
  const monthlyAxis = arsYieldMetric === "tem" && family === "FIXED";
  const yFormatter = (v: number) => `${formatNumberAR(v, monthlyAxis ? 2 : 1)}%`;
  let showZeroRef = false;

  const scatterSeries: Array<{
    name: string;
    color: string;
    data: ScatterDatum[];
    showLabels?: boolean;
  }> = [];

  const lineSeries: Array<{
    name: string;
    color: string;
    data: ScatterDatum[];
    /** Trazo sólido (por defecto las curvas ajustadas van punteadas). */
    solid?: boolean;
  }> = [];
  let spliceLegend: string | null = null;
  const nsMetrics = family === "SOBERANOS" ? arsDiscountCurve?.usdFitMetrics : null;
  const argStep = arsDiscountCurve?.argLawStep;
  const nsTransparency = nsMetrics
    ? nelsonSiegelTransparency(nsMetrics, [
        ...(argStep
          ? [
              { label: "Ley ARG sobre NY hasta el cambio de gobierno", bps: argStep.beforeBps },
              { label: "Ley ARG sobre NY el año siguiente", bps: argStep.afterBps },
            ]
          : [{ label: "Spread Ley ARG sobre la curva NS", bps: arsDiscountCurve?.argLawSpreadBps ?? null }]),
        { label: "Spread BOPREAL sobre la curva NS", bps: arsDiscountCurve?.boprealSpreadBps ?? null },
      ])
    : null;

  if (family === "SOBERANOS") {
    xLabel = "Modified Duration (años)";
    yLabel = `${usdYieldLabel(usdYieldConvention)} %`;
    xFormatter = (v: number) => `${formatNumberAR(v, 1)}a`;
    xUnit = "a";

    const sovArg = valid
      .filter(
        (v) =>
          v.bond.type === "HARD_DOLLAR" &&
          v.bond.law === "ARG" &&
          v.modifiedDuration !== null &&
          getUsdYield(v, usdYieldConvention) !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: Number(v.modifiedDuration!.toFixed(2)),
        y: Number(getUsdYield(v, usdYieldConvention)!.toFixed(2)),
        z: Math.max(20, Math.log10(10 + (v.tradedVolumeMoney ?? 0)) * 45),
        series: isNewBonar(v.bond) ? NEW_BONARS : "Ley Argentina",
        extra: `Vol. ${formatCompactVolume(v.tradedVolumeMoney)}`,
      }));

    const sovNy = valid
      .filter(
        (v) =>
          v.bond.type === "HARD_DOLLAR" &&
          v.bond.law === "NY" &&
          v.modifiedDuration !== null &&
          getUsdYield(v, usdYieldConvention) !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: Number(v.modifiedDuration!.toFixed(2)),
        y: Number(getUsdYield(v, usdYieldConvention)!.toFixed(2)),
        z: Math.max(20, Math.log10(10 + (v.tradedVolumeMoney ?? 0)) * 45),
        series: "Ley Nueva York",
        extra: `Vol. ${formatCompactVolume(v.tradedVolumeMoney)}`,
      }));

    // Mostrar un representante de Serie 1 (el más líquido) y los Serie 4 para evitar superposición
    const bops = valid
      .filter(
        (v) =>
          v.bond.type === "BOPREAL" &&
          v.modifiedDuration !== null &&
          getUsdYield(v, usdYieldConvention) !== null
      )
      .map((v, idx) => ({
        ticker: v.bond.ticker,
        label:
          v.bond.subType === "BOPREAL_S1" && idx > 0 ? "" : v.bond.ticker,
        x: Number(v.modifiedDuration!.toFixed(2)),
        y: Number(getUsdYield(v, usdYieldConvention)!.toFixed(2)),
        z: 55,
        series: "BOPREAL",
      }));

    scatterSeries.push(
      { name: "Ley Argentina", color: ASSET_COLOR.leyArg, data: sovArg.filter((d) => d.series !== NEW_BONARS), showLabels: true },
      { name: NEW_BONARS, color: "var(--data-series-1)", data: sovArg.filter((d) => d.series === NEW_BONARS), showLabels: true },
      { name: "Ley Nueva York", color: ASSET_COLOR.leyNy, data: sovNy, showLabels: true },
      { name: "BOPREAL", color: ASSET_COLOR.bopreal, data: bops, showLabels: true }
    );

    const convPt = (p: CurvePoint) =>
      usdYieldConvention === "sa"
        ? { x: p.x, y: teaToSemiannualYield(p.y) }
        : p;
    lineSeries.push(
      {
        name: "Curva Ley ARG (AL/AE)",
        color: ASSET_COLOR.leyArg,
        data: toLineData(analytics.sovereignArgCurve.points.map(convPt)),
      },
      {
        name: "Curva Ley NY",
        color: ASSET_COLOR.leyNy,
        data: toLineData(analytics.sovereignNyCurve.points.map(convPt)),
      }
    );
  } else if (family === "BOPREAL") {
    xLabel = "Modified Duration (años)";
    yLabel = `${usdYieldLabel(usdYieldConvention)} %`;
    xFormatter = (v: number) => `${formatNumberAR(v, 1)}a`;
    xUnit = "a";

    const bops = valid
      .filter(
        (v) =>
          v.bond.type === "BOPREAL" &&
          v.modifiedDuration !== null &&
          getUsdYield(v, usdYieldConvention) !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: Number(v.modifiedDuration!.toFixed(2)),
        y: Number(getUsdYield(v, usdYieldConvention)!.toFixed(2)),
        z: 70,
        series: "BOPREAL",
      }));

    const argRef = valid
      .filter(
        (v) =>
          v.bond.type === "HARD_DOLLAR" &&
          v.bond.law === "ARG" &&
          v.modifiedDuration !== null &&
          v.modifiedDuration <= 2.6 &&
          getUsdYield(v, usdYieldConvention) !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: Number(v.modifiedDuration!.toFixed(2)),
        y: Number(getUsdYield(v, usdYieldConvention)!.toFixed(2)),
        z: 45,
        series: "Tesoro Ley ARG",
      }));

    scatterSeries.push(
      { name: "BOPREAL", color: ASSET_COLOR.bopreal, data: bops, showLabels: true },
      { name: "Tesoro Ley ARG", color: ASSET_COLOR.leyArg, data: argRef, showLabels: true }
    );
    const argLine = analytics.sovereignArgCurve.points
      .filter((p) => p.x <= 2.6)
      .map((p) =>
        usdYieldConvention === "sa"
          ? { x: p.x, y: teaToSemiannualYield(p.y) }
          : p
      );
    lineSeries.push({
      name: "Curva Ley ARG",
      color: ASSET_COLOR.leyArg,
      data: toLineData(argLine),
    });
  } else if (family === "FIXED") {
    xLabel = "Días al vencimiento";
    yLabel = `${arsLabel} %`;
    const lecaps = valid
      .filter(
        (v) =>
          v.bond.type === "FIXED" &&
          v.bond.subType === "LECAP" &&
          v.impliedTEA !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: Math.max(40, Math.log10(10 + (v.tradedVolumeMoney ?? 0)) * 20),
        series: "LECAP",
      }));
    const boncaps = valid
      .filter(
        (v) =>
          v.bond.type === "FIXED" &&
          v.bond.subType === "BONCAP" &&
          v.impliedTEA !== null
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: Math.max(40, Math.log10(10 + (v.tradedVolumeMoney ?? 0)) * 20),
        series: "BONCAP",
      }));

    scatterSeries.push(
      { name: "LECAP", color: ASSET_COLOR.fija, data: lecaps, showLabels: true },
      { name: "BONCAP", color: lighter(ASSET_COLOR.fija), data: boncaps, showLabels: true }
    );

    const puttable = valid
      .map(atPutHorizon)
      .filter((v) => v.bond.type === "FIXED" && v.putHorizon && v.impliedTEA !== null)
      .map((v) => ({
        ticker: v.bond.ticker,
        label: horizonTicker(v),
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: Math.max(40, Math.log10(10 + (v.tradedVolumeMoney ?? 0)) * 20),
        series: "BONTE al put",
        extra: putHorizonNote(v, arsYieldMetric) ?? undefined,
      }));
    if (puttable.length > 0) {
      scatterSeries.push({ name: `${puttable.map((p) => p.ticker).join(", ")} al put`, color: "var(--data-series-4)", data: puttable, showLabels: true });
    }

    if (tamarSpotTNA !== undefined && tamarSpotTNA > 0) {
      const tamarTea = (Math.pow(1 + tamarSpotTNA / 100 / 12, 12) - 1) * 100;
      scatterSeries.push({
        name: `TAMAR (${arsLabel} eq.)`,
        color: ASSET_COLOR.tamar,
        data: [
          {
            ticker: "",
            label: "TAMAR",
            x: 30,
            y: Number(inArsUnit(tamarTea).toFixed(2)),
            z: 60,
            series: "Referencia TAMAR",
            extra: `BCRA: ${formatPct(tamarSpotTNA, 1)} TNA`,
          },
        ],
        showLabels: true,
      });
    }

    if (caucion1dTna !== undefined && caucion1dTna !== null && caucion1dTna > 0) {
      const caucionTea = (Math.pow(1 + caucion1dTna / 100 / 365, 365) - 1) * 100;
      scatterSeries.push({
        name: `Caución 1d (${arsLabel} eq.)`,
        color: "var(--ink-primary)",
        data: [
          {
            ticker: "",
            label: "Caución",
            x: 1,
            y: Number(inArsUnit(caucionTea).toFixed(2)),
            z: 55,
            series: "Caución 1d TNA",
            extra: `${formatPct(caucion1dTna, 1)} TNA`,
          },
        ],
        showLabels: true,
      });
    }

    lineSeries.push({
      name: "Curva ajustada",
      color: ASSET_COLOR.fija,
      data: toLineData(
        analytics.fixedTemCurve.points.map((p) => ({ x: p.x, y: inArsUnit(unitToTea(p.y, "tem")) }))
      ),
    });

    const tCut = arsDiscountCurve?.extrapolationStartDays ?? null;
    if (arsDiscountCurve?.mode === "market_curve" && tCut !== null && tCut > 0) {
      const maxScatterX = Math.max(
        tCut,
        ...lecaps.map((p) => p.x),
        ...boncaps.map((p) => p.x)
      );
      const xLimit = Math.max(maxScatterX * 1.1, tCut + 180);
      const toArsUnit = (pts: typeof arsDiscountCurve.arsPoints) =>
        pts.map((p) => ({
          ticker: "",
          label: "",
          x: p.days,
          y: Number(inArsUnit(p.spotTeaPct).toFixed(4)),
          z: 0,
          series: "curve",
        }));
      const liquid = arsDiscountCurve.arsPoints.filter((p) => p.days <= tCut);
      // El tramo extrapolado arranca en T_cut para que las dos líneas se toquen.
      const extrapolated = arsDiscountCurve.arsPoints.filter(
        (p) => p.days >= tCut && p.days <= xLimit
      );
      spliceLegend = `Empalme largo: ${formatTamarPlusSpread(arsDiscountCurve.longEndSpreadBps ?? 200)} desde ${arsDiscountCurve.lastLiquidMarketTicker ?? `${formatNumberAR(tCut, 0)} d`}`;
      lineSeries.push(
        { name: "Descuento ARS (líquido)", color: ASSET_COLOR.fija, data: toArsUnit(liquid), solid: true },
        { name: "Descuento ARS (empalme)", color: ASSET_COLOR.fija, data: toArsUnit(extrapolated) }
      );
    }
  } else if (family === "CER") {
    xLabel = cerMode === "vs_fixed" ? "Días al vencimiento" : "Duration (días)";
    if (cerMode === "vs_fixed") {
      yLabel = "Spread vs Fija (pp)";
      showZeroRef = true;
      const comp = valid
        .filter(
          (v) =>
            v.bond.type === "CER" &&
            analytics.metricsByTicker[v.bond.ticker]?.spreadVsFixedPct != null
        )
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: v.daysToMaturity,
          y: Number(
            analytics.metricsByTicker[v.bond.ticker].spreadVsFixedPct!.toFixed(2)
          ),
          z: 65,
          series: "CER vs Fija",
        }));
      scatterSeries.push({
        name: "Spread vs Tasa Fija",
        color: ASSET_COLOR.cer,
        data: comp,
        showLabels: true,
      });
    } else {
      yLabel = "TIR Real %";
      const lecers = valid
        .filter(
          (v) =>
            v.bond.type === "CER" &&
            v.bond.subType === "LECER" &&
            v.realTIR !== null
        )
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: durationDays(v),
          y: Number(v.realTIR!.toFixed(2)),
          z: 65,
          series: "LECER",
        }));
      const zeros = valid
        .filter(
          (v) =>
            v.bond.type === "CER" &&
            v.bond.subType === "BONCER_ZERO" &&
            v.realTIR !== null
        )
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: durationDays(v),
          y: Number(v.realTIR!.toFixed(2)),
          z: 65,
          series: "Boncer Zero",
        }));
      const coupons = valid
        .filter(
          (v) =>
            v.bond.type === "CER" &&
            v.bond.subType === "BONCER_COUPON" &&
            v.realTIR !== null
        )
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: durationDays(v),
          y: Number(v.realTIR!.toFixed(2)),
          z: 65,
          series: "Con cupón",
        }));

      scatterSeries.push(
        { name: "LECER", color: "var(--ink-muted)", data: lecers, showLabels: true },
        { name: "Boncer Zero", color: ASSET_COLOR.cer, data: zeros, showLabels: true },
        { name: "Con cupón", color: lighter(ASSET_COLOR.cer), data: coupons, showLabels: true }
      );
      lineSeries.push({
        name: "Curva CER",
        color: ASSET_COLOR.cer,
        data: toLineData(analytics.cerRealCurve.points),
      });
    }
  } else if ((family === "TAMAR" || family === "DUAL") && floatingMode === "margin") {
    // TAMAR y duales juntos: el margen los vuelve comparables entre sí.
    xLabel = "Días al vencimiento";
    yLabel = "Margen sobre TAMAR (TNA) %";
    const marginPoints = (types: BondType[], series: string) =>
      valid
        .filter((v) => types.includes(v.bond.type) && analytics.metricsByTicker[v.bond.ticker]?.marketMarginPct != null)
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: v.daysToMaturity,
          y: Number(analytics.metricsByTicker[v.bond.ticker].marketMarginPct!.toFixed(2)),
          z: 70,
          series,
          extra: v.bond.spreadTNA ? `Margen de emisión ${formatPct(v.bond.spreadTNA * 100, 2)}` : undefined,
        }));
    scatterSeries.push(
      { name: "TAMAR", color: ASSET_COLOR.tamar, data: marginPoints(["TAMAR"], "TAMAR"), showLabels: true },
      { name: "Dual CER/TAMAR", color: ASSET_COLOR.dual, data: marginPoints(["DUAL_CER_TAMAR"], "Dual CER/TAMAR"), showLabels: true },
      { name: "Dual TAMAR/DL", color: lighter(ASSET_COLOR.dual), data: marginPoints(["DUAL_TAMAR_DL"], "Dual TAMAR/DL"), showLabels: true }
    );
  } else if (family === "TAMAR") {
    xLabel = "Días al vencimiento";
    yLabel = `${arsLabel} proyectada %`;
    const tamarPts = valid
      .filter((v) => v.bond.type === "TAMAR" && v.impliedTEA !== null)
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: 75,
        series: "TAMAR",
      }));
    const fixedRefPts = valid
      .filter((v) => v.bond.type === "TAMAR")
      .map((v) => {
        const pred = analytics.fixedTeaCurve.predict(v.daysToMaturity);
        if (pred === null || v.daysToMaturity > 320) return null;
        return {
          ticker: "",
          label: "",
          x: v.daysToMaturity,
          y: Number(inArsUnit(pred).toFixed(2)),
          z: 40,
          series: "Curva Fija equiv.",
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);

    scatterSeries.push(
      { name: "TAMAR", color: ASSET_COLOR.tamar, data: tamarPts, showLabels: true },
      { name: "Tasa Fija (ref.)", color: ASSET_COLOR.fija, data: fixedRefPts }
    );
    lineSeries.push({
      name: "Curva TAMAR",
      color: ASSET_COLOR.tamar,
      data: teaCurveLine(analytics.tamarCurve.points),
    });
  } else if (family === "DUAL") {
    xLabel = "Días al vencimiento";
    yLabel = `${arsLabel} proyectada %`;
    const cerDuals = valid
      .filter((v) => v.bond.type === "DUAL_CER_TAMAR" && v.impliedTEA !== null)
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: 75,
        series: "Dual CER/TAMAR",
      }));
    const dlDuals = valid
      .filter((v) => v.bond.type === "DUAL_TAMAR_DL" && v.impliedTEA !== null)
      .map((v) => ({
        ticker: v.bond.ticker,
        label: v.bond.ticker,
        x: v.daysToMaturity,
        y: Number(inArsUnit(v.impliedTEA!).toFixed(2)),
        z: 75,
        series: "Dual TAMAR/DL",
      }));
    scatterSeries.push(
      { name: "CER / TAMAR", color: ASSET_COLOR.dual, data: cerDuals, showLabels: true },
      { name: "TAMAR / DL", color: lighter(ASSET_COLOR.dual), data: dlDuals, showLabels: true }
    );
    lineSeries.push({
      name: "Curva Dual",
      color: ASSET_COLOR.dual,
      data: teaCurveLine(analytics.dualCurve.points),
    });
  } else if (family === "DL") {
    xLabel = "Días al vencimiento";
    if (dlMode === "vs_fixed") {
      yLabel = "Spread vs Fija (pp)";
      showZeroRef = true;
      const comp = valid
        .filter(
          (v) =>
            v.bond.type === "DOLLAR_LINKED" &&
            analytics.metricsByTicker[v.bond.ticker]?.spreadVsFixedPct != null
        )
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: v.daysToMaturity,
          y: Number(
            analytics.metricsByTicker[v.bond.ticker].spreadVsFixedPct!.toFixed(2)
          ),
          z: 70,
          series: "DL vs Fija",
        }));
      scatterSeries.push({
        name: "Spread vs Tasa Fija",
        color: ASSET_COLOR.linked,
        data: comp,
        showLabels: true,
      });
    } else {
      yLabel = "TIR A3500 %";
      const dlPts = valid
        .filter((v) => v.bond.type === "DOLLAR_LINKED" && v.usdOfficialTIR !== null)
        .map((v) => ({
          ticker: v.bond.ticker,
          label: v.bond.ticker,
          x: v.daysToMaturity,
          y: Number(v.usdOfficialTIR!.toFixed(2)),
          z: 70,
          series: "Dólar Linked",
        }));
      scatterSeries.push({
        name: "Dólar Linked",
        color: ASSET_COLOR.linked,
        data: dlPts,
        showLabels: true,
      });
      lineSeries.push({
        name: "Curva DL",
        color: ASSET_COLOR.linked,
        data: toLineData(analytics.dlCurve.points),
      });
    }
  }

  // Calidad de cotización por ticker (bono o especie) para marcar nodos excluidos.
  const qualityByTicker = new Map<string, BondValuation["quoteQuality"]>();
  for (const v of valuations) {
    qualityByTicker.set(v.bond.ticker, v.quoteQuality);
    qualityByTicker.set(v.quoteTicker, v.quoteQuality);
  }
  for (const series of scatterSeries) {
    series.data = series.data.map((d) => {
      const q = qualityByTicker.get(d.ticker);
      return q ? { ...d, excluded: q.excludedFromCurve, qualityReason: q.reason } : d;
    });
  }

  const xAxis = buildLinearAxis(
    [...scatterSeries, ...lineSeries].flatMap((s) => s.data.map((d) => d.x)),
    { pad: 0.1 }
  );
  const yValues = [...scatterSeries, ...lineSeries].flatMap((l) => l.data.map((d) => d.y));
  const ySpan = yValues.length > 0 ? Math.max(...yValues) - Math.min(...yValues) : 0;
  const yAxis = buildLinearAxis(showZeroRef ? [...yValues, 0] : yValues, { pad: Math.max(0.1, ySpan * 0.08) });
  const toPx = (v: number, [lo, hi]: [number, number], size: number) => ((v - lo) / (hi - lo)) * size;
  const labelKey = (seriesName: string, d: ScatterDatum) => `${seriesName}|${d.ticker}`;
  const plot = { width: size.width - FRAME_PX.width, height: size.height - FRAME_PX.height };
  const labelSides = placeLabels(
    scatterSeries.flatMap((l) =>
      l.data.map((d) => ({
        z: d.z,
        key: labelKey(l.name, d),
        label: l.showLabels ? d.label : "",
        x: toPx(d.x, xAxis.domain, plot.width),
        y: plot.height - toPx(d.y, yAxis.domain, plot.height),
      }))
    )
      // Los más operados eligen primero: si alguna etiqueta no entra, que no sea la suya.
      .sort((a, b) => b.z - a.z),
    plot
  );
  const hasPoints = scatterSeries.some((s) => s.data.length > 0);
  if (!hasPoints) {
    return (
      <div className="flex h-[18.125rem] items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-xs text-[var(--ink-muted)]">
        Esperando cotizaciones en vivo para graficar la curva…
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="h-[18.125rem] w-full">
        <ResponsiveContainer width="100%" height="100%" onResize={(width, height) => setSize({ width, height })}>
          <ScatterChart margin={{ top: 18, right: 18, bottom: 12, left: 2 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
            <XAxis
              type="number"
              dataKey="x"
              name={xLabel}
              tickFormatter={(v: number) => `${formatNumberAR(v, xAxis.decimals)}${xUnit}`}
              domain={xAxis.domain}
              ticks={xAxis.ticks}
              tick={{ fontSize: "0.6875rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
            />
            <YAxis
              type="number"
              dataKey="y"
              name={yLabel}
              tickFormatter={yFormatter}
              domain={yAxis.domain}
              ticks={yAxis.ticks}
              tick={{ fontSize: "0.6875rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={false}
            />
            <ZAxis type="number" dataKey="z" range={[36, 260]} />
            {showZeroRef && <ReferenceLine y={0} stroke="var(--ink-muted)" strokeDasharray="3 3" />}
            <Tooltip
              cursor={{ strokeDasharray: "3 3", stroke: "var(--ink-muted)" }}
              content={({ active, payload }) => {
                if (!active || !payload || payload.length === 0) return null;
                const d = payload[0].payload as ScatterDatum | undefined;
                if (!d || d.series === "curve") return null;
                return (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono font-bold text-[var(--ink-primary)]">
                        {d.ticker || d.label || d.series}
                      </span>
                      <span className="text-[0.625rem] font-medium text-[var(--ink-muted)]">
                        {d.series}
                      </span>
                    </div>
                    <div className="mt-1 space-y-0.5 font-mono tabular-nums text-[var(--ink-secondary)]">
                      <div>
                        {xLabel}: <strong>{xFormatter(d.x)}</strong>
                      </div>
                      <div>
                        {yLabel}: <strong>{formatPct(d.y, 2)}</strong>
                      </div>
                      {d.extra && <div className="max-w-[16.25rem] text-[0.625rem] text-[var(--ink-muted)]">{d.extra}</div>}
                      {d.qualityReason && (
                        <div
                          className={`text-[0.625rem] ${d.excluded ? "text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"}`}
                        >
                          {d.excluded ? "Fuera de la curva: " : ""}
                          {d.qualityReason}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }}
            />

            {lineSeries.map((ls) =>
              ls.data.length > 1 ? (
                <Scatter
                  key={ls.name}
                  name={ls.name}
                  data={ls.data}
                  line={
                    ls.solid
                      ? { stroke: ls.color, strokeWidth: 1.75 }
                      : { stroke: ls.color, strokeDasharray: "4 3", strokeWidth: 1.5 }
                  }
                  shape={renderNoDot}
                  legendType="none"
                  tooltipType="none"
                  isAnimationActive={false}
                />
              ) : null
            )}

            {scatterSeries.map((s) => (
              <Scatter
                key={s.name}
                name={s.name}
                data={s.data}
                fill={s.color}
                fillOpacity={0.86}
                shape={renderQualityDot}
                isAnimationActive={false}
                className="cursor-pointer"
                onClick={(entry) => {
                  const raw = entry as { payload?: ScatterDatum; ticker?: string };
                  const tk = raw?.payload?.ticker ?? raw?.ticker;
                  if (tk) onSelectBond(tk);
                }}
              >
                {s.showLabels &&
                  LABEL_SIDES.map((side) => (
                    <LabelList
                      key={side}
                      valueAccessor={(entry) => {
                        const d = entry.payload as ScatterDatum | undefined;
                        return d && labelSides.get(labelKey(s.name, d)) === side ? d.label : "";
                      }}
                      position={side}
                      offset={6}
                      style={{
                        fontSize: "0.625rem",
                        fontWeight: 600,
                        fill: "var(--ink-secondary)",
                        fontFamily: "var(--font-mono)",
                      }}
                    />
                  ))}
              </Scatter>
            ))}
          </ScatterChart>
        </ResponsiveContainer>
      </div>

      {/* Leyenda limpia */}
      <div className="flex flex-wrap items-center justify-center gap-4 text-[0.6875rem] text-[var(--ink-muted)]">
        {scatterSeries.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            {s.name}
          </span>
        ))}
        {lineSeries.some((l) => l.data.length > 1) && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-[var(--ink-muted)]" />
            Curva ajustada
          </span>
        )}
        {spliceLegend && (
          <span
            className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]"
            title="Tramo sólido: curva LECAP/BONCAP líquida. Tramo punteado: extrapolación con TAMAR forward + prima, continua en el factor de descuento."
          >
            <span className="h-0.5 w-3 bg-[var(--brand-accent)]" />
            <span className="h-0.5 w-3 border-t-2 border-dashed border-[var(--brand-accent)]" />
            {spliceLegend}
          </span>
        )}
      </div>
      {nsTransparency && <ModelTransparencyStrip transparency={nsTransparency} />}
    </div>
  );
}

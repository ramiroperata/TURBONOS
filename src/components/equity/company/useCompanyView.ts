"use client";

import { useMemo } from "react";
import { buildCapitalStructure, buildUsCapitalStructure, type CapitalStructure } from "@/engine/equity/capitalStructure";
import type { CompanyAccounts, ShareCount } from "@/engine/equity/fundamentals";
import { stockListing } from "@/lib/equity/catalog";
import { sharesFactor } from "@/lib/equity/cedears";
import { insiderCodeOf, isCovered as hasValuation, issuerOf, usCompanyOf } from "@/lib/equity/companies";
import type { CompanyData } from "@/lib/equity/companyData";
import { localShareCounts, usShareCounts } from "@/lib/equity/shareCounts";
import { useCompanyData, type Loaded } from "@/lib/equity/useCompany";
import type { EquityList, EquityRow } from "@/types/equity";
import type { EquityModel } from "@/types/equityData";
import type { CompanyBonds } from "./companyParts";

/** Lo que la ficha sabe de la empresa detrás del papel. */
export interface CompanyView {
  company: Loaded<CompanyData>;
  /** null: todavía no llegaron los balances, o la acción no está cubierta. */
  structure: CapitalStructure | null;
  /** Los balances, de la CNV o de la SEC. */
  accounts: CompanyAccounts | null;
  /** Las acciones de cada balance, en acciones de hoy. */
  shares: ShareCount[];
  /** El papel tiene balances y cantidad de acciones: se puede valuar. Se sabe antes de que lleguen. */
  isCovered: boolean;
  /** Empresa de afuera, con balances de la SEC o de Yahoo y precio de Nueva York. */
  isUs: boolean;
  /** Hay deuda u ONs para mostrar cuando lleguen los balances. */
  hasDebtCard: boolean;
  model: EquityModel;
  bonds: CompanyBonds;
  /** Presenta hechos relevantes en la CNV. */
  hasNews: boolean;
  /** Código con que figura en la SEC. null: no presenta. */
  insiderCode: string | null;
}

const DEFAULT_MODEL: EquityModel = "no_financiera";

export function useCompanyView({
  list,
  symbol,
  row,
  priceUsd,
  ccl,
  bonds,
  sessionISO,
}: {
  list: EquityList;
  symbol: string;
  row: EquityRow | null;
  /** De la acción en Nueva York, si el papel es un CEDEAR. */
  priceUsd: number | null;
  ccl: number | null;
  bonds: CompanyBonds;
  sessionISO: string;
}): CompanyView {
  const company = useCompanyData(list, symbol);
  const listing = list === "stocks" ? stockListing(symbol) : null;
  const usCompany = usCompanyOf(list, symbol);
  const model = listing?.model ?? usCompany?.model ?? DEFAULT_MODEL;
  const nominalValue = listing?.nominalValue ?? null;
  const isCovered = hasValuation(list, symbol);
  const issuer = issuerOf(list, symbol)?.name ?? null;

  const fundamentals = company.data?.fundamentals ?? null;
  const priceArs = row?.last ?? null;
  const priceISO = row?.priceDate ?? null;
  const us = company.data?.us ?? null;
  const structure = useMemo(() => {
    if (us) return buildUsCapitalStructure(us, { model, priceUsd, splitFactor: us.sharesAsOfISO ? sharesFactor(symbol, us.sharesAsOfISO, sessionISO) : 1 });
    return fundamentals && nominalValue !== null ? buildCapitalStructure(fundamentals, { model, nominalValue }, { priceArs, priceISO, ccl }) : null;
  }, [us, priceUsd, symbol, sessionISO, fundamentals, model, nominalValue, priceArs, priceISO, ccl]);
  const shares = useMemo(
    () => (us ? usShareCounts(us, symbol, sessionISO) : fundamentals ? localShareCounts(fundamentals, nominalValue) : []),
    [us, fundamentals, symbol, sessionISO, nominalValue]
  );
  const own = useMemo<CompanyBonds>(() => ({ ...bonds, rows: issuer ? bonds.rows.filter((r) => r.item.issuer === issuer) : [] }), [bonds, issuer]);

  const hasDebtCard = issuer !== null && model !== "mercado" && (model !== "banco" || own.rows.length > 0);
  return {
    company,
    structure,
    accounts: fundamentals ?? us,
    shares,
    isCovered,
    isUs: usCompany !== null,
    hasDebtCard,
    model,
    bonds: own,
    hasNews: list === "stocks" && listing?.cuit != null,
    insiderCode: insiderCodeOf(list, symbol),
  };
}

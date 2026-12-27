"use client";

import { useMemo } from "react";
import { buildCapitalStructure, type CapitalStructure } from "@/engine/equity/capitalStructure";
import { stockListing } from "@/lib/equity/catalog";
import { insiderCodeOf, isCoveredStock, issuerOf } from "@/lib/equity/companies";
import type { CompanyData } from "@/lib/equity/companyData";
import { useCompanyData, useCompanyEvents, useCompanyInsiders, type Loaded } from "@/lib/equity/useCompany";
import type { CompanyEventsResponse, EquityList, EquityRow } from "@/types/equity";
import type { EquityModel } from "@/types/equityData";
import type { InsidersApiResponse } from "@/types/insiders";
import type { CompanyBonds } from "./companyParts";

/** Lo que la ficha sabe de la empresa detrás del papel. */
export interface CompanyView {
  company: Loaded<CompanyData>;
  /** null: todavía no llegaron los balances, o la acción no está cubierta. */
  structure: CapitalStructure | null;
  /** La acción tiene balances y cantidad de acciones: se puede valuar. Se sabe antes de que lleguen. */
  isCovered: boolean;
  /** Hay deuda u ONs para mostrar cuando lleguen los balances. */
  hasDebtCard: boolean;
  model: EquityModel;
  bonds: CompanyBonds;
  events: Loaded<CompanyEventsResponse>;
  insiders: Loaded<InsidersApiResponse>;
  /** Código con que figura en la SEC. null: no presenta. */
  insiderCode: string | null;
  sections: Array<{ id: string; label: string }>;
}

const DEFAULT_MODEL: EquityModel = "no_financiera";

export function useCompanyView({ list, symbol, row, ccl, bonds }: { list: EquityList; symbol: string; row: EquityRow | null; ccl: number | null; bonds: CompanyBonds }): CompanyView {
  const company = useCompanyData(list, symbol);
  const events = useCompanyEvents(list, symbol);
  const insiders = useCompanyInsiders(list, symbol);
  const listing = list === "stocks" ? stockListing(symbol) : null;
  const model = listing?.model ?? DEFAULT_MODEL;
  const nominalValue = listing?.nominalValue ?? null;
  const isCovered = isCoveredStock(list, symbol);
  const insiderCode = insiderCodeOf(list, symbol);
  const issuer = issuerOf(list, symbol)?.name ?? null;

  const fundamentals = company.data?.fundamentals ?? null;
  const priceArs = row?.last ?? null;
  const priceISO = row?.priceDate ?? null;
  const structure = useMemo(
    () => (fundamentals && nominalValue !== null ? buildCapitalStructure(fundamentals, { model, nominalValue }, { priceArs, priceISO, ccl }) : null),
    [fundamentals, model, nominalValue, priceArs, priceISO, ccl]
  );
  const own = useMemo<CompanyBonds>(() => ({ ...bonds, rows: issuer ? bonds.rows.filter((r) => r.item.issuer === issuer) : [] }), [bonds, issuer]);

  const hasDebtCard = issuer !== null && model !== "mercado" && (model !== "banco" || own.rows.length > 0);
  const hasFailed = company.status === "error" && !company.data;
  const sections = [
    { id: "ficha-retornos", label: "Mercado", show: true },
    { id: model === "no_financiera" || model === "inmobiliaria" ? "ficha-valor" : "ficha-multiplos", label: "Valuación", show: isCovered },
    { id: "ficha-resultados", label: "Resultados", show: isCovered && !hasFailed },
    { id: "ficha-banco", label: "Mora", show: company.data?.bank != null },
    { id: "ficha-deuda", label: own.rows.length > 0 ? "Deuda y ONs" : "Deuda", show: hasDebtCard && !hasFailed },
    { id: "ficha-novedades", label: "Novedades", show: list === "stocks" && listing?.cuit != null },
    { id: "ficha-insiders", label: "Insiders", show: insiderCode !== null },
  ].filter((s) => s.show);
  return { company, structure, isCovered, hasDebtCard, model, bonds: own, events, insiders, insiderCode, sections };
}

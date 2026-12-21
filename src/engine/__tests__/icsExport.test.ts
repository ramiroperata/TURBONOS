import { describe, expect, it } from "vitest";
import {
  buildPortfolioCashflowIcs,
  cashflowEventUid,
  escapeIcsText,
  foldIcsLine,
  nextIsoDay,
} from "@/lib/icsExport";
import type { PortfolioCashflowEvent } from "@/types/turbonos";

const GENERATED = new Date("2026-12-21T15:00:00Z");

function evt(p: Partial<PortfolioCashflowEvent> = {}): PortfolioCashflowEvent {
  return {
    ticker: "AL30",
    bondName: "Bonar 2030 Ley Arg; step-up, USD",
    family: "Soberanos",
    paymentDate: "2027-01-11",
    contractualDate: "2027-01-09",
    recordDate: "2027-01-08",
    currency: "USD",
    eligibleNominals: 10_000,
    interestAmount: 24,
    amortizationAmount: 800,
    totalAmount: 824,
    status: "CONTRACTUAL",
    isProjected: false,
    ...p,
  };
}

const octets = (s: string) => new TextEncoder().encode(s).length;

/** Despliega las líneas plegadas (RFC 5545 §3.1). */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split("\r\n").filter(Boolean);
}

describe("buildPortfolioCashflowIcs", () => {
  const ics = buildPortfolioCashflowIcs([evt()], { generatedAt: GENERATED });

  it("arma un VCALENDAR válido con CRLF y encabezados obligatorios", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    // Ningún salto de línea suelto (todo LF va precedido de CR)
    expect(/[^\r]\n/.test(ics)).toBe(false);
    const lines = unfold(ics);
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("PRODID:-//TURBONOS//Calendario de Cobros//ES");
    expect(lines).toContain("CALSCALE:GREGORIAN");
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines.filter((l) => l === "END:VEVENT")).toHaveLength(1);
    expect(lines).toContain("DTSTAMP:20261221T150000Z");
  });

  it("eventos de día completo con DTEND al día siguiente", () => {
    const lines = unfold(ics);
    expect(lines).toContain("DTSTART;VALUE=DATE:20270111");
    expect(lines).toContain("DTEND;VALUE=DATE:20270112");
    expect(nextIsoDay("2032-12-31")).toBe("2033-01-01");
    expect(nextIsoDay("2028-02-28")).toBe("2028-02-29");
  });

  it("UID determinístico por ticker y fecha de pago", () => {
    expect(unfold(ics)).toContain("UID:turbonos-cf-AL30-2027-01-11@turbonos");
    expect(cashflowEventUid(evt())).toBe("turbonos-cf-AL30-2027-01-11@turbonos");
    const other = buildPortfolioCashflowIcs([evt()], { generatedAt: new Date("2027-03-01T00:00:00Z") });
    const uid = (s: string) => unfold(s).filter((l) => l.startsWith("UID:"));
    expect(uid(other)).toEqual(uid(ics));
  });

  it("escapa coma, punto y coma, barra invertida y saltos de línea", () => {
    expect(escapeIcsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
    const desc = unfold(ics).find((l) => l.startsWith("DESCRIPTION:"));
    expect(desc).toContain("Bonar 2030 Ley Arg\\; step-up\\, USD");
    expect(desc).toContain("\\n");
    expect(desc).toContain("Renta: US$24\\,00");
  });

  it("pliega toda línea a ≤ 75 octetos sin romper caracteres multibyte", () => {
    for (const physical of ics.split("\r\n")) {
      expect(octets(physical)).toBeLessThanOrEqual(75);
    }
    const long = `DESCRIPTION:${"ñ".repeat(80)}`;
    const folded = foldIcsLine(long);
    expect(folded).toContain("\r\n ");
    for (const part of folded.split("\r\n")) expect(octets(part)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(long);
    expect(foldIcsLine("SUMMARY:corto")).toBe("SUMMARY:corto");
  });

  it("los avisos de corte de cupón son opcionales", () => {
    const withReminders = buildPortfolioCashflowIcs([evt()], {
      generatedAt: GENERATED,
      includeRecordDateReminders: true,
    });
    const lines = unfold(withReminders);
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(lines).toContain("SUMMARY:Corte de cupón AL30");
    expect(lines).toContain("DTSTART;VALUE=DATE:20270108");
    expect(lines).toContain("DTEND;VALUE=DATE:20270109");
    expect(unfold(ics)).not.toContain("SUMMARY:Corte de cupón AL30");
  });

  it("aclara cuando el monto es proyectado por escenario", () => {
    const cer = buildPortfolioCashflowIcs(
      [evt({ ticker: "TX28", currency: "ARS", isProjected: true, status: "PROJECTED" })],
      { generatedAt: GENERATED }
    );
    const desc = unfold(cer).find((l) => l.startsWith("DESCRIPTION:")) ?? "";
    expect(desc).toContain("Monto proyectado según el escenario");
    expect(desc).toContain("pesos (ARS)");
    expect(unfold(ics).find((l) => l.startsWith("DESCRIPTION:"))).not.toContain("proyectado");
  });
});

import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import assetInfoData from "@/data/portfolio/asset_info.json";
import { groupOf, linksBetween, OWNERSHIP_AS_OF, OWNERSHIP_GROUPS, OWNERSHIP_LINKS } from "@/lib/portfolio/ownership";

const names = new Set([
  ...corporateData.bonds.map((b) => b.issuer),
  ...Object.values(assetInfoData.stocks).map((a) => a.name),
  ...Object.values(assetInfoData.cedears).map((a) => a.name),
]);

describe("grupos económicos", () => {
  it("nombra a cada empresa como la app: si no, el papel no se suma a su grupo", () => {
    for (const c of OWNERSHIP_GROUPS.flatMap((g) => g.companies)) expect(names, c.company).toContain(c.company);
    for (const l of OWNERSHIP_LINKS) {
      expect(names, l.owner).toContain(l.owner);
      expect(names, l.company).toContain(l.company);
    }
  });

  it("pone cada empresa en un solo grupo, y ninguno de una sola", () => {
    const all = OWNERSHIP_GROUPS.flatMap((g) => g.companies.map((c) => c.company));
    expect(new Set(all).size).toBe(all.length);
    for (const g of OWNERSHIP_GROUPS) expect(g.companies.length, g.name).toBeGreaterThan(1);
  });

  it("cada vínculo lleva fuente, enlace y fecha", () => {
    for (const c of [...OWNERSHIP_GROUPS.flatMap((g) => g.companies), ...OWNERSHIP_LINKS]) {
      expect(c.source.length).toBeGreaterThan(5);
      expect(c.url).toMatch(/^https:\/\//);
      expect(c.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(c.asOf <= OWNERSHIP_AS_OF).toBe(true);
    }
  });

  it("una participación sin control no une", () => {
    for (const l of OWNERSHIP_LINKS) expect(groupOf(l.owner) === null || groupOf(l.owner) !== groupOf(l.company), l.company).toBe(true);
    expect(linksBetween(new Set(["Pampa Energía", "Transener"]))).toHaveLength(1);
    expect(linksBetween(new Set(["Pampa Energía"]))).toEqual([]);
  });
});

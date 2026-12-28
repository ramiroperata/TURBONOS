import { describe, expect, it } from "vitest";
import { sortRows } from "@/lib/tableSort";

const byId = (rows: Array<{ id: string }>) => rows.map((r) => r.id).join("");

describe("sortRows", () => {
  const rows = [
    { id: "a", yield: 5 as number | null },
    { id: "b", yield: null },
    { id: "c", yield: -2 },
    { id: "d", yield: 9 },
    { id: "e", yield: NaN },
  ];

  it("lo que no tiene dato queda último de mayor a menor y de menor a mayor", () => {
    expect(byId(sortRows(rows, (r) => r.yield, true))).toBe("dacbe");
    expect(byId(sortRows(rows, (r) => r.yield, false))).toBe("cadbe");
  });

  it("ordena textos y deja la lista original como estaba", () => {
    expect(byId(sortRows(rows, (r) => r.id, true))).toBe("edcba");
    expect(byId(rows)).toBe("abcde");
  });
});

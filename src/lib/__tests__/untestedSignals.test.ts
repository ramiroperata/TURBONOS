import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StrategySignalsBoard } from "@/components/DecisionPanels";
import type { StrategySignal } from "@/engine/decisionEngine";

const signal = (id: string): StrategySignal => ({
  id,
  name: id,
  family: "Pesos",
  status: "go",
  metric: "",
  trigger: "",
  action: "",
  horizon: "",
  risk: "",
  appliedThresholdLabel: "",
  isCustomThreshold: false,
});
const marks = (html: string) => html.split("data-untested").length - 1;

describe("señales sin prueba histórica en el semáforo", () => {
  const signals = ["legislacion", "carry", "dl"].map(signal);

  it("marca las que no traen prueba y cuenta las que sí", () => {
    const html = renderToStaticMarkup(
      createElement(StrategySignalsBoard, { signals, evidence: { legislacion: createElement("p", null, "prueba") } })
    );
    expect(marks(html)).toBe(2);
    expect(html).toContain("Con prueba histórica: 1 de 3.");
  });

  it("sin ninguna prueba, las marca todas", () => {
    expect(marks(renderToStaticMarkup(createElement(StrategySignalsBoard, { signals })))).toBe(3);
  });
});

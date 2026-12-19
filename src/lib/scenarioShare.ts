import {
  diffGlobalScenarioToOverrides,
  parseGlobalScenario,
  parseOverridesByTicker,
} from "@/lib/storage";
import type {
  DiscountCurveMode,
  GlobalScenarioOverrides,
  OverridesByTicker,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

export interface ScenarioSharePayload {
  v: 1;
  exportedAt?: string;
  global?: GlobalScenarioOverrides;
  overrides?: OverridesByTicker;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  if (typeof atob === "function") {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function buildPayload(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults,
  overridesByTicker: OverridesByTicker,
  defaultMode: DiscountCurveMode = "flat"
): ScenarioSharePayload {
  const globalDelta = diffGlobalScenarioToOverrides(
    globalScenario,
    rem,
    defaultMode
  );
  const cleanOverrides = parseOverridesByTicker(
    JSON.stringify(overridesByTicker)
  );
  const payload: ScenarioSharePayload = {
    v: 1,
    exportedAt: new Date().toISOString(),
  };
  const explicitGlobal: GlobalScenarioOverrides = {
    ...(globalDelta ?? {}),
    discountCurveMode: globalScenario.discountCurveMode ?? defaultMode,
    ...(globalScenario.marketDevalSource
      ? { marketDevalSource: globalScenario.marketDevalSource }
      : {}),
  };
  payload.global = explicitGlobal;
  if (Object.keys(cleanOverrides).length > 0) payload.overrides = cleanOverrides;
  return payload;
}

function parsePayloadObject(
  parsed: unknown,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
):
  | {
      ok: true;
      globalScenario: ScenarioAssumptions;
      overridesByTicker: OverridesByTicker;
    }
  | { ok: false; error: string } {
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "Formato inválido: se esperaba un objeto JSON." };
  }
  const obj = parsed as Partial<ScenarioSharePayload>;
  if (obj.v !== 1) {
    return {
      ok: false,
      error: "Versión de escenario no compatible (se esperaba v: 1).",
    };
  }
  const globalScenario = parseGlobalScenario(
    obj.global ? JSON.stringify(obj.global) : null,
    rem,
    defaultMode
  );
  const overridesByTicker = parseOverridesByTicker(
    obj.overrides ? JSON.stringify(obj.overrides) : null
  );
  return { ok: true, globalScenario, overridesByTicker };
}

export function exportScenarioJson(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults,
  overridesByTicker: OverridesByTicker,
  defaultMode: DiscountCurveMode = "flat"
): string {
  return JSON.stringify(
    buildPayload(globalScenario, rem, overridesByTicker, defaultMode),
    null,
    2
  );
}

export function importScenarioJson(
  rawJson: string,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
):
  | {
      ok: true;
      globalScenario: ScenarioAssumptions;
      overridesByTicker: OverridesByTicker;
    }
  | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return parsePayloadObject(parsed, rem, defaultMode);
  } catch {
    return {
      ok: false,
      error: "No se pudo leer el archivo JSON de escenario.",
    };
  }
}

export function encodeScenarioToUrlParam(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults,
  overridesByTicker: OverridesByTicker,
  defaultMode: DiscountCurveMode = "flat"
): string {
  const payload = buildPayload(globalScenario, rem, overridesByTicker, defaultMode);
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodeScenarioFromUrlParam(
  param: string,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
):
  | {
      ok: true;
      globalScenario: ScenarioAssumptions;
      overridesByTicker: OverridesByTicker;
    }
  | { ok: false; error: string } {
  try {
    if (!param || param.length > 20_000) {
      return { ok: false, error: "Parámetro de escenario vacío o demasiado largo." };
    }
    const bytes = base64UrlToBytes(param.trim());
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as unknown;
    return parsePayloadObject(parsed, rem, defaultMode);
  } catch {
    return {
      ok: false,
      error: "El enlace de escenario no es válido o está corrupto.",
    };
  }
}

/** Cuánto cobra el dueño de un CEDEAR de cada dividendo que paga la empresa de afuera. */

/** Retención de EE.UU. a un inversor de afuera sin convenio. Argentina no tiene uno. */
export const US_WITHHOLDING = 0.3;
/** Comisión de Banco Comafi por acreditar el dividendo, sobre lo que queda después de la retención. */
export const COMAFI_FEE = 0.08;
export const VAT = 0.21;

export interface NetDividend {
  gross: number;
  withholding: number;
  fee: number;
  vat: number;
  net: number;
}

/** De bruto a neto en un programa de Banco Comafi sobre un papel de EE.UU. No descuenta impuestos argentinos. */
export function netCedearDividend(gross: number): NetDividend {
  const withholding = gross * US_WITHHOLDING;
  const fee = (gross - withholding) * COMAFI_FEE;
  const vat = fee * VAT;
  return { gross, withholding, fee, vat, net: gross - withholding - fee - vat };
}

export const COMAFI_NOTE =
  "Cálculo estimado para programas de Banco Comafi (30% retención EE.UU. + 8% comisión sobre neto + IVA). No incluye impuesto argentino sobre dividendos.";
export const OTHER_ISSUER_NOTE = "emisor no Comafi — comisiones a confirmar";

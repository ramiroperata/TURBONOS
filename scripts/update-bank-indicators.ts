/**
 * Renueva la mora y la rentabilidad de los bancos que cotizan con el JSON por banco del BCRA (sale con 7 a 8 semanas
 * de demora). Uso: npm run banks:update [-- --dry-run]
 *
 * El JSON no trae el total del sistema: sale del Informe de Entidades Financieras (PDF, indicadores A11, A14, A16,
 * A17, R1 y RG1) y se carga a mano en `system`. Sin ese mes, la app no compara con el sistema.
 */
import path from "node:path";
import { bankIndicatorsUrl, mergeBankMonths, parseBankIndicators, type BankIndicatorsFile } from "@/lib/equity/bankIndicators";
import { DATA_DIR, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "bank_indicators.json");

/** Un renglón por mes, para que el diff muestre qué cambió. */
function serialize({ _metadata, system, banks }: BankIndicatorsFile): string {
  const rows = (months: BankIndicatorsFile["system"], pad: string) => months.map((m) => `${pad}${JSON.stringify(m)}`).join(",\n");
  const list = Object.entries(banks).map(
    ([ticker, { bcraCode, name, months }]) =>
      `    "${ticker}": {\n      "bcraCode": "${bcraCode}",\n      "name": ${JSON.stringify(name)},\n      "months": [\n${rows(months, "        ")}\n      ]\n    }`
  );
  const metadata = JSON.stringify(_metadata, null, 2).replace(/\n/g, "\n  ");
  return `{\n  "_metadata": ${metadata},\n  "system": [\n${rows(system, "    ")}\n  ],\n  "banks": {\n${list.join(",\n")}\n  }\n}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = readJsonFile(FILE) as BankIndicatorsFile;
  let failed = false;
  for (const [ticker, bank] of Object.entries(file.banks)) {
    try {
      const response = await fetch(bankIndicatorsUrl(bank.bcraCode), { signal: AbortSignal.timeout(45_000) });
      if (!response.ok) throw new Error(`el BCRA respondió ${response.status}`);
      const { months } = parseBankIndicators(await response.json());
      const before = new Map(bank.months.map((m) => [m.month, JSON.stringify(m)]));
      bank.months = mergeBankMonths(bank.months, months);
      const changed = bank.months.filter((m) => before.get(m.month) !== JSON.stringify(m)).map((m) => m.month);
      const latest = bank.months.at(-1)!;
      console.log(`${ticker}: cartera irregular ${latest.irregularPct}% en ${latest.month}${changed.length ? ` · cambió ${changed.join(", ")}` : " · sin cambios"}`);
    } catch (error) {
      failed = true;
      console.error(`${ticker}: ${(error as Error).message}. Queda lo guardado.`);
    }
  }
  const latest = Object.values(file.banks).map((b) => b.months.at(-1)!.month).sort().at(-1)!;
  if (!file.system.some((m) => m.month === latest)) console.log(`Falta el total del sistema de ${latest}: cargarlo del informe del BCRA en "system".`);
  if (!failed) file._metadata.asOf = todayBuenosAires();
  if (hasFlag(args, "dry-run")) return;
  writeTextFile(FILE, serialize(file));
  if (failed) process.exitCode = 1;
}

void main();

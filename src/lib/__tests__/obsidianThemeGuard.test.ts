import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const COMPONENTS_DIR = path.resolve(import.meta.dirname, "../../components");

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return /\.(tsx?|css)$/.test(name) ? [full] : [];
  });
}

/** Quita comentarios de bloque y de línea para no contar menciones documentales. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const FORBIDDEN: Array<{ label: string; pattern: RegExp }> = [
  { label: "#0F4C81", pattern: /#0F4C81/gi },
  { label: "bg-white", pattern: /(?<![\w-])bg-white(?![\w-])/g },
  { label: "bg-slate", pattern: /(?<![\w-])bg-slate-/g },
  { label: "bg-gray", pattern: /(?<![\w-])bg-gray-/g },
  { label: "text-slate", pattern: /(?<![\w-])text-slate-/g },
  { label: "border-slate", pattern: /(?<![\w-])border-slate-/g },
];

describe("guardia del tema Obsidiana en src/components", () => {
  const files = listSourceFiles(COMPONENTS_DIR);

  it("encuentra los componentes", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(FORBIDDEN)("0 ocurrencias de $label", ({ pattern }) => {
    const hits = files.flatMap((file) => {
      const matches = stripComments(readFileSync(file, "utf8")).match(pattern) ?? [];
      return matches.length > 0 ? [`${path.relative(COMPONENTS_DIR, file)} (${matches.length})`] : [];
    });
    expect(hits).toEqual([]);
  });
});

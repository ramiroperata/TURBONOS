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
  {
    label: "colores de la paleta de Tailwind (van las variables de globals.css)",
    pattern:
      /(?<![\w-])(?:bg|text|border|ring|outline|divide|fill|stroke|accent|decoration|shadow|from|via|to)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)(?![\w-])/g,
  },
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

it("los gráficos y los motores no fijan colores: van las variables de globals.css", () => {
  const engineDir = path.resolve(import.meta.dirname, "../../engine");
  const hits = [...listSourceFiles(COMPONENTS_DIR), ...listSourceFiles(engineDir)]
    .filter((file) => !file.includes("__tests__") && /["'[_]#[0-9a-f]{6}(?![0-9a-z])/i.test(stripComments(readFileSync(file, "utf8"))))
    .map((file) => path.basename(file));
  expect(hits).toEqual([]);
});

/** Letras en px: no crecen con el tamaño general de la app, que se fija en `html` (globals.css). */
const FIXED_TEXT: Array<{ label: string; pattern: RegExp }> = [
  { label: "text-[…px]", pattern: /(?<![\w-])text-\[[\d.]+px\]/g },
  { label: "fontSize con un número", pattern: /(?<![\w-])fontSize(?:: |=\{)["']?[\d.]+(?:px["']?)?(?=\s*[,}\n])/g },
];

describe("letras en rem en src/components", () => {
  const files = listSourceFiles(COMPONENTS_DIR);

  it("reconoce una letra en px y deja pasar una en rem", () => {
    const [byClass, byStyle] = FIXED_TEXT.map(({ pattern }) => pattern);
    expect('className="sm:text-[13px]"'.match(byClass)).toHaveLength(1);
    expect('className="text-[0.8125rem]"'.match(byClass)).toBeNull();
    expect("tick={{ fontSize: 11, fill }} fontSize={12} style={{ fontSize: \"11px\" }}".match(byStyle)).toHaveLength(3);
    expect('fontSize: "0.6875rem", fontSize="0.75rem" fontSize: 0.6875 * rem, fontSize={0.75 * rem}'.match(byStyle)).toBeNull();
  });

  it.each(FIXED_TEXT)("0 ocurrencias de $label", ({ pattern }) => {
    const hits = files.flatMap((file) => {
      const matches = stripComments(readFileSync(file, "utf8")).match(pattern) ?? [];
      return matches.length > 0 ? [`${path.relative(COMPONENTS_DIR, file)} (${matches.length})`] : [];
    });
    expect(hits).toEqual([]);
  });
});

describe("paneles, ventanas y movimiento en src/components", () => {
  const files = listSourceFiles(COMPONENTS_DIR);
  const filesWith = (pattern: RegExp) =>
    files.filter((file) => pattern.test(stripComments(readFileSync(file, "utf8")))).map((file) => path.relative(COMPONENTS_DIR, file));

  it("toda ventana modal usa Overlay, que encierra el foco y cierra con Escape", () => {
    expect(filesWith(/aria-modal|showModal\(|<dialog/)).toEqual(["Overlay.tsx"]);
  });

  it("los giros y pulsos respetan el movimiento reducido", () => {
    expect(filesWith(/(?<!motion-safe:)animate-(?:spin|pulse|ping|bounce)/)).toEqual([]);
  });
});

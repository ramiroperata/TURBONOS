# TURBONOS

Web app en **Next.js (App Router, TypeScript, Tailwind CSS)** lista para desplegar en Vercel para valuar bonos argentinos (`FIXED`, `CER`, `TAMAR`, `DUAL`, `DOLLAR_LINKED`, `HARD_DOLLAR` y `BOPREAL`) mediante **DCF Nominal** con precios de mercado en vivo, series BCRA v4.0 y escenarios editables.

Ver el plan evolutivo completo en [`ROADMAP.md`](./ROADMAP.md).

## Stack principal

- **Framework:** Next.js 16 (App Router) + React 19 + TypeScript
- **Estilos e iconografía:** Tailwind CSS v4 + `lucide-react`
- **Visualización:** `recharts` (curva macro, comparativa Long/Short y flujos apilados Amortización/Cupón en el Drawer)
- **Fechas y calendario AR:** `date-fns` + `src/lib/calendarAR.ts` (feriados nacionales/bancarios 2022–2030, liquidación T+1, lags de 10d/3d hábiles y ajuste *Following Business Day*)
- **Tests:** `vitest` (suite de regresión financiera calibrada contra IAMC/BYMA)

## Arquitectura

- **Motor DCF 100% en cliente (`src/engine/dcfEngine.ts`):** recálculo en 0 ms con herencia de **3 capas**:
  1. **REM (`src/data/rem_defaults.json`):** ventana móvil de 12 meses anclada con datos vivos de `/api/macro` y fechas de corte independientes por variable.
  2. **Global editable (`src/lib/storage.ts`):** persiste **solo los deltas/overrides** en `localStorage` (`turbonos:v2:global_overrides`) sin congelar nunca CER, TAMAR spot ni A3500.
  3. **Override por ticker (`overridesByTicker`):** ajustes puntuales desde el panel lateral (Drawer), con botón **Limpiar override**.
- **Endpoints livianos cacheados:**
  - `GET /api/prices` (`revalidate = 15`): consulta `https://data912.com/live/arg_bonds` y `arg_notes`, normalizando a `{ source: "data912", updatedAt, quotes }` (incluye `pctChange`, `operationsCount` y protección ante libro cruzado).
  - `GET /api/macro` (`revalidate = 43200`): consulta series históricas y forward en `https://api.bcra.gob.ar/estadisticas/v4.0/monetarias/{30,44,5}`:
    - **CER (30):** mapa `cerByDate` (últimos ~45 días + forward ya publicado hasta el día 15 del mes siguiente) + lag oficial de publicación (~45 días).
    - **TAMAR TNA (44):** histórico diario desde 2026-01-01 para recalcular dinámicamente el promedio aritmético real de todos los TAMAR y Duales.
    - **A3500 (5):** cotización mayorista de referencia con ancla independiente.
- **Catálogo (`src/data/bonds_catalog.json`):** **74 instrumentos** expresados c/100 VNO (`FIXED`, `CER` incluyendo `TX31`/`CUAP`/`DIP0`/`PAP0`, `TAMAR` con `M10Y7` corregido a `+4,00%` + `TMF27`/`M30A7`/`TML27`/`TMF28`/`TMG28`, `DUAL_CER_TAMAR` incluyendo `TXMD9`/`TXMJ0`, `DUAL_TAMAR_DL`, `DOLLAR_LINKED` incluyendo `D30N7`/`TZV28`, `HARD_DOLLAR` y `BOPREAL` Series 1 y 4).
- **Ejecutabilidad y protección de escala:** `Long = VP - Ask`, `Short = Bid - VP`, spread B/A, profundidad y flag `isAnomalousQuote` ante desvíos extremos de feed.

## Desarrollo y verificación

```bash
npm install
npm run dev
```

Tests financieros y validación previa al deploy:

```bash
npm test && npx tsc --noEmit && npm run lint && npm run build
```

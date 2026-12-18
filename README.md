# TURBONOS

Web app en **Next.js (App Router, TypeScript, Tailwind CSS)** lista para desplegar en Vercel para valuar bonos argentinos en pesos (`FIXED`, `CER` y `TAMAR`) mediante **DCF Nominal** con precios de mercado en vivo y escenarios editables.

## Stack principal

- **Framework:** Next.js 16 (App Router) + React 19 + TypeScript
- **Estilos e iconografía:** Tailwind CSS v4 + `lucide-react`
- **Visualización:** `recharts` (curva macro dual, comparativa de Upside % y flujos apilados Amortización/Cupón en el Drawer)
- **Fechas:** `date-fns` (liquidación T+1, días *Actual/365* y segmentación mensual en español)

## Arquitectura

- **Motor DCF 100% en cliente (`src/engine/dcfEngine.ts`):** recálculo en 0 ms con herencia de **3 capas**:
  1. **REM (`src/data/rem_defaults.json`):** sendero mensual inmutable de referencia, anclado en $t=0$ con los datos vivos de `/api/macro`.
  2. **Global editable:** copia modificable persistida en `localStorage`, con atajos de *shift* paralelo (`±0,5%` IPC mensual y `±200 bps` TAMAR) y botón **Restaurar REM**.
  3. **Override por ticker (`overridesByTicker`):** ajustes puntuales persistidos en `localStorage` desde el panel lateral (Drawer), con botón **Limpiar override**.
- **Endpoints livianos cacheados:**
  - `GET /api/prices` (`revalidate = 15`): consulta en paralelo `https://data912.com/live/arg_bonds` y `https://data912.com/live/arg_notes`, normalizando a `{ source: "data912", updatedAt, quotes }`.
  - `GET /api/macro` (`revalidate = 43200`): consulta `https://api.bcra.gob.ar/estadisticas/v4.0/monetarias` para obtener el último **CER** (`idVariable: 30`) y **TAMAR TNA** (`idVariable: 44`), con fallback seguro a `rem_defaults.json`.
- **Catálogo (`src/data/bonds_catalog.json`):** incluye `S31G7`, `T30J7`, `TZX27`, `TX28` y `TMG27` con cotizaciones en vivo desde Data912.
- **Filtro de ejecutabilidad (*Net Edge*):** columna **Spread B/A (%)** y resaltado en verde esmeralda únicamente cuando `VP - Ask > 0`.

## Desarrollo local

```bash
npm install
npm run dev
```

Abrí `http://localhost:3000`.

## Despliegue en Vercel

1. Importá el repositorio `ramiroperata/TURBONOS` en Vercel.
2. No requiere variables de entorno obligatorias para funcionar con Data912 y BCRA v4.0.
3. Verificación previa al deploy:

```bash
npx tsc --noEmit && npm run lint && npm run build
```

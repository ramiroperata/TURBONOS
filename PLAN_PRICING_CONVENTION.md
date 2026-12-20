# TURBONOS — Plan de Convención de Precios (`Mid` / `Ejecutable` / Lado Operativo) y Rail Lateral

## 1. Diagnóstico del problema actual

El selector global `ASK | MID | BID` en la barra superior mezcla **3 decisiones conceptualmente distintas** en un mismo botón:

1. **Contamina las curvas teóricas con la dirección operativa:** cambiar a `BID` arriba ordena el screener por *Short*, pero al mismo tiempo recalibra [`deriveMarketImpliedMacroCurves`](src/engine/curveEngine.ts) y [`buildDiscountTermStructure`](src/engine/curveEngine.ts) sobre puntas `bid`. En bonos con spread ancho (1%–2%), buscar oportunidades de venta mueve la curva teórica, el BEI y la devaluación implícita.
2. **Contradicción directa con los filtros de la tabla:** dejar `ASK` prendido arriba y filtrar `Venta 30` en [`ValuationTable.tsx`](src/components/ValuationTable.tsx) muestra bonos con `Bid > VP`, pero la columna principal sigue mostrando `LONG VS ASK` en negativo.
3. **Ruido y falta de aplicabilidad en el resto de las vistas:**
   - En **Vencimientos**, **Operado** y **Cartera**, el botón global no cambia el análisis principal pero induce a error.
   - En **Estrategias** multi-pata (**Sintéticos**, **Switch**, **Canje C↔D**, **CI vs 24h**), "todo Ask" o "todo Bid" carece de sentido financiero: cada pata cruza su punta real (`Ask` para comprar, `Bid` para vender).

---

## 2. Referencias de la industria

- **Bloomberg (`BVAL` / `BMRK` / `YAS` / `FIW`):** separa estrictamente *Fair Value / Curva* (calibrado sobre **`Mid`** o trades corroborados) de *Punta de ejecución* (donde `Buy` cruza `Ask` y `Sell` cruza `Bid` a nivel de ticket o fila).
- **MarketAxess (`CP+` / `Adaptive Auto-X`) y Tradeweb:** usan un precio compuesto de referencia (`Mid`) para monitoreo y benchmarks, y un criterio explícito **`Ejecutable`** por pata en estrategias combinadas.
- **Koyfin (reglas de diseño DIXI):** la barra superior global debe alojar solo estado que gobierne **toda** la aplicación (título, tema, `T+1`, frescura del feed); los filtros y la dirección de screener viven pegados a la tabla junto al contador de resultados.
- **Plataformas argentinas (`Mercap Abbaco`, `Docta Capital`, `Bonistas`, `PPI`):** las curvas por familia se construyen sobre una referencia estable (`Mid` o `Último`), y el cruce real de puntas aparece al simular una operación concreta.

---

## 3. Arquitectura conceptual objetivo (3 capas independientes)

| Capa | Pregunta que responde | Convención correcta | Dónde vive en la UI |
| :--- | :--- | :--- | :--- |
| **1. Curvas y valuación base** | ¿Dónde está el valor justo del mercado? | Siempre **`Mid`** (fallback `Last` → `Ask` → `Bid`). La curva no salta al cambiar de lado. | Fijo en **`Mid`** en los motores de curva (indicado con subtítulo sutil en `FamilyMonitorView`). |
| **2. Screener DCF (`Todos`)** | ¿Qué oportunidad quiero rankear ahora? | **`Comprar · Ask`** (VP vs `Ask`), **`Teórico · Mid`** (VP vs `Mid`), **`Vender · Bid`** (`Bid` vs VP). | Control segmentado unificado **adentro de [`ValuationTable.tsx`](src/components/ValuationTable.tsx)** + chip `Solo con edge > 0`. |
| **3. Estrategias multi-pata** | ¿Mido rendimiento teórico o ejecutable? | **`Ejecutable`** (`Ask` comprado / `Bid` vendido por pata) vs **`Mid`**. | Preferencia semántica `executionPricingMode` en [`SettingsModal.tsx`](src/components/SettingsModal.tsx) heredada por `Sintéticos` y `Estrategias`. |

> Además, [`dcfEngine.ts`](src/engine/dcfEngine.ts) ya calcula en paralelo `longEdge` (vs `Ask`), `shortEdge` (vs `Bid`), `impliedTeaAsk`, `impliedTeaBid` y `upsidePct`, por lo que desacoplar las 3 capas no requiere reescribir la matemática base.

---

## 4. Plan de implementación (4 fases)

### Fase 1 — Desacoplar curvas del lado operativo
- En [`src/components/TurbonosApp.tsx`](src/components/TurbonosApp.tsx):
  - Fijar `priceMode: "mid"` al calibrar `deriveMarketImpliedMacroCurves`, `buildDiscountTermStructure`, `computeStrategiesAnalytics` y el `marketPrice` base de `valuateCatalog`.
  - Conservar el parámetro `priceMode` en las firmas de los motores para mantener compatibilidad con la suite de tests existente.
  - Garantizar que las curvas implícitas, TIRs de gráficos por familia, BEI, devaluación implícita y spreads vs curva / UST permanezcan estables en `Mid`.

### Fase 2 — Limpiar la barra superior del Rail Lateral y ordenar preferencias
- En [`src/components/TurbonosApp.tsx`](src/components/TurbonosApp.tsx):
  - Quitar `priceModeGroup` (`ASK | MID | BID`) de la barra superior (`49px`) para dejar únicamente: título de vista, selector rápido de tema, `T+1` y feed en vivo (`DATA912`).
- En [`src/lib/storage.ts`](src/lib/storage.ts):
  - Reemplazar `priceMode` por dos preferencias explícitas (con fallback retrocompatible):
    - `screenerSide: "buy" | "mid" | "sell"` (default `"buy"`).
    - `executionPricingMode: "executable" | "mid"` (default `"executable"`).
- En [`src/components/SettingsModal.tsx`](src/components/SettingsModal.tsx):
  - Agregar sección **Convención de precios** aclarando que las curvas se calibran en `Mid` y permitiendo configurar el default global `Ejecutable | Mid` para estrategias multi-pata.

### Fase 3 — Unificar el selector operativo en `ValuationTable` y alinear vistas
- En [`src/components/ValuationTable.tsx`](src/components/ValuationTable.tsx):
  - Unificar el viejo `priceMode` global y los chips `Compra 35 / Venta 30` en un único selector segmentado:
    - **`Comprar · Ask (N)`** → columna `LONG VS ASK`, orden descendente por `longEdgePct` (o `netLongEdgePct` si `Neto costos` está activo).
    - **`Teórico · Mid (74)`** → columna `UPSIDE VS MID`, orden descendente por `upsidePct`.
    - **`Vender · Bid (N)`** → columna `SHORT VS BID`, orden descendente por `shortEdgePct` (o `netRotateEdgePct` con costos).
  - Sumar un chip binario **`Solo con edge > 0`** para filtrar oportunidades ejecutables sin generar estados contradictorios.
- En [`src/components/SyntheticsView.tsx`](src/components/SyntheticsView.tsx) y [`src/components/StrategiesView.tsx`](src/components/StrategiesView.tsx):
  - Heredar `executionPricingMode` (`Ejecutable` vs `Mid`) como valor inicial en `Sintéticos` (conservando el toggle local).
  - Etiquetar explícitamente en `Switch` y `Canje C↔D` que las puntas cruzadas son `Bid salida → Ask entrada`.
- En [`src/components/FamilyMonitorView.tsx`](src/components/FamilyMonitorView.tsx):
  - Agregar una leyenda sutil en las cabeceras de curva (`Curva en Mid · Long vs Ask`).
- En [`src/components/BondDetailDrawer.tsx`](src/components/BondDetailDrawer.tsx):
  - Mantener `Ask`, `Mid` y `Bid` visibles en el encabezado del bono con etiquetas claras (`Entrada Ask` / `Ref. Mid` / `Salida Bid`).

### Fase 4 — Tests y validación visual
- Agregar tests unitarios verificando que cambiar `screenerSide` no altera factores de descuento ni curvas implícitas, y que las métricas `Ask` / `Mid` / `Bid` son consistentes.
- Ejecutar:
  ```bash
  npm test && npx tsc --noEmit && npm run lint && npm run build
  ```
- Validar visualmente en **Rail Lateral (`1280×800`)**:
  - Barra superior limpia sin `ASK | MID | BID`.
  - Alternar `Comprar · Ask`, `Teórico · Mid` y `Vender · Bid` dentro de `ValuationTable`.
  - Verificar estabilidad de curvas en `Soberanos` y `Sintéticos` y herencia de `executionPricingMode` desde `Ajustes`.

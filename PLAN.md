# TURBONOS — Plan y Especificaciones

Web app en Next.js (App Router, TypeScript, Tailwind CSS) lista para desplegar en Vercel llamada **TURBONOS**.

## Objetivo del proyecto
Valuar bonos argentinos en pesos usando **DCF Nominal** (proyección de flujos nominales descontados a hoy) con precios de mercado en vivo y *assumptions* editables por el usuario.

## Arquitectura y requisitos técnicos

1. **Desacoplamiento (Frontend hace el cálculo, Backend solo trae datos):**
   - El motor de cálculo DCF corre 100% en TypeScript en el frontend para que editar cualquier *assumption* recalcule todo en 0 ms.
   - El backend solo expone endpoints livianos cacheados.

2. **API de precios (`/api/prices`):**
   - Consultar en paralelo `https://data912.com/live/arg_bonds` y `https://data912.com/live/arg_notes` con caché de 15 segundos (`revalidate = 15`).
   - Devolver un contrato JSON normalizado para que en el futuro pueda reemplazar Data912 por `pyRofex` sin tocar el frontend:
     ```ts
     {
       source: "data912",
       updatedAt: string,
       quotes: Record<string, { ticker, bid, ask, last, mid }>
     }
     ```

3. **Datos base (`src/data/`):**
   - `rem_defaults.json`: Sendero mensual base del REM (12 meses con inflación mensual esperada y TAMAR TNA esperada) + valores `longTerm` y `defaultDiscountRateTNA`. Este archivo es la referencia inmutable por defecto.
   - `bonds_catalog.json`: Catálogo semilla con 3 bonos de ejemplo para validar (1 `FIXED` tipo LECAP, 1 `CER` tipo Boncer/TZX con `cerBase`, y 1 `TAMAR` con `spreadTNA`) y sus flujos base.

4. **Motor DCF con herencia de 3 capas (`src/engine/dcfEngine.ts`):**
   - **Capa 1 (REM):** Valores por defecto de `rem_defaults.json`.
   - **Capa 2 (Global Editable):** Copia editable del REM que afecta a todos los bonos.
   - **Capa 3 (Override por Ticker):** Diccionario `overridesByTicker` que pisa los *assumptions* únicamente para un bono puntual.
   - Persistir las capas Global y Override en `localStorage`.
   - Proyectar flujos nominales según el tipo (`FIXED`, `CER` acumulando inflación mensual proyectada sobre CER actual, `TAMAR` usando TAMAR proyectada + spread), descontar a fecha de liquidación (T+1) y calcular **Valor Presente**, **Upside %** y **Diferencia en pesos** contra el precio de mercado (`ask` / `mid`).

5. **Interfaz de usuario (UI limpia y operativa):**
   - **Librerías de UI y fechas:** `lucide-react` para iconografía, `recharts` para gráficos interactivos (curva macro, comparativa de Upside % y valuación por bono) y `date-fns` para aritmética y formato de fechas (T+1, segmentos mensuales y plazos).
   - **Panel superior colapsable:** Editor del Escenario Global (grilla mensual de inflación y TAMAR + tasa de descuento general) con botón **"Restaurar REM"**.
   - **Tabla principal:** Ordenada por Upside %, mostrando Ticker, Tipo, Precio de mercado, Valor Presente, Upside % y un badge que indique si usa `REM`, `Global` o `Custom`.
   - **Panel lateral (Drawer):** Al hacer clic en cualquier bono de la tabla, abre un panel con su tabla de flujos proyectados fecha por fecha, controles para editar *assumptions* solo para ese ticker, y botón **"Limpiar override"**.

## Primera tarea
Inicializar el proyecto Next.js en la carpeta raíz (sin crear subcarpetas innecesarias), crear primero los archivos de tipos, el endpoint `/api/prices` con Data912, los JSON semilla, el motor `dcfEngine.ts` y la interfaz completa.

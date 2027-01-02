# TURBONOS — Roadmap Maestro Definitivo

**Visión del producto:** Construir una plataforma de renta fija argentina **nivel mesa institucional**, combinando dos mundos que hoy están separados en el mercado:
1. **Claridad editorial y visual de un monitor de primer nivel** (curvas limpias, breakevens instantáneos, tasas forward entre vencimientos, narrativa automática en lenguaje humano, sensibilidad y calculadora bidireccional por bono).
2. **Potencia analítica y de ejecución propia de TURBONOS** (motor DCF nominal auditable flujo por flujo en 0 ms, sendero macro mes a mes con herencia en 3 capas `REM → Global → Custom`, ejecutabilidad real contra puntas `Bid / Ask` + profundidad + costos, y valuación de opcionalidades embebidas).

---

## Arquitectura de información y principios UX

Para lograr **máximo rigor técnico sin complejidad visual**, toda la app se organiza en 4 niveles de lectura progresiva:

1. **Barra de Pulso Macro y Cambiario (Header + Strip superior):**
   - KPIs vivos con fecha de corte explícita: `MEP`, `CCL`, `Canje %`, `Mayorista A3500`, `Brecha %`, `Caución`, `TAMAR`, `CER`, `T+1` y estado del feed.
   - **Heatmap táctico diario en `pb`** (Soberanos USD + LECAP/BONCAP) con tarjeta lateral contextual al seleccionar cualquier ticker.
2. **Navegación por Vistas (Tabs superiores):**
   - **`Renta fija`** (sub-tabs por familia: `Todos | Soberanos | BOPREAL | Provinciales | LECAP y BONCAP | TAMAR | Duales | CER | Dólar Linked`) — layout limpio de doble panel: **Curva a la izquierda + Tabla nativa a la derecha** + titular automático de 1 línea (*Editorial Analytics*) arriba de cada módulo.
   - **`Estrategias`** — Arbitrajes cross-curva (*Inflación Breakeven*, *Devaluación Implícita*, *Carry Trade en USD MEP*, *Simulador de Switch*).
   - **`Operado`** — Volumen por familia (`Dónde estuvo la plata`), separando explícitamente `AL30` como vehículo cambiario.
   - **`Investigación`** — Backtest, optimización y riesgo de carteras en dólares, con activos de afuera y de TURBONOS.
   - **`Acciones`** — Panel líder y general, CEDEARs, `Fundamentales` (los múltiplos de las 23 empresas con balance, una al lado de la otra), dólar implícito por ADR y la sección `Insiders`: compras y ventas de directores, ejecutivos y grandes accionistas de empresas argentinas con ADR o acción en EE.UU. (Form 4 de la SEC).
3. **Panel Macro Colapsable (Capa 2 Global):** modo rápido (`Manual / REM` + presets de mesa) y modo expandido (grilla 12m + LP + selector de curva de descuento).
4. **Vista / Drawer de Detalle de Bono (Capa 3 + Calculadora):** profundidad completa por especie sin ensuciar la tabla principal.

> **Nota de arquitectura de datos:** Las **Fases 1 a 5** operan **100% serverless sin base de datos** usando Data912 + API BCRA v4.0 (incluyendo sus series históricas de CER, TAMAR y A3500). La **Fase 6** incorpora persistencia liviana diaria (Cron + DB/KV) para desbloquear series históricas de precios/volúmenes BYMA (`Contra su curva`, percentil 1A, VaR 95%, volumen `× normal` y licitaciones).

---

## Fase 1 — Cimientos de Precisión Matemática, Catálogo Real y Datos Vivos BCRA (*Zero-Bug Core*)

**Objetivo:** Eliminar todos los desvíos numéricos, rezagos mal modelados y bugs de datos/caché, y blindar el motor con tests verificados al centavo contra IAMC/BYMA.

- **1.1. Corrección y ampliación del catálogo (`src/data/bonds_catalog.json`):**
  - Corregir `M10Y7`: margen oficial `+4,00%` (`spreadTNA: 0.04`).
  - Sumar especies soberanas/BCRA líquidas faltantes (55 → 74 bonos en Fase 1):
    - TAMAR: `TMF27` (+6,50%), `M30A7` (+2,50%), `TML27` (+5,40%), `TMF28` (+6,50%), `TMG28` (+6,90%).
    - Duales: `TXMD9`, `TXMJ0`.
    - CER: `TX31`, `CUAP`, `DIP0`, `PAP0`.
    - Dólar Linked: `D30N7`, `TZV28`.
    - BOPREAL: `BPOA7`, `BPOB7`, `BPOC7`, `BPOD7`, `BPOA8`, `BPOB8`.
  - Soportar `usdInterest` + `usdAmortization` en Dollar-Linked y `embeddedPut` para `TY30P` (30/05/2027) y `BPOA8` (30/04/2028).
- **1.2. Calendario bursátil argentino (`src/lib/calendarAR.ts`):**
  - Tabla oficial de feriados nacionales y bancarios/BYMA (2022–2030, extensible).
  - `addArgBusinessDays`, `subArgBusinessDays`, `countArgBusinessDays` y ajuste *Following Business Day* para pagos en fin de semana/feriado.
  - Aplicación exacta en T+1, lag 10d hábiles (CER/TAMAR), lag 3d hábiles (A3500) y cálculo de `futureBdays`.
- **1.3. Integración histórica y forward con BCRA v4.0 (`src/app/api/macro/route.ts`):**
  - Serie diaria de CER (`/monetarias/30?desde=...&hasta=...`): mapa `cerByDate` con últimos ~45 días + forward oficial publicado hasta el día 15 del mes siguiente (corrige doble conteo).
  - Lag real del CER (~45 días): regla oficial BCRA (del 16 del mes `t` al 15 del mes `t+1` corre el IPC del mes `t-1`).
  - TAMAR histórica viva (`/monetarias/44?desde=2026-01-01&hasta=...`): recálculo dinámico del promedio aritmético real para todos los TAMAR y Duales.
  - Fechas ancla independientes: `cerAsOfDate`, `tamarAsOfDate`, `fxA3500AsOfDate`.
- **1.4. Higiene de estado y feeds:**
  - `src/lib/storage.ts` persiste **solo deltas/overrides** del Escenario Global sin congelar datos spot (`t=0`).
  - Ventana móvil automática de 12 meses para el sendero REM (sin strings hardcodeados como `"dic-27"`).
  - Ordenamiento correcto en modo `MID` y *sanity check* de escala (`isAnomalousQuote`) y libro cruzado en `/api/prices`.
- **1.5. Suite de tests de regresión financiera (`vitest`):**
  - Benchmarks calibrados IAMC/BYMA (`AL30D`, `BPOA7/B7/A8/B8`, `X29E7`, `DICP`, `TZXM7`, `M10Y7`, `TMF27`, `TML27`, `TMG27`, `TXMD9`, `TXMJ0`), storage por deltas e integridad de los 74 bonos.

**Definición de terminado:** 0 desvíos > 2 bps contra IAMC/BYMA en flujos conocidos y 100% de tests en verde.

---

## Fase 2 — Métricas Institucionales, Curvas de Rendimiento y Renta Fija por Familia (*El idioma de la mesa*)

**Objetivo:** Transformar la interfaz en un monitor profesional por curva con métricas nativas, titulares editoriales automáticos y lectura inmediata de valor relativo.

- **2.1. Métricas nativas de riesgo y rendimiento (`src/engine/dcfEngine.ts`):**
  - Riesgo: *Macaulay Duration*, **Modified Duration (MD)**, **Convexidad** y **DV01**.
  - Rendimientos nativos por familia (`Ask`, `Mid`, `Bid` y `Last`):
    - `FIXED`: **TEM**, TNA (`ACT/365`), TEA y **tasa forward `entre vtos`**.
    - `CER`: **TIR Real (`CER + X%`)**, **tasa real forward `entre vtos`**, **Valor Técnico (VT)** y **Paridad %**.
    - `DOLLAR_LINKED`: **TIR sobre A3500 (`en dólares`)** y **Paridad %**.
    - `HARD_DOLLAR` & `BOPREAL`: **TIR TEA `ACT/365`** (estándar IAMC/BYMA) + **TIR S.A. 30/360** (estándar Bloomberg/NY), **Paridad %**, **Interés Corrido**, **Precio Clean**, **Current Yield** y **Spread de Legislación (`AL vs GD`)**.
  - Ranking normalizado por riesgo: **Edge en `pb` de TIR**, **Edge / MD** y spread **`Contra su curva` (pb)**.
- **2.2. Header Macro + Puente Cambiario en Vivo:**
  - Calcular en vivo desde Data912 (`AL30`/`AL30D`/`AL30C` y `GD30`/`GD30D`/`GD30C`): **MEP**, **CCL**, **Canje (%)** y **Brecha vs A3500 (%)**.
  - Heatmap táctico superior de variación diaria (`pb` / `%`) para Soberanos y LECAP/BONCAP con tarjeta resumen al clic.
- **2.3. Vistas de Renta Fija por Familia (`Curva izquierda | Tabla nativa derecha` + Titular automático):**
  - **Soberanos:** toggle `MEP | Cable`, scatter de burbujas ponderadas por volumen (`Ley ARG | Ley NY | Bopreal`), 6 KPIs (`TIR Mediana`, `Duration Mediana`, `Paridad Mediana`, `Operado Hoy`, `TIR Tramo Corto` vs `TIR Tramo Largo`) y `Más se movieron hoy`.
  - **BOPREAL:** curva comparada contra Tesoro Ley Argentina.
  - **Provinciales:** suma de provinciales líquidos (`BA37D`, `BB37D`, `PBA28`, `CO35`, `PBA27`, `BDC28/33/36`, `CO32`, etc.) ordenados por volumen operado.
  - **LECAP y BONCAP:** curva `TEM vs días` + marcadores `TAMAR`/`Caución` + **Matriz triangular heatmap `Tasa entre vencimientos`**.
  - **CER:** toggle `curva | contra la fija`, selector `Manual | REM`, curva `TIR real vs días` + tabla **`Si se mueve la tasa`** (`duration | −100 pb | −50 pb | +50 pb | +100 pb`).
  - **TAMAR y Duales:** gráfico con flechas verticales `vs Tasa Fija`, columna `empate` y en Duales **`paga por TAMAR salvo que...`**.
  - **Dólar Linked:** gráfico `DL vs Tasa Fija`, columna `empate`, `en dólares` y `paridad`.
  - **Favoritos (watchlist)** + filtros de liquidez mínima y spread máximo.

---

## Fase 3 — Vista y Calculadora Profesional por Bono (*Profundidad Analítica + Pedagogía Operativa*)

**Objetivo:** Elevar `BondDetailDrawer.tsx` (con modo expandible `/bono/[ticker]`) a una calculadora completa sobre posición real.

- **3.1. Franja de Diagnóstico Inmediato:** Payback inmediato, mini-gráfico visual de Payback de flujos (recupero vs ganancia neta post-payback) y puntas ejecutables Bid/Ask.
- **3.2. Calculadora Bidireccional sobre Nominales:** `Bono | Especie (ARS/MEP/CCL) | Precio ⇄ TIR % | Nominal`, más tira técnica (`Paridad | Dur. Mac. | Dur. Mod. | DV01 | IC`, toggle IAMC TEA / Bloomberg S.A.).
- **3.3. Módulo de Sensibilidad y Convexidad:** toggle `si cambia la tasa | si cambia el precio` (paso editable `pb`), gráfico dual precio DCF vs recta lineal de duration y tabla de P&L real sobre nominales.
- **3.4. Riesgo de Reinversión y Simulador de Salida (*Horizon Return*):** tabla `Según lo que hagas con lo cobrado` (*Realized Compound Yield*) y simulador `Si llega a un precio en N días` desglosando precio + cobros del plazo.
- **3.5. Overrides Capa 3 + Flujos Proyectados** auditables fecha por fecha.

---

## Fase 4 — Curva de Descuento No Plana, Consistencia Macro y Estrategias Cross-Curva

**Objetivo:** Reemplazar la tasa flat y unificar en **`Estrategias`** los arbitrajes centrales de Argentina.

- **4.1. Motor de Estructura Temporal de Tasas (`src/engine/curveEngine.ts`):**
  - **Modo Curva de Mercado (*Relative Value*):** deriva `r_ARS(t)` desde LECAP/BONCAP + empalme forward (`TAMAR_forward + prima`); en USD curva **Ley NY + Spread Ley ARG**.
  - **Modo Tasa Objetivo (*Absolute Value*):** tasa nominal o **tasa real objetivo** vinculada por **Ecuación de Fisher**.
- **4.2. Sendero de Brecha / MEP proyectado + Presets de Mesa:** *REM Base*, *Desinflación Rápida*, *Rebrote Inflacionario*, *Salto Cambiario*, *Compresión Riesgo País (EMBI 400 pb)* + exportar/importar JSON y compartir por URL.
- **4.3. Pestaña `Estrategias`:** Inflación Breakeven (BEI) por plazo, Devaluación Implícita vs A3500 y **Carry Trade (`Dólar de equilibrio`)** con toggle `Mayorista | MEP | CCL` y TIR proyectada en USD MEP.

---

## Fase 5 — Opcionalidad Real, Realismo de Ejecución BYMA, Vencimientos y Flujo

**Objetivo:** Valuar correctamente opcionalidades embebidas, incorporar costos/fricciones reales y sumar vistas macro-fiscales y de flujo.

- **5.1. Pricing de Opciones Embebidas:**
  - Duales (`TXMJ8`, `TXMD8`, `TXMJ9`, `TXMD9`, `TXMJ0`, `TMVE8`): Valor Intrínseco + Valor Tiempo (Margrabe / *quasi-Monte Carlo* con volatilidades/correlaciones editables) + Delta por pata.
  - `TY30P` y `BPOA8`: análisis **YTM vs YTP (*Yield to Put*) vs YTW (*Yield to Worst*)**.
- **5.2. Realismo Operativo BYMA y Simulador de *Switch*:** costos transaccionales configurables (2 / 10 / 25 pb + derechos BYMA), distinción **Vender/Rotar (@ Bid)** vs **Short/Préstamo** (con costo de *borrow*) y simulador `Vendo A al Bid → Compro B al Ask` con pickup neto y ticket máximo ejecutable.
- **5.3. Vencimientos:** barras apiladas `Pagos por año` (2026–2046) Capital vs Renta filtrable por Ley ARG/NY. Tuvo vista propia; desde diciembre de 2026 está en Macro (Reservas, y Fiscal y deuda en pesos) y los pagos día por día, en Calendario.
- **5.4. Vista `Operado`:** volumen por familia separando explícitamente `AL30`.

---

## Fase 6 — Ecosistema Pro: Series Históricas, Licitaciones, Cartera, ONs/ROFEX y `pyRofex`

**Objetivo:** Incorporar persistencia diaria liviana (Vercel Cron + DB/KV) para inteligencia histórica y cobertura integral del mercado argentino.

- **6.1. Ingesta diaria y analítica histórica:** sparklines reales, histórico `1M | 3M | 6M | 1A` (`TIR/TEM` y `Contra su curva`), percentil 1A, VaR 95% vs `GGAL` y volumen relativo `× normal` (vs 20 ruedas).
- **6.2. Módulo `Última licitación` del Tesoro:** adjudicado, *rollover %*, *bid-to-cover*, mix por ajuste y corte `contra el mercado` en `pb`.
- **6.3. Expansión de universo:** Caución bursátil (1d/7d/30d), Riesgo País (EMBI) + curva UST (Spread sobre UST), ONs corporativas (`/live/arg_corp`) y futuros A3 / Matba-ROFEX (sintético vs Dollar-Linked).
- **6.3.b. Análisis crediticio de emisores (en curso):** hecha la ficha del emisor con los balances de la CNV. Medidas las falsas alarmas de las señales de liquidez: ninguna alcanza para una alerta, y la de caja y patrimonio juntos se sacó de la ficha. Falta cruzarlas con los precios y el perfil de vencimientos.
- **6.3.c. Rendimiento de compra de ONs:** hecho. TIR y peor TIR a la punta vendedora con comisión, en MEP y en cable, en la tabla y en el detalle.
- **6.3.d. Apartado de ONs, correcciones de la auditoría:** hecho. Precio único, MEP y cable sin mezclar, apertura en MEP con el canje explicado, vencimiento, filtros, orden por columna y marcas en las tasas fuera de lo común.
- **6.3.e. Indicadores de la ON y de su emisor en la tabla:** hecho. Valor técnico, paridad, current yield, EBITDA, deuda neta, deuda neta / EBITDA, EBITDA / costos financieros y endeudamiento.
- **6.4. Cartera, Exportación y Conector `pyRofex` / Primary:** tenencias por nominales, duration ponderada, calendario personal, exportación CSV/Excel y conector WebSocket con plazos `CI` / `24hs` y profundidad de 5 puntas.
- **6.5. Cartera completa (hecha, falta el archivo real de Cocos):** acciones, CEDEARs, fondos y efectivo además de bonos; importación del CSV de Cocos; rendimiento en cada tipo de cambio, contribución por activo y benchmarks propios; composición por sector, vencimiento y crédito; volatilidad, correlaciones, beta, caída máxima, VaR, sensibilidad al dólar y escenarios. Pendiente: validar el importador con un archivo real, dividendos automáticos de acciones y CEDEARs, y la historia de los papeles que Data912 no tiene.
- **6.6.c. Exposición por emisor y grupo económico (Fase 3 de Cartera, hecha):** ONs, acciones y CEDEARs de las empresas que controla un mismo dueño, sumados, con la fuente de cada vínculo. Los cambios de control se cargan a mano.
- **6.6. Cartera como libro contable, Fase 1 (hecha):** libro de eventos que no se edita, con anulación; caja por cuenta y moneda, cauciones y cobros pendientes; varias carteras y cuentas; guardado en IndexedDB con paso asistido desde la versión anterior; historia sin el tope de 60 series; panel de calidad de los datos; TWR y TIR de los aportes en cinco bases, con descomposición y ratios de riesgo. Fase 2, en curso. Hecho: lectura de CSV y `.xlsx`, plantilla propia, importaciones que se deshacen enteras, conciliación con la tenencia del broker, duration por plazo de la curva, con convexity, puente con Macro para acciones, CEDEARs, fondos y efectivo, compras abiertas por FIFO, objetivos de composición con informe en Excel y PDF, mapa de composición y rendimiento (*squarified treemap*), dispersión riesgo/retorno de las tenencias, y los flujos de los provinciales BA37D y BB37D. Pendiente: validar cada broker con un extracto real y los flujos de otros provinciales (falta leer el documento de emisión de CO32, CO35, SFD34, NDG34, SJO35, BDC33 y BDC36).
- **6.6.b. Cartera, analítica propia (Fase 3, hecha):** hecha la atribución de los bonos en devengado, ajuste, cambio de TIR, tipo de cambio y residuo. Pendiente: cuando haya de 6 a 12 meses de curvas guardadas, abrir el cambio de TIR en curva y spread.
- **6.6.f. A qué dólar está atado cada activo (primera parte, hecha):** corte Dólar en Composición, con oficial, MEP, CCL y los CEDEARs aparte, y las ONs según dónde pagan en su prospecto (64 de 65; Loma Negra Clase 5 no lo aclara). Pendiente: cargar dónde paga cada provincial, y el resultado si se mueve un dólar y los otros no.
- **6.6.e. Probar una operación (primera versión, hecha):** solapa de Cartera que aplica ventas y compras a una copia y compara duration, moneda, cobros, liquidez y costo antes de operar. Pendiente: escenarios, abrirla desde las fichas y pasarla a Operaciones cuando se hace.
- **6.6.f. Motivo de cada operación (primera versión, hecha el 2/1/2027):** por qué, qué haría cambiar de idea y cuándo revisarla, optativos, en el libro de Operaciones y en «Lo que viene». A los tres meses, mirar el contador del libro: si más de la mitad de las compras y ventas tiene motivo, se justifica una vista propia de decisiones.
- **6.6.d. Radar de eventos y radar corporativo (Fase 3 de Cartera, hecha):** en Resumen, «Lo que viene» suma cobros propios, vencimientos, puts, splits, balances próximos, dividendos verificados y fechas del calendario sin LLM (las reglas con umbral se sacaron el 27/12/2026); y «Radar corporativo» cruza automáticamente acciones, CEDEARs y ONs en cartera con próximos balances (CNV y SEC), dividendos locales verificados, hechos relevantes CNV (incluyendo emisores de ONs sin acción listada), filings SEC EDGAR (`8-K` con ítems decodificados, `10-Q/K`, `20-F/40-F`, `6-K`, `DEF 14A`, `SC 13D/G`) e insiders Form 4 AR, sumando el peso por emisor y degradando por fuente sin inventar datos.
- **Qué dato puede mover la cartera (hecha, 2/1/2027):** en el Resumen, el próximo IPC con su efecto en plata, la próxima licitación y la próxima Fed sin número, y el dólar, la tasa y el riesgo país con lo que se mueven en un mes común. Falta una medida de sorpresa para las licitaciones y la Fed.

---

## Fase 7 — Monitor Macro

**Objetivo:** Mostrar los datos macro que mueven los bonos argentinos, con fuente, fecha y demora de cada uno, y conectarlos con los precios y la cartera.

- **7.1. Dólar, reservas y pesos (hecha):** vista `Macro` con puente de reservas, bandas, brechas del MEP y del CCL y canje, saldo de REPO, riesgo país y tabla de fuentes. Cada serie se baja en CSV.
- **7.2. Inflación, calendario y sorpresas (hecha):** monitoreo general sin resumen y con un tope de siete tarjetas, con cambios, percentil del año y lo que descuenta el mercado mes a mes, con los supuestos de la mesa al lado, qué bono paga más si se cumplen y un enlace para pasarlos, y once temas, cada uno en su propia pantalla y con una tira que queda siempre a la vista. Pantalla de mesa: todo a la vista en un monitor grande, con el gráfico de cada renglón, comparación entre dos y copia del enlace, las tablas y la imagen. IPC con núcleo, regulados y rubros; REM desde 2016, balanza comercial y actividad; agenda con los datos y lo que esperan el REM y los bonos, las licitaciones del Tesoro, lo que se paga cada día con su monto y los feriados; y la sorpresa de cada dato en desvíos.
- **7.3. Del dato a la cartera (en curso):** hecho el efecto del IPC, el dólar, la tasa en pesos y el riesgo país en cada bono y en la cartera del navegador, con lo que descuentan los bonos al lado, y lo que hicieron los bonos en cada publicación desde 2023; qué paga cada mercado antes, durante y después de la elección de octubre de 2027; y con qué inflación y con qué dólar empatan la tasa fija, el CER y el dólar linked que vencen el mismo día. La tabla de mercado lleva la tasa de los bonos que marcan cada curva y la forward electoral, y cierra con el contexto global: tasa a 10 años de EE.UU., real y materias primas. Faltan los datos que mueven cada ficha y las marcas en los gráficos históricos.
- **7.4. Reservas netas, mercado de cambios y fiscal (en curso):** hechas las reservas netas y supernetas con la planilla oficial del BCRA y su estimación diaria con margen, el incentivo de tasa real, el momentum inflacionario, el índice de composición monetaria y doce indicadores más, repartidos en los temas: tipo de cambio real, dolarización privada con el balance cambiario, carry por riesgo, vencimientos contra los dólares del Tesoro, lo que queda de las compras del BCRA, factores de la base, liquidez ampliada, inflación recortada y difusión, términos de intercambio, difusión de la actividad, riesgo país global y propio, y sorpresa nominal. También la probabilidad de tocar la banda con los futuros, los pesos que vencen del Tesoro por mes y tipo de bono, las últimas licitaciones y el comparador de la próxima, los pagos en dólares por año hasta 2046, el resultado fiscal contra la meta del FMI y la meta de reservas del acuerdo, con estimación por día. Faltan las licitaciones cargadas solas.
- **7.5. Memoria y alertas:** versiones de cada dato y alertas por dato, con un test que impide usar un dato antes de que se publique.

---

## Fase 8 — Calendario financiero

**Objetivo:** Saber qué pasa, cuándo y qué se puede operar, liquidar o cobrar cada día.

- **8.1. Calendario operativo (hecha):** estado de cada día por infraestructura, eventos con fuente y firmeza de la fecha, importancia, filtros, cinco vistas, `.ics` y seguimiento de cambios en las cinco fuentes que se leen solas.
- **8.2. Pendiente, por orden:** avisos cuando cambia una fecha que toca la cartera; calendario y comunicados de A3; dividendos y fechas ex de las acciones, que ya están en `dividends.json` y falta llevar al calendario; asambleas; vencimientos con el FMI; pagos de provinciales, que salvo BA37D y BB37D no tienen cronograma en el catálogo.

---

## Fase 9 — Renta variable

**Objetivo:** Acciones y CEDEARs con la misma vara que los bonos, y la empresa completa en un solo lugar: acción, ADR, ONs y balance.

- **9.0. Guardar datos (hecha, falta verla en rueda):** captura diaria de puntas, volumen y especies D y C, horario hasta las 18 y archivos comunes con fuente. Falta completar la clase listada, la fuente de los ratios de ADR y el valor nominal de las que no tienen balance cargado.
- **9.1. Panel (hecha, falta verla en rueda):** líder, general y CEDEARs con la misma tabla, retornos en pesos, MEP, CCL y reales, volumen contra lo normal, CCL por ADR y ficha básica de cada papel.
- **9.2. Ficha integrada (hecha):** cada acción muestra su valor de mercado y su valor empresa, los múltiplos con su cuenta, los resultados de 12 meses, la mora si es un banco, la deuda con la TIR de sus ONs, lo que presentó en la CNV y los insiders, y se va y se vuelve entre la acción y su emisor. Los balances son de 23 empresas, cotejados contra el PDF; las novedades, de 71 acciones. La sección Fundamentales compara los múltiplos, la rentabilidad y la deuda de las 23, con los bancos y las inmobiliarias en tablas aparte. Falta qué se movió primero, si la acción en CCL o el spread de sus ONs: la base guarda precios de ONs desde el 23/12/2026 y hacen falta unos meses.
- **9.3. CEDEARs completos (hecha, falta verla en rueda):** ratios de 430 programas con historia y fuente, dólar implícito y diferencia contra el CCL de los bonos, pesos contra D y C, y aviso de los cambios de ratio. En la ficha de 206 empresas de EE.UU., valor de mercado, múltiplos y resultados con los balances de la SEC; en la de 96 de otros países, con los de Yahoo Finance controlados contra el anual. Falta una fuente con el precio de los ETFs en Nueva York.
- **9.4. Puente con renta fija:** contra Lecap y soberanos, y sensibilidad al riesgo país.
- **9.5. Ficha 2.0, primera oleada (hecha, falta verla en rueda):** en cuatro PR, sin fuentes pagas.
  - **Dividendos y retorno total (hecha):** 438 pagos de 57 acciones desde 2019, con el aviso de cada uno; 396 entran en el retorno total, 18 no tienen fecha ex y 24 están en cuarentena o sin leer. Retorno total por defecto en la ficha, y dividendo neto estimado por CEDEAR. Falta sumarlos en Cartera y en Investigación.
  - **Riesgo, gráfico y pares (hecha):** volatilidad, peor caída, beta semanal y sensibilidad al riesgo país; comparación en base 100, escala logarítmica y medias de 50 y 200; pares locales en la ficha. Se retiró Stooq, que ya no contesta a un servidor. La beta local va contra una canasta de cinco acciones: falta una fuente con la historia del MSCI Merval.
  - **Estados, DuPont y bancos (hecha):** los estados completos por 12 meses, ejercicio o trimestre, con descarga en Excel y CSV; DuPont, nueve controles contables sin puntaje, liquidez y solvencia con las capitalizaciones separadas de las emisiones, y margen y eficiencia de los bancos. Falta la inversión en bienes de uso, que la planilla de la CNV no trae, y cuatro cierres de Banco de Valores que están solo en PDF.
  - **Bandas de valuación y solapas (hecha):** cada múltiplo contra su historia, con lo que se sabía en cada rueda; ficha en seis solapas y panel lateral con el resumen. Falta leer en PDF el EBITDA y la deuda anteriores a 2023 de siete empresas y los balances que la CNV no trae en planilla.
- **9.6. Ficha 2.0, segunda oleada (en curso):**
  - **CEDEARs con balance, de 30 a 80 (hecha, falta verla en rueda):** las 50 que siguen por volumen operado, cada una controlada contra una segunda fuente en sus últimos cuatro cierres y en los anuales. Suma un modelo para aseguradoras y siete splits.
  - **CEDEARs con balance, de 80 a 206 (hecha, falta verla en rueda):** las que quedaban con 10-Q y 10-K y cierran contra una segunda fuente; Charles Schwab se sumó después. Suma ocho splits. Afuera por ahora: FedEx (cambió el ejercicio), Skyworks, International Paper, Sysco, Kimberly-Clark, NovaGold y Tempus (compraron, se fusionaron o separaron un negocio después de su último balance: vuelven con el próximo), Hershey (sus acciones por clase no vienen en los datos), Citi (los datos de la SEC terminan en 2025) y SpaceX (todavía no presentó un balance anual).
  - **CEDEARs de otros países, 96 (hecha, falta verla en rueda):** las que presentan 20-F o 40-F, con números de Yahoo Finance controlados renglón por renglón contra el balance anual y pasados a dólares. Afuera por ahora: Mitsubishi UFJ y Mizuho (Yahoo usa otras normas contables), ING, BHP y Harmony (no cierran el patrimonio o el resultado), Televisa (Yahoo trae otra cantidad de acciones), BrasilAgro (Yahoo no trae sus dos últimos ejercicios), Orange (dejó de presentar en la SEC), ICICI y SK Hynix (sin datos con qué controlar), las 22 que cotizan en B3 y otras 9 sin balance en la SEC. Falta la historia de los múltiplos, y la deuda, la caja o la depreciación de 66: se pueden leer a mano del balance y sumar a `foreign_readings.json`.
  - **Inversión, flujo libre y ROIC (hecha, falta verla en rueda):** la inversión de 17 argentinas, leída del balance, la de unas 185 empresas de EE.UU. y la de 43 de otros países. Falta en Mirgor y Sociedad Comercial del Plata separar los intereses, y sumar cierres anteriores a septiembre de 2024 para ver más historia.
  - **DCF inverso (hecha, falta verla en rueda):** qué crecimiento supone el precio, con supuestos que se cambian y una tabla de 5 × 5.
  - **Ingreso residual inverso para bancos y aseguradoras (hecha):** qué ROE sostenido explica el precio sobre el patrimonio atribuible a los accionistas, con crecimiento orgánico acotado al retenido, reparto editable y tabla de 5 × 5.
  - **Valuación de entrada vs retorno siguiente (hecha):** dispersión mensual punto-en-el-tiempo contra el retorno anualizado a 1, 2 y 3 años (USD para CEDEARs; real CER o USD CCL para locales), recta OLS (`leastSquares.ts`), resumen por tramos (`< P25`, `P25–P75`, `> P75`) y marcas de cepo.
  - **Buscador (hecho, falta verlo en rueda):** 14 filtros sobre acciones y CEDEARs, con los que no tienen el dato contados aparte. Falta filtrar por el percentil histórico de un múltiplo, que pide guardar cinco años de precios de cada papel, y los dividendos de las empresas de otros países.
  - **Pendiente:** ficha de ETF y pares de Brasil.

---

## Fase 10 — Investigación

**Objetivo:** Un laboratorio cuantitativo para carteras en dólares que mezclan activos de afuera con bonos, ONs, acciones y CEDEARs de TURBONOS.

- **10.1. Laboratorio híbrido (hecha):** hasta tres carteras contra un benchmark, con rebalanceo, aportes y costos; medidas de rendimiento y riesgo, caídas, ventanas móviles y retornos por mes; frontera eficiente y cuatro carteras optimizadas con límites; aporte de cada activo al riesgo y correlaciones; y un botón que trae la Cartera sin modificarla.
- **10.2. Encaje marginal (hecha):** solapa `Qué sumar` con alineación por pares, canastas rápidas, impacto en Sharpe, volatilidad, peor caída, CAGR, correlación contra la cartera y grupos económicos compartidos, y envío directo a Backtest u Optimización.
- **10.3. Regímenes macro y CML (hecha):** solapa `Regímenes` con *Investment Clock* (EE.UU. vía FRED `INDPRO`/`CPIAUCSL` + curva `10Y–2Y`, y Argentina vía INDEC `EMAE`/`IPC`) y cruce histórico de retornos mensuales contra carteras, benchmark y activos; y en `Optimización`, Línea del Mercado de Capitales (CML), mezcla sin apalancamiento con la tasa sin riesgo y explorador interactivo de pesos con sliders y VaR paramétrico 1d.
- **10.4. Pendiente:** Black-Litterman, componentes principales, repetición de crisis y laboratorio de pares.

---

## Fase 11 — Futuros de dólar

**Objetivo:** Los futuros DLR de A3 con la misma vara que los bonos: tasa implícita, pases y sintéticos, con fecha y fuente de cada precio.

- **11.1. Motor, correcciones e histórico (hecha):** una sola curva de futuros, con la tasa que publica A3; días desde la rueda del precio, fijación del dólar linked tres hábiles antes del pago y sin puntas inventadas. Lectura completa de los cierres desde 2020 y su carga.
- **11.2. Guardado diario (hecha):** cron de cierres, que la primera vez carga la historia. **Primary (falta el acceso):** puntas por REST, solo lectura y solo para futuros.
- **11.3. Vista Futuros (en curso):** hechos la tabla de contratos, la curva de tasa contra las Lecaps, la de precios contra el REM y la banda, el volumen, los contratos abiertos y los pases por mes y en matriz, con los ajustes de A3. Faltan los favoritos.
- **11.4. Sintéticos (hecha):** se quedan en Estrategias, con la curva de futuros de la 11.1. Si no hay un bono directo a ese plazo, muestran la tasa de reinversión que lo empata.
- **11.5. Relaciones:** cada contrato contra los anteriores a la misma distancia del vencimiento.
- **11.6. Ficha del contrato, rolleo y calculadora de cobertura.**

---

## Resumen ejecutivo

| Fase | Foco | Qué entrega al usuario | Infraestructura |
| :--- | :--- | :--- | :--- |
| **Fase 1** | Precisión matemática + BCRA vivo + Catálogo + Tests | Motor sin bugs (CER lag 45d, BCRA histórico/forward, feriados AR, `M10Y7` 4%, 74 bonos + BOPREAL) | Sin DB |
| **Fase 2** | Métricas nativas + Curvas + Renta fija por familia | Header MEP/CCL/Brecha, Heatmap `pb`, Curvas `Yield vs MD`, Matriz Forward, Breakevens, Sensibilidad ±50/±100 pb | Sin DB |
| **Fase 3** | Detalle y Calculadora profesional por bono | Calculadora bidireccional `Precio ⇄ TIR` sobre nominales, Convexidad visual, Reinversión y *Horizon Return* | Sin DB |
| **Fase 4** | Curva Spot no plana + Estrategias Cross-Curva | Fin de tasa flat, Fisher consistente, BEI, Devaluación implícita, Carry Trade y Presets | Sin DB |
| **Fase 5** | Opcionalidad + Ejecución BYMA + Vencimientos + Operado | Valor tiempo Duales + PUT `TY30P`/`BPOA8`, costos, Simulador de *Switch*, Vencimientos y Operado sin AL30 | Sin DB |
| **Fase 6** | Históricos + Licitaciones + Cartera + ONs/ROFEX | `Contra su curva` 1M–1A, Percentil 1A, VaR 95%, `× normal`, Licitaciones, Caución/EMBI/UST, ONs, ROFEX y `pyRofex` | Cron + DB/KV |
| **Fase 7** | Monitor macro | Monitoreo general, bandas, reservas, liquidez, inflación, balanza comercial, próximos datos y sorpresas; reservas netas y supernetas, tasa real y doce indicadores más; después efecto en la cartera y alertas | Cron + DB/KV + GitHub Actions |
| **Fase 8** | Calendario financiero | Ruedas, liquidación, licitaciones, datos, pagos y derivados, con fuente y cambios de fecha | Cron + DB/KV |
| **Fase 9** | Renta variable | Acciones y CEDEARs: captura diaria, panel, ficha de empresa, ratios y puente con renta fija | Cron + DB/KV |
| **Fase 10** | Investigación | Backtest, optimización y riesgo de carteras en dólares, con activos de afuera y locales | DB/KV |
| **Fase 11** | Futuros de dólar | Curva, pases, sintéticos y relaciones de los DLR de A3 | API de A3 + Primary + DB/KV |

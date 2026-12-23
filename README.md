# TURBONOS

Web app en **Next.js (App Router, TypeScript, Tailwind CSS)** lista para desplegar en Vercel para valuar bonos argentinos (`FIXED`, `CER`, `TAMAR`, `DUAL`, `DOLLAR_LINKED`, `HARD_DOLLAR` y `BOPREAL`) mediante **DCF Nominal** con precios de mercado en vivo, series BCRA v4.0 y escenarios editables.

Ver el plan evolutivo completo en [`ROADMAP.md`](./ROADMAP.md).

## Stack principal

- **Framework:** Next.js 16 (App Router) + React 19 + TypeScript
- **Estilos e iconografía:** Tailwind CSS v4 + `lucide-react`
- **Visualización:** `recharts` (curva macro, comparativa Long/Short y flujos apilados Amortización/Cupón en el Drawer)
- **Fechas y calendario AR:** `date-fns` + `src/lib/calendarAR.ts` (tabla fija de feriados nacionales/bancarios 2022–2030 y, desde 2031, feriados de la Ley 27.399 generados por año —Carnaval, Jueves y Viernes Santo según la Pascua, y traslados del art. 6—; liquidación T+1 contada desde la rueda de los precios, no desde hoy, para que antes de la apertura las tasas sean las del cierre; lags de 10d/3d hábiles y ajuste *Following Business Day* hasta 2100)
- **Tests:** `vitest` (suite de regresión financiera calibrada contra IAMC/BYMA)

## Arquitectura

- **Motor DCF 100% en cliente (`src/engine/dcfEngine.ts`):** recálculo en 0 ms con herencia de **3 capas**:
  1. **REM (`src/data/rem_defaults.json`):** ventana móvil de 12 meses anclada con datos vivos de `/api/macro` y fechas de corte independientes por variable.
  2. **Global editable (`src/lib/storage.ts`):** persiste **solo los deltas/overrides** en `localStorage` (`turbonos:v2:global_overrides`) sin congelar nunca CER, TAMAR spot ni A3500.
  3. **Override por ticker (`overridesByTicker`):** ajustes puntuales desde el panel lateral (Drawer), con botón **Limpiar override**.
- **Curva de mercado en pesos (`src/engine/arsCurveCalibration.ts`):** una sola calibración sobre mid para extraer los senderos implícitos y para descontar.
  - **Nominal:** LECAP/BONCAP hasta el último nodo líquido (T_cut); después, TAMAR forward más una prima. El nivel largo de TAMAR y la prima se resuelven juntos para repreciar los TAMAR posteriores a T_cut y el BONTE a tasa fija. Esos bonos definen el tramo, así que casi no muestran upside propio. Después del último TAMAR rige un segundo escalón de prima, común a todos, que sale de los duales CER/TAMAR.
  - **CER y dólar linked:** cada uno se compara contra su propia curva (`spreadCurve.ts`), un spread suave sobre nominal × índice REM. De ahí salen la inflación y la devaluación implícitas.
  - **Prima del escenario (`longEndSpreadBps`):** es un ajuste sobre la de mercado. 200 (el default) es sin ajuste; 300 son 100 pb más que el mercado. Sin TAMAR largos cotizando se usa la prima que LECAP ya paga sobre TAMAR antes de T_cut; sin ningún TAMAR, 200 pb.
  - **Límites conocidos:** más allá de PARP la única referencia es CUAP, casi sin operaciones: su desvío es contra una curva extrapolada. Los CER y dólar linked que vencen después del último nodo bien cotizado se marcan "Curva extrapolada" y no figuran como ejecutables ni en las rotaciones. Un salto brusco esperado del dólar oficial en pocos meses no entra en una curva suave, y los dólar linked cortos pueden mostrar desvíos de hasta ~3%.
  - **Control permanente (`marketConsistency.test.ts`):** en un mercado sintético sin arbitrajes ningún bono puede aparecer barato ni caro, y uno desarbitrado a propósito tiene que verse.
- **Forwards de los Globales (`src/engine/globalForwards.ts`):** en Soberanos, la tasa anual implícita entre cada par de vencimientos, sobre la misma curva cero Ley NY que valúa los bonos (en mid, aunque el escenario use tasa fija). Cada una muestra su rango al sacar un Global por vez, porque una forward amplifica el error de la curva. Incluyen riesgo de default: no son un pronóstico de tasas. Sin Globales suficientes para la curva cero, dice "Sin dato".
- **Prueba histórica de señales (`src/engine/signalBacktestEngine.ts`):** cada spread de Valor relativo y la regla de legislación del semáforo se prueban con unos cinco años de cierres de Data912.
  - **Contratos completos (`src/lib/sovereignUsdTerms.ts`):** los Globales y Bonares del canje 2020 incluyen los flujos ya cobrados (Decreto 701/2020). Un test exige que los futuros coincidan con el catálogo.
  - **Sin mirar el futuro:** media con ruedas previas, ejecución al cierre siguiente, ruedas sin operaciones afuera, retorno total con cupones y amortizaciones.
  - **Veredicto:** descuenta los costos del usuario, compara contra 1.000 sorteos de fechas de entrada, corrige por la cantidad de pares y exige que los últimos dos años también hayan ganado.
  - **Límites:** las puntas son las de hoy (las históricas eran más anchas) y no se descuenta el alquiler de títulos en las posiciones con venta en corto.
- **Endpoints livianos cacheados:**
  - `GET /api/prices` (`revalidate = 15`): consulta `https://data912.com/live/arg_bonds` y `arg_notes`, normalizando a `{ source: "data912", updatedAt, quotes }` (incluye `pctChange`, `operationsCount` y protección ante libro cruzado).
  - `GET /api/macro` (`revalidate = 300`; caché por serie: A3500 15 min, CER y TAMAR 12 h): consulta series históricas y forward en `https://api.bcra.gob.ar/estadisticas/v4.0/monetarias/{30,44,5}`:
    - **CER (30):** mapa `cerByDate` (últimos ~45 días + forward ya publicado hasta el día 15 del mes siguiente) + lag oficial de publicación (~45 días).
    - **TAMAR TNA (44):** histórico diario desde 2026-01-01 para recalcular dinámicamente el promedio aritmético real de todos los TAMAR y Duales.
    - **A3500 (5):** cotización mayorista de referencia con ancla independiente.
  - `GET /api/macro/board`: las 120 series de la vista Macro y las fechas de publicación. Las diarias viajan con unos 14 meses de historia y las mensuales con cinco años, salvo las que dicen otra cosa en `boardMonths`; una va solo con el último dato. `GET /api/macro/series/{id}`: historia completa de una, en JSON o con `?formato=csv` como archivo.
  - `GET /api/macro/country-risk`: cuánto del cambio del riesgo país acompaña a los emergentes. Usa el EMBI de ArgentinaDatos y un índice de ICE BofA que publica FRED. Desde Vercel hace falta `FRED_API_KEY`, una clave gratuita de FRED: el archivo público, que se usa si no está, ahí no contesta. La licencia de ICE no deja republicar la serie: no se guarda, no está en el catálogo ni en los CSV, y la respuesta trae solo el resultado de la cuenta.
- **Monitor macro (vista Macro, `src/components/macro/`):** abre con el monitoreo general, que tiene que alcanzar sin entrar a ningún tema: una tabla de mercado (dólar, tasas, riesgo país y reservas, con cambios en 1, 5 y 20 ruedas, y mínimo, máximo y percentil de 12 meses), próximos y últimos datos contra el REM, qué descuenta el mercado mes a mes (inflación, dólar futuro, techo de la banda y tasa fija) y un panel con gráfico por tema. Son datos, sin resumen ni opinión. Tocar un renglón o un panel abre su detalle, con una flecha para volver: próximos datos y sorpresas, qué bonos mueve cada dato, dólar y bandas, reservas, liquidez, inflación, balanza comercial, actividad, riesgo país y fuentes. El orden y los nombres están en `sections.ts`; el tema abierto va en la URL (`?view=macro&tema=inflacion`), así que el "atrás" del navegador también vuelve.
  - **Contra qué se compara:** los cambios cuentan ruedas de Buenos Aires y no datos (`changeOverSessions` en `points.ts`), porque el riesgo país sale también en los feriados argentinos y su mes quedaría más corto que el del dólar. Un mes en curso se compara con otro hasta el mismo día (`sameCutISO` en `months.ts`). Una tasa y una inflación se restan en la misma base, por mes de 30,4 días (`expectedInflationPct`); mes a mes, la tasa rinde los días de ese mes. El percentil es la parte de los días del año con un valor menor: un salto aislado no lo mueve.
  - **Series (`src/data/macro/catalog.ts`):** agregar una entrada alcanza para que se descargue, se guarde y aparezca en la tabla y el buscador; con `onBoard` viaja con su historia y entra en el CSV conjunto. `normalLag` es lo que tarda siempre en publicarse: pasado ese plazo se marca "demorado". Con `release`, el plazo es la fecha que anunció el organismo.
  - **Archivos del INDEC y del BCRA (`sources/macroFiles.ts`):** el IPC y sus aperturas son `.csv`; el EMAE, sus rubros, la balanza comercial y sus precios son `.xls`; el REM, el tipo de cambio real, las materias primas y el balance cambiario son `.xlsx`. Los lectores están en `sources/files/` y buscan las columnas por su título, así que un cambio de formato falla con un aviso en vez de tomar otra columna. Se bajan enteros la primera vez; después se pregunta si cambiaron y, si no, se usa lo guardado. El balance cambiario pesa 18 MB: `remoteXlsx.ts` pide solo la hoja que se usa, unos 320 KB. La inflación mensual se completa con la serie 27 del BCRA si el INDEC no responde. Al cambiar lo que se lee de un archivo, subir `PARSER_VERSION`.
  - **Reservas netas y supernetas (`sources/reservesTemplates.ts`, `engine/macro/netReserves.ts`):** salen de la planilla de reservas del BCRA, un PDF por mes que sale más de tres semanas después del cierre.
    - **Netas** = brutas − encajes − swap con China − REPO y organismos a 12 meses − otras cuentas. **Supernetas** = netas − dólares del Tesoro − BOPREAL a 12 meses, que es el total de la planilla. No restan lo que el FMI prestó en el programa: la tarjeta muestra la diferencia con las cuentas del BCRA y del FMI.
    - **Después de la última planilla** se estiman por día con las brutas, los encajes y el Tesoro del día; el swap va al yuan de la fecha y el resto se repite. La tarjeta dice cuánto se equivocó ese arrastre en las planillas anteriores.
    - **La historia** desde diciembre de 2024 está en `planilla_reservas.json`; la app solo baja los meses que faltan ahí. El lector comprueba la fecha y las sumas de cada planilla y falla si cambia el formato. La de diciembre de 2025 no detalla US$ 2.500 M que vencían entre uno y tres meses: van como deuda con organismos, igual que en la de enero (`UNLISTED_LOANS`).
  - **Tasa real, momentum y composición monetaria:** son cuentas propias, sin un índice oficial con ese nombre. La tasa real es (1 + tasa) / (1 + inflación) − 1 (`realRate.ts`), hacia adelante con el REM y con la inflación de los bonos, y hacia atrás con el IPC y el A3500. El momentum es la inflación de 3 meses anualizada menos la de 12 (`inflation.ts`). El índice de composición es M2 transaccional sobre M3 privado, en promedios mensuales (`moneyMix.ts`).
  - **Indicadores de cada tema (`src/engine/macro/`):** los que no dicen otra cosa son cuentas propias, sin un índice oficial con ese nombre.

    | Tema | Indicador | Cómo se calcula |
    |---|---|---|
    | Dólar | Tipo de cambio real (`realFx.ts`) | ITCRM del BCRA y los bilaterales, con su lugar en los últimos 10 años |
    | Dólar | Cobertura de la dolarización (`dollarization.ts`) | (Cuenta corriente + inversión directa + deuda privada) / compras de billetes y transferencias, desde abril de 2025 |
    | Dólar | Carry ajustado por riesgo (`riskCarry.ts`) | (TEA de la Lecap al ask − Tesoro de EE.UU. a 6 meses) / volatilidad del A3500 en 250 ruedas |
    | Reservas | Vencimientos y dólares del Tesoro (`debtCoverage.ts`) | Depósitos del Tesoro / pagos de la agenda de Vencimientos. El BOPREAL va aparte: lo paga el BCRA |
    | Reservas | Cuánto queda de lo que compra el BCRA (`retention.ts`) | Aumento de las reservas brutas / compras del mismo período |
    | Liquidez | Pesos que emite el BCRA al comprar dólares (`baseFactors.ts`) | Aumento de la base / pesos emitidos por compras, y qué absorbió el resto |
    | Liquidez | Liquidez ampliada (`wideLiquidity.ts`) | (Cuentas corrientes en el BCRA + REPO) / depósitos privados en pesos |
    | Inflación | Recortada, mediana y difusión (`trimmedInflation.ts`) | Aperturas más finas del IPC, sin el 25% de cada punta. El INDEC no publica cuánto pesa cada una: todas valen lo mismo |
    | Comercio | Términos de intercambio y materias primas (`termsOfTrade.ts`) | Precios de exportación / precios de importación del INDEC; el índice diario IPMP del BCRA |
    | Actividad | Difusión de la actividad (`sectorDiffusion.ts`) | % de los 16 rubros del EMAE que crece contra un año antes |
    | Riesgo país | Parte global y parte propia (`riskSplit.ts`) | Regresión de 52 cambios semanales del EMBI contra el spread de emergentes de alto rendimiento. Con R² menor a 0,15 la tarjeta avisa que no alcanza para separar |
    | Próximos datos | Sorpresa nominal (`nominalSurprise.ts`) | Promedio de las sorpresas de IPC general y núcleo, donde cada mes pesa la mitad que el dato de tres meses después |
  - **Fechas de publicación (`releaseCalendar.ts`):** los próximos tres meses se leen del calendario del INDEC y del BCRA; lo demás y el respaldo salen de `src/data/macro/release_calendar.json`. Desde dos minutos antes de la hora anunciada y hasta que aparece el dato (90 minutos como máximo), el servidor y la pantalla preguntan cada minuto.
  - **Respaldo (`src/lib/macro/macroFeed.ts`):** fuente en vivo → lo que la instancia ya había leído → lo guardado en Redis (`turbonos:macro:v1:series`) → en las reservas netas, la historia del repositorio → la serie vacía, con el motivo. Nunca un cero ni un valor de relleno. Con tres fallas seguidas se deja de consultar la fuente por 45 segundos. Un archivo tiene 5 segundos para empezar a llegar y 10 para bajar entero.
  - **Caché (`publicationWindow.ts`):** 10 minutos en días hábiles de 8 a 22 y hasta 6 horas el resto. La historia lleva la última fecha en la dirección, así que solo se vuelve a pedir cuando hay un dato nuevo.
  - **Qué bonos mueve cada dato (`engine/macro/bondImpact.ts`, `engine/bondShocks.ts`):** cuánto gana o pierde cada bono si se mueven el próximo IPC, el dólar oficial, la tasa en pesos o el riesgo país, por separado y todo junto, en pesos o en dólares, y lo mismo sobre la cartera del navegador. Los bonos se valúan con lo que descuenta el mercado, no con el escenario que haya editado el usuario. El IPC cambia solo los pagos que toman un CER todavía desconocido, con las tasas quietas; la tasa en pesos sube pareja con la misma inflación y devaluación esperadas, y en los TAMAR sube también el pago; el MEP acompaña al oficial. Usa las mismas funciones que el estrés de Cartera, que tiene sus propios supuestos: en CER usa +250 pb reales y no mueve el dólar linked. Los movimientos arrancan en los de un mes común (mediana de 20 ruedas del último año; en el IPC, el error promedio del REM) y viajan en la URL (`&choque=0.2,1,1.5,125,75`: puntos de IPC, meses, % del dólar, pb de tasa y pb de riesgo).
  - **Qué hicieron los bonos con cada dato (`engine/macro/releaseReaction.ts`, `GET /api/macro/reactions`):** va aparte de la cuenta anterior. Compara el movimiento del día posterior a cada publicación desde 2023 con el de un día común, con los cierres de Data912 y las fechas del INDEC, y marca lo que supera al azar (95%). No guarda nada. Data912 solo tiene historia de TX28, DICP, los soberanos en dólares y el TO26, que ya venció: no hay de Lecaps, TAMAR ni dólar linked.
  - **Versiones (`macroStore.ts`):** cada dato nuevo o corregido queda en `turbonos:macro:v1:versions:{serie}` con el momento en que se vio. El cron diario también las guarda, aunque nadie abra la vista, y lo informa en `macroSeries`. Sin Redis se usa `.turbonos-cache/macro.json`.
  - **Cuentas (`src/engine/macro/`):** el puente (saldo inicial + compras + organismos + sector público + encajes + otras) tiene que cerrar con menos de US$ 2 M por mes; la tabla muestra la diferencia. La banda publicada por el BCRA se extiende con la inflación de dos meses antes: IPC si ya salió, la que descuentan los bonos y, si falta, el REM. La sorpresa de un dato es la diferencia con la mediana de la última encuesta del REM anterior al dato, medida en desvíos de esa encuesta.
- **Catálogo (`src/data/bonds_catalog.json`):** **74 instrumentos** expresados c/100 VNO (`FIXED`, `CER` incluyendo `TX31`/`CUAP`/`DIP0`/`PAP0`, `TAMAR` con `M10Y7` corregido a `+4,00%` + `TMF27`/`M30A7`/`TML27`/`TMF28`/`TMG28`, `DUAL_CER_TAMAR` incluyendo `TXMD9`/`TXMJ0`, `DUAL_TAMAR_DL`, `DOLLAR_LINKED` incluyendo `D30N7`/`TZV28`, `HARD_DOLLAR` y `BOPREAL` Series 1 y 4).
- **Rate limit por IP (`src/lib/rateLimit.ts`):** las rutas públicas que salen a terceros responden `429` con `Retry-After` al pasar el cupo (`60/min` en `/api/prices` y `/api/settlement-spreads`; `30/min` en `primary/book`, `macro`, `macro/board`, `macro/series`, `macro/country-risk`, `macro/reactions`, `rofex`, `market-extra`, `history` y `relative-value`; `/api/cron/*` queda afuera). Con `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` el contador se comparte entre instancias; si Redis falla o no está, cae al contador en memoria sin cortar el endpoint. `RATE_LIMIT_SALT` (opcional) sala el hash de la IP. El poller del cliente respeta `Retry-After` sin borrar los últimos datos.
- **IOL (opcional, `src/lib/iolClient.ts`):** con `IOL_USERNAME` e `IOL_PASSWORD` definidas, los bonos, letras y ONs salen primero de IOL (24 hs), y CI vs 24 hs y el libro de 5 puntas también. Solo se usa con la rueda abierta (11 a 17 hs, o hasta que cierre BYMA): fuera de ese horario su libro trae órdenes remanentes y se muestra el cierre de Data912. La caución colocadora también sale de su libro, con ArgentinaDatos de respaldo. Desde la medianoche y hasta la apertura, ArgentinaDatos trae puntas de una rueda que todavía no operó: la barra de arriba y Macro no las muestran, y usan el último cierre a 1 día guardado (`caucionQuote.ts`) o dicen "sin dato". Lo que IOL no traiga se completa con Data912 y BYMA, que además reemplazan un libro de IOL con una sola punta o cruzado, y un panel que lleve 5 minutos sin ningún cambio. El cliente solo hace login y consultas de precios: cualquier otra ruta de la API se rechaza. Las visitas comparten la caché y hay un tope de 60 consultas por minuto por instancia. Las credenciales permiten operar la cuenta, así que van solo como variables de entorno, nunca en el código.
- **Acceso con contraseña (opcional, `src/proxy.ts`):** con `APP_PASSWORD` definida, toda la app pide contraseña (el usuario puede ser cualquiera). Sin ella, la app queda abierta, con los precios de IOL a la vista de quien tenga el link.
- **Días que BYMA negocia y no liquida (`TRADING_ONLY_DAYS` en `calendarAR.ts`):** el 24/12, hasta las 15 hs. Son una rueda (precios en vivo, foto diaria, cambios contra la rueda anterior), pero no un día hábil: lo operado liquida el hábil siguiente, los rezagos del CER no lo cuentan y no hay contado inmediato ni caución. Se cargan cada año con lo que informa BYMA; las otras fechas así (6/11 y puentes turísticos) no están cargadas y la app las da por cerradas.
- **Ejecutabilidad y protección de escala:** `Long = VP - Ask`, `Short = Bid - VP`, spread B/A, profundidad y flag `isAnomalousQuote` ante desvíos extremos de feed.

## Desarrollo y verificación

```bash
npm install
npm run dev
```

## Mantenimiento de datos (CLI)

Scripts livianos en `scripts/` (corren con `tsx`); la lógica pura y testeada vive en `src/lib/catalogBuilder.ts`, `src/lib/catalogValidation.ts` y `src/lib/remUpdater.ts`. Ninguno escribe si se pasa `--dry-run`.

```bash
npm run catalog:validate                                   # integridad de bonds, provinciales y ONs
npm run catalog:add -- --file alta.json --dry-run          # spec(s), plantilla "+N nuevos" o JSON de "Próxima licitación"
npm run catalog:add -- --file alta.json --fetch-cer        # cerBase = CER BCRA(emisión − 10 hábiles) si falta
npx tsx scripts/catalog-tool.ts prune --grace-days 30 --dry-run
npm run treasury:review -- --cache fichas.json --out altas # bonos del Tesoro que faltan en el catálogo, con un borrador por bono
npm run treasury:review -- --check S31G7,D30N7             # tasa de un bono cargado contra la de sus vecinos, a precios de hoy
npm run rem:update -- --from rem.csv --as-of 2027-01-08 --dry-run   # sendero REM (+ anclas BCRA salvo --offline)
npm run rem:update -- --anchors-only --dry-run             # solo CER / A3500 (series 30 y 5) y fecha TAMAR (44)
npm run rem:check                                          # sale con 1 si el REM tiene más de 45 días (--max-days N)
npm run calendar:update                                    # fechas de publicación del INDEC y del BCRA (--from YYYY-MM para releer más atrás)
npm run planilla:update                                    # relee las planillas de reservas del BCRA y renueva planilla_reservas.json
```

- **Bonos nuevos del Tesoro (`treasury:review`):** compara las especies de BYMA y Data912 con el catálogo, agrupadas por ISIN, y arma el borrador del alta con la ficha técnica de BYMA. Solo lee: nunca escribe el catálogo. Lo que la ficha no trae (TEM de corte, margen sobre TAMAR, A3500 inicial, cronograma de cupones) queda en `null`, y `catalog:add` rechaza el borrador hasta completarlo con el resultado de la licitación o la resolución. Si el vencimiento de la ficha no coincide con la denominación o con el ticker, también queda vacío: BYMA tiene errores (TMF28 figura al 15/02/2028 y vence el 25/02/2028). Las emisiones viejas que no se siguen están en `treasury_review_ignored.json`. `--compare-dates` compara además las fechas del catálogo con BYMA. `--check` marca `REVISAR` si la tasa se aparta más de 200 pb de la recta entre sus vecinos: atrapa errores grandes, no un pago final mal por centavos.
- **LECAP y BONCAP con `issueTem`:** el pago final es `100 × (1 + TEM)^(días/30)` con días 30/360 de emisión a vencimiento, como fija la resolución.
- **ONs (`--target corporate`):** con `amortizationSchedule`, `residualPct` y `cashflowsAfter`, el CLI genera `cashflows` y exige que las cuotas sumen el residual. `couponTnaPct` va en % (`8.25`). `recordDateLagBdays` / `recordDateLagCalendarDays` solo con el prospecto; por defecto, el hábil anterior al pago. Si el primer o el último cupón es irregular, `couponSchedule` lleva las fechas del aviso. `callTerms` trae el rescate a opción del emisor (escalones, preaviso y fuente) y alimenta la "Peor TIR"; sin él, la tabla dice "sin verificar"; con `steps: []` consta que el emisor no puede rescatarla a su opción. `scheduleSource` dice de dónde salió el cronograma. Las ONs con cronograma se pueden cargar en Cartera; las demás se valúan como bullet. Una ON sale sola de la tabla el día de su último pago; las rescatadas antes del vencimiento se pasan a mano a `retired`, con fecha y fuente.
- **Curva UST:** sale de la curva par oficial del Tesoro de EE.UU. (`src/lib/ustCurve.ts`, caché de 6 h) y la usan los spreads, el Z-spread, la PD y los comparables EM. Si la descarga falla se usa `ustCurve` de `history_anchors.json`, con la fecha de `ustCurveAsOf`: al actualizar una, actualizar la otra.
- **Comparables EM (`em_comparables.json`):** al revisar calificaciones, actualizar `ratings`, `outlooks`, `outlook` (mayoritaria) y `ratingsAsOf`. Todo EMBI lleva `embiSource` y `embiAsOf`, y toda TIR de eurobono `yieldsSource`, `yieldsAsOf` e `instrument`; sin fuente verificable, `embiBps` va en `null`. `yieldUsdPct` se carga con capitalización semestral y la app la pasa a TEA. Argentina, Brasil y Ecuador se actualizan solos con el EMBIG del BCRP (`/api/em-comparables`); en Brasil y Ecuador la TIR es Treasury a 5 años + EMBIG, una aproximación. Si la API no responde se usan los valores fechados del archivo.
- **Dos usos del REM:** la vista Macro lee sola la historia del REM que publica el BCRA. El sendero con el que se valúan los bonos sigue en `rem_defaults.json` y se carga con `rem:update`.
- **Unidades del REM:** todo en %, como `rem_defaults.json` (`2.5` = 2,5%). CSV: `month,inflationPct,tamarTnaPct,devalPct` o `month,inflationPct,tamarTnaPct,fxLevelA3500` (12 meses consecutivos). Con niveles, `d_m = E_m / E_{m−1} − 1` y `E_0` = A3500 vigente.
- **Specs de bonos:** tasas y márgenes en decimal como el catálogo (`couponRateAnnual: 0.295`, `spreadTNA: 0.04`); `issueTem` en % (`2.35`). Las fechas de flujo quedan contractuales (los motores aplican Following al valuar); el CLI muestra la fecha de pago Following de cada flujo.
- `.github/workflows/freshness-check.yml` corre `catalog:validate` y `rem:check` el día 10 de cada mes (y a demanda), sin afectar el CI de los PR.

### Histórico diario

El cron (`/api/cron/snapshot`, 18:15 de lunes a viernes) guarda una rueda por día en Redis (`turbonos:history:v2`), con retención de 520 ruedas. Los precios salen de Data912 (tres intentos) y, si falla entero o en parte, BYMA completa; la respuesta informa `priceSources` y `coveragePct`. Una hora y media después, `/api/cron/history` (19:45) completa hacia atrás lo que falte de soberanos USD, TX28 y DICP (TIR real con el CER del BCRA), MEP, CCL y EMBI, sin pisar lo guardado; si una fuente no responde, lo informa en `failures` y el hueco se completa en la corrida siguiente. Las dos tareas exigen `CRON_SECRET`. Las TIR de DICP y DIP0 guardadas antes de corregir sus flujos se recalculan al leerlas (`historyFlowFixes.ts`). El gráfico usa solo cierres guardados y, durante la rueda, el precio en vivo de hoy (que no entra en percentil, VaR ni volumen); más de 7 días sin dato se ven como hueco. Para simular o cargar a mano:

```bash
npm run history:status                                     # backend activo, cantidad, rango y huecos (solo lectura)
npm run history:backfill                                   # simulación: muestra qué guardaría, no escribe
npm run history:backfill -- --write                        # guarda en Upstash, solo completa huecos (se puede repetir)
npm run history:backfill -- --write --allow-local          # guarda en .turbonos-cache/history.json
```

- Lee `UPSTASH_REDIS_REST_*` o `KV_REST_API_*` del entorno o de `.env.local` (por ejemplo, con `vercel env pull .env.local`). Sin esas variables, `--write` no escribe salvo con `--allow-local`.
- **Antes de sacar un cupón ya pagado del catálogo:** confirmar que las ruedas anteriores estén guardadas (`backend: "kv_cron"` en `/api/history` y TIR en esas fechas). El backfill solo calcula la TIR de ruedas posteriores al último pago del catálogo.

- **ONs:** el mismo cron guarda aparte (`turbonos:history:corporate:v1`, `src/lib/corporateHistory.ts`) último, puntas y volumen de todas las especies D y C de Data912, y para las del catálogo la TIR, la TIR al peor caso, la duration y el spread contra el Treasury, en MEP y en cable por separado. Una ON sin operaciones ni puntas ese día no se guarda. La respuesta del cron lo informa en `corporates`, y `history:status` dice cuántas ruedas hay. Retención: 1.040 ruedas.
- **Historia de ONs desde IOL:** `npm run history:backfill -- --write --ons barras-iol.json` completa las ruedas anteriores con los cierres de `GET /broker/market-data/{symbol}/bars` (arreglo de `{ ticker, bars }`). El archivo no va al repo. IOL no archiva puntas, así que esas ruedas tienen precio y volumen, y TIR solo desde que el cronograma cargado está completo.

Tests financieros y validación previa al deploy:

```bash
npm test && npx tsc --noEmit && npm run lint && npm run build
```

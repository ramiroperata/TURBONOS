# TURBONOS: guía para trabajar en este repositorio

Plataforma de renta fija argentina (Next.js 16, React 19, TypeScript). Valúa bonos en pesos y en dólares con precios en vivo, arma curvas y estrategias, sigue carteras y muestra datos macro. Todo el texto de la app, los commits y los PR van en español rioplatense.

Es un repositorio público: nunca subas claves, datos personales ni archivos bajados de IOL.

## Qué leer

- `README.md`: arquitectura, endpoints, mantenimiento de datos e histórico. Leé la sección de lo que vas a tocar.
- `ROADMAP.md`: fases del producto. La que está en curso es la Fase 7 (monitor macro), con la 7.1 y la 7.2 hechas.
- `PLAN.md` y `PLAN_PRICING_CONVENTION.md`: planes ya ejecutados. Sirven para entender por qué algo es así; si difieren del código, vale el código.

Si un cambio modifica algo que el README o el ROADMAP describen, actualizalos en el mismo PR.

## Dónde va cada cosa

| Carpeta | Qué contiene |
|---|---|
| `src/engine/` | Cálculos financieros puros: sin red, sin React y con tests |
| `src/lib/` | Fuentes de datos, caché, guardado, calendario y formato |
| `src/app/api/` | Rutas livianas que traen datos; la cuenta se hace en `engine` |
| `src/components/` | Pantallas. La vista Macro está en `components/macro/`, una tarjeta por archivo |
| `src/data/` | Catálogos y valores de respaldo, con fecha y fuente |
| `scripts/` | Altas de catálogo, REM y backfill del histórico |

## Reglas de datos y cálculo

- **No inventes datos.** Todo dato lleva fuente y fecha. Si falta, se muestra "sin dato" o "sin verificar", o el último valor guardado con su fecha. Nunca un cero ni un valor de relleno.
- **Una cuenta, un solo lugar.** Reusá el motor que ya existe: `arsCurveCalibration.ts` para la curva en pesos, `futures/curve.ts` para los futuros de dólar, `putHorizon.ts` para bonos con put, `yieldDisplay.ts` para las etiquetas de tasa, `portfolio/returnPanel.ts` para los retornos diarios de la cartera y de Acciones, `portfolio/splits.ts` para los splits de la Cartera, `portfolio/dollarLink.ts` para a qué dólar está atada cada tenencia, `equity/impliedFx.ts` para el dólar implícito de un ADR o un CEDEAR, `equity/totalReturn.ts` para sumar dividendos al precio de una acción o un CEDEAR, `equity/riskProfile.ts` para la beta semanal y la sensibilidad al riesgo país, `leastSquares.ts` para ajustar una recta, `equity/foreignFundamentals.ts` para los balances de una empresa de otro país, `equity/multiples.ts` para un múltiplo, en la ficha y en la tabla de Fundamentales, `equity/statements.ts` para los estados contables por período, `equity/dupont.ts`, `equity/solvency.ts` y `equity/bankPro.ts` para DuPont, liquidez y solvencia, y los indicadores de un banco, `equity/freeCashFlow.ts` para el flujo libre y el ROIC, `equity/reverseDcf.ts` para el crecimiento que supone un precio, `companyMetrics` (`equity/comparables.ts`) para las medidas de una empresa en Fundamentales y en el Buscador, `trailingTwelveMonths` (`issuerCredit.ts`) para los 12 meses y la deuda neta de una empresa, en ONs y en acciones, `equity/valuationBands.ts` para los múltiplos contra su historia, `lib/pastBondFlows.ts` para lo que un bono ya pagó, `riskFreeHistory.ts` para la tasa sin riesgo en dólares de cada rueda, `lib/portfolio/bondTurnover.ts` para lo que opera un bono en una rueda normal, `lib/macro/useMarketValuations.ts` y `macro/bondImpact.ts` para cuánto mueve un dato a los bonos y a la cartera, `portfolio/tradeTrial.ts` para el precio a la punta, el costo y los eventos de una operación que todavía no se hizo. Dos versiones de la misma cuenta aparecen en pantalla como oportunidades falsas.
- **Curvas en mid, señales a precios operables.** Las curvas se calibran siempre en mid. Una señal o estrategia compra al ask y vende al bid.
- **Fechas de Buenos Aires.** Usá `getTodayBuenosAiresISO` y `calendarAR.ts` para hoy, T+1, feriados y rezagos; no la fecha del servidor. Acciones y CEDEARs cierran a las 18: van con `getEquitySessionAR`, no con `getMarketSessionAR`. `isArgBusinessDay` dice si se liquida y `isArgTradingDay` si hay rueda: el 24/12 y el 6/11 se negocia y no se liquida. Las tasas se valúan con la rueda de los precios (`getLatestSessionISO`), no con hoy: antes de abrir, el precio es del cierre anterior.
- **Flujos del catálogo:** cada 100 de valor nominal original y con fecha contractual. Los motores corren el pago al hábil siguiente.
- **Si corregís flujos o cambiás una convención de tasa,** el histórico guardado queda con el criterio viejo. Sumá una revisión en `historyFlowFixes.ts` (`FLOWS_REVISION`) que lo corrija al leer. No reescribas lo guardado.
- **Condiciones de un bono:** salen del prospecto, el aviso o la resolución, con el enlace. Si solo hay prensa, aclaralo.
- **Una serie macro nueva** se agrega en `src/data/macro/catalog.ts`; la descarga, el guardado, la tabla y el buscador la toman de ahí. Si viene en un archivo del INDEC o del BCRA, se lee en `src/lib/macro/sources/files/parsers.ts`.

Cuatro tests cuidan estas reglas. Si uno falla, buscá la causa; cambiar una tolerancia o un valor esperado se justifica en el PR.

- `marketConsistency.test.ts`: en un mercado sin arbitrajes, ningún bono aparece barato ni caro.
- `cierre1816.test.ts`: con los precios del 18/12/2026, las tasas coinciden con las que publica 1816.
- `catalogIntegrity.test.ts`: los catálogos están completos y son coherentes.
- `obsidianThemeGuard.test.ts`: los componentes no usan colores claros fijos ni letras en `px`.

## Fuentes externas

- Se consultan desde el servidor, con caché, tiempo máximo de espera y respaldo. Las rutas públicas llevan límite por IP (`rateLimit.ts`).
- **IOL:** las credenciales permiten operar la cuenta. `iolClient.ts` solo hace login y consultas de precios; no amplíes la lista de rutas permitidas a nada que opere o lea saldos.
- Las claves van solo como variables de entorno. En el código, los PR y los mensajes se nombra la variable, nunca su valor.
- Los módulos con `process.env` de claves no se importan desde componentes de cliente.

## Pantallas

- Un solo tema, Obsidiana. Usá las variables de `globals.css` (`--surface-*`, `--ink-*`, `--signal-*`), no colores fijos. Las clases de color de Tailwind (`text-emerald-700`, `bg-white`) no se usan: las frena un test.
- **Cada tipo de bono tiene su color,** el mismo en todos los gráficos: `ASSET_COLOR` (`engine/assetColors.ts`). Verde y rojo son solo para señales y variaciones.
- **Lo elegido se marca con `SEGMENT_ON` u `OPTION_ON`** (`segmented.ts`). El dorado es solo para la vista o la solapa abierta y la acción principal.
- La vista Macro va de lo general al detalle: abre con el monitoreo general, que tiene que servir por sí solo y va solo con datos, sin resumen ni títulos que opinen; cada tema se abre aparte, con una flecha para volver.
- **Letras, anchos y altos en `rem`, no en `px`** (`text-[0.6875rem]`, y en los gráficos `fontSize: "0.6875rem"`). El tamaño de toda la app es un solo número: `html` en `globals.css`, 110% desde 768 px de ancho y 100% en el celular. Los cortes `md` a `2xl` están corridos en la misma proporción. La letra más chica es `0.625rem`, 11 px en la computadora.
- La pantalla de mesa (`DeskView.tsx`) crece con el monitor: todo lo que se ve ahí se mide en `rem`, no en `px`, y tiene que entrar sin desplazarse a 1920 × 1080 y a 1920 × 940 px.
- **Las explicaciones van detrás de un ícono** al lado del título o de la métrica, no a la vista: `HowItWorks` en una tarjeta, `help` en una cifra de `Figures`, `InfoTip` en el resto. A la vista queda lo que cambia cómo se toma el dato: una fuente caída (`SourceIssue`) y lo que falta o quedó afuera de la cuenta (`CardNote`).
- **Un panel lateral o una ventana se arma con `Overlay.tsx`**, que encierra el foco, cierra con Escape, lo devuelve al cerrar y anima la entrada y la salida. La cruz es `OverlayClose`. Duraciones y curvas, con `--dur-*` y `--ease-*` de `globals.css`; `animate-spin` y `animate-pulse`, siempre con `motion-safe:`.
- **Sin precios, una pantalla dice por qué** con `emptyPricesText` (`lib/priceStatus.ts`): cargando, caído o sin dato no son lo mismo. Lo que falta guarda el alto de lo que va a llegar, para que la pantalla no salte.
- **Cambiar de vista o abrir una ficha suma una entrada al historial** (`lib/viewLocation.ts`, `lib/detailSelection.ts`): el "atrás" tiene que volver a lo anterior. Un menú que se corre de costado se arma con `SideStrip.tsx`.
- **Una tabla de bonos va en `DataTableBox`** (`dataTable.tsx`), que deja el encabezado a la vista; las columnas ordenan con `SortTh` y el precio que cambia se marca con `PriceFlash`. En el celular la primera columna queda fija (`pinned`, `PINNED_CELL`) y la tasa va al lado, para verla sin desplazar (`PHONE_CELL` y `DESKTOP_CELL`). Letra sobre un fondo `--signal-*` lleno, con `--signal-ink-on`, no en blanco.
- Números y fechas con `src/lib/format.ts`.
- Mirá cada cambio visual en el navegador, en escritorio (1440 px) y celular (390 px), con las fuentes respondiendo y caídas.

## Antes de dar algo por terminado

```bash
npx vitest run --shard=1/2          # las dos mitades se pueden correr a la vez
npx vitest run --shard=2/2
npx next typegen && npx tsc --noEmit
npm run lint
npm run catalog:validate            # si tocaste src/data
npm run build
```

El CI corre tests, tipos, lint y build. No saltees ni desactives tests para que dé verde.

En un contenedor con proxy, Node necesita `NODE_USE_ENV_PROXY=1` para salir a la red (`NODE_USE_ENV_PROXY=1 npm run dev`). Si una fuente está bloqueada, la app usa su respaldo y lo avisa: decí en el PR qué no pudiste ver en vivo.

## Ramas y PR

- Más de una persona trabaja en este repo a la vez. Antes de empezar, traé `main` y mirá los PR abiertos.
- Una rama por tarea, desde `main` al día. Nunca se pushea directo a `main`.
- Se mergea solo si quien pidió el trabajo lo pide, y con el CI en verde.
- Commits: `Área: qué cambia`, por ejemplo `Tasa fija: TY30P medido al put de mayo de 2027`.
- La descripción del PR dice qué cambia, qué hay que tener en cuenta (límites y lo que no se pudo probar) y cómo se verificó, con números.

## Tareas con fecha

| Cuándo | Qué |
|---|---|
| Primeros días del mes | Cargar el REM nuevo (`npm run rem:update`). `rem:check` avisa a los 45 días |
| Al sacar del catálogo un bono o una ON que ya venció | Los soberanos, con `npx tsx scripts/catalog-tool.ts prune`, que los pasa enteros a `src/data/matured_bonds.json`. Una ON se mueve a mano, con sus flujos, a `corporate` de ese archivo. Nunca borrarlos: Cartera saca de ahí lo que pagaron. Si falta un soberano, falla `catalogIntegrity.test.ts` |
| Antes de sacar del catálogo un cupón ya pagado | Confirmar que la historia esté guardada. La completa sola `/api/cron/history` cada día hábil; si falló, `npm run history:backfill`, y después con `-- --write`. Sin ese flujo, el backfill no recalcula las TIR anteriores |
| Después de cada licitación del Tesoro | Actualizar `treasury_auctions.json` y dar de alta los bonos nuevos: `npm run treasury:review` los detecta y arma el borrador, `npm run catalog:add` los carga. Después, `npm run stock:update` para el monto en circulación de los que están en pesos: sin eso falla `macroAgenda.test.ts`. Un canje con el BCRA que no informe el monto se anota en `_metadata.exchange` de `outstanding_ars.json` |
| Cuando la Secretaría de Finanzas publica el cronograma de licitaciones del año | Copiar las fechas del PDF en `src/data/macro/treasury_calendar.json`, con el enlace y `until`. Sin eso, la agenda solo muestra una licitación cuando sale el llamado |
| Cuando el BCRA publica su calendario del año, y una vez por trimestre | `npm run calendar:update`: renueva las fechas de respaldo de la vista Macro |
| Una vez por trimestre | `npm run planilla:update`: guarda en el repositorio las planillas de reservas nuevas. Sin esto la app las baja igual, pero depende de que el BCRA responda |
| Una vez por trimestre | `npm run fiscal:update`: guarda en el repositorio los resultados fiscales nuevos. Sin esto la app los lee igual, pero depende de que responda la Secretaría de Hacienda |
| Cuando el FMI publica una revisión del acuerdo | Cargar las metas fiscales en `src/data/macro/fiscalTarget.ts`, con la página del informe, y mirar en el memorando técnico si cambió qué se cuenta (`courtExcluded`). La última cargada es la de junio de 2027: falta la de diciembre, que la fija una revisión de 2027. En `reservesTarget.ts`, las metas de reservas, la última medición, los préstamos cortos sin ubicar (`loansM`) y, en `FUND_FLOWS`, el desembolso y el calendario de pagos al FMI. El sitio del FMI no deja leer el informe solo: hay que bajarlo a mano |
| Cuando salga el decreto que convoca a la elección de 2027 (a mediados de ese año) | Confirmar las fechas de `src/data/macro/election.ts` y poner `runoffConfirmed` en `true` |
| Cuando BYMA publica su calendario del año, y en diciembre con el comunicado de las fiestas | Cargar en `TRADING_ONLY_DAYS` (`calendarAR.ts`) los días con rueda y sin liquidación (24/12, 6/11 y puentes turísticos), con la hora de cierre y la fuente. Un puente va también en `ARG_HOLIDAYS_SET`. Sin eso, ese día la app muestra el mercado cerrado y no guarda la rueda |
| Cuando BYMA, el BCRA o A3 publican su calendario del año | Cargarlo en `src/data/calendar/market_days.json` y sumar el año en `years`. Sin eso, la vista Calendario muestra ese año como estimado y el 24 y el 31/12 por confirmar. Horarios especiales de un día, en `overrides` |
| En diciembre, y cuando la Fed cambia sus fechas | Cargar en `src/data/calendar/global_events.json` y en `market_days.json` (`fed`, `nyse`) el año que se suma: Fed, BLS, BEA, USDA, Copom y feriados de EE.UU. |
| Cuando sale una norma de la CNV, el BCRA o BYMA que cambia cómo se opera | Sumarla a `src/data/calendar/regulatory.json`, con el enlace |
| Cuando la Secretaría de Finanzas publica los datos trimestrales de la deuda, o el BCRA rescata BOPREAL | Actualizar `outstanding_usd.json`: Tesoro, hoja A.1.9; BOPREAL, serie 158 del BCRA. Los títulos en pesos, con `npm run stock:update -- --trimestral` |
| A mediados de marzo, mayo, agosto y noviembre, cuando vencen los plazos de los balances | `npm run issuers:update`: suma los balances nuevos de los emisores de ONs y de las acciones, y rehace `equity_history.json`, los viejos de las bandas de valuación. Mirar los que avisa como descartados o dudosos. Avisa también qué hay que leer del PDF (deuda de YPF, Pampa, Ecogas, Metrogas, Ternium, Transener y TGN, y en estas dos y Metrogas también las inversiones; acciones en circulación de Edenor, Supervielle, Mirgor, BYMA, IRSA y Cresud; resultado de los accionistas de IRSA y Cresud; EBITDA de Central Puerto, Ecogas y Sociedad Comercial del Plata, como resultado operativo más depreciaciones y amortizaciones; participaciones en empresas que no controlan de Ternium y Sociedad Comercial del Plata; inversión en bienes de uso e intangibles de todas las que no son bancos ni BYMA, e intereses pagados si van en financiación; flujo operativo de YPF, y controlar el de Mirgor): se carga en `balance_readings.json` y se corre de nuevo. Sin eso falla `balanceReadings.test.ts`. Después, releer contra el balance nuevo las notas de `src/data/equity/comparability_notes.ts` y ponerles su cierre: sin eso falla `comparables.test.ts`. Si el catálogo suma un emisor, darlo de alta en `src/data/credit/issuers.ts` con su CUIT y su moneda funcional: sin eso falla `cnvFilings.test.ts` |
| Una vez por mes, y después de las asambleas de abril y octubre | `npm run dividends:update`: suma los avisos de dividendos nuevos. Los que deja en cuarentena se leen del PDF y se cargan en `dividend_readings.json`, con el motivo y el enlace, y se corre de nuevo. Nunca cargar una fecha ex que no salga del aviso o de un proveedor con el mismo monto |
| Una vez por mes, con 7 a 8 semanas de demora | `npm run banks:update`: mora, ROE y ROA de los bancos que cotizan. El total del sistema no viene ahí: se copia del Informe de Entidades Financieras del BCRA en `system` de `bank_indicators.json`. Sin eso, la app no compara con el sistema |
| En febrero, mayo, agosto y noviembre, cuando se revisa el MSCI Merval | Cargar la composición nueva en `src/data/equity/index_members.json`: cerrar el período anterior con `to` y sumar el que empieza, con la fuente |
| Al anunciarse un split, un cambio de ratio de CEDEAR o un cambio de código | Cargarlo en `src/data/equity/corporate_actions.json` antes de la fecha efectiva, con el enlace. Un cambio de ratio va también en `cedear_ratios.json`, con la misma fecha: si está en uno solo, falla `cedearCatalog.test.ts` |
| Una vez por mes | `npm run cedears:update`: compara los ratios con las listas de BYMA y Caja de Valores, suma los CEDEARs nuevos y avisa los que cambiaron, que se cargan a mano con su fecha. A un CEDEAR nuevo hay que mirarle el símbolo de afuera (`UNDERLYING` en el script) |
| Una vez por mes; la mayoría presenta a fines de enero, abril, julio y octubre | `npm run us:update`: suma los balances nuevos de las empresas de EE.UU. con CEDEAR y rehace `us_history.json`. Mirar las que avisa sin algún renglón: cambiaron de etiqueta y se corrige en `us_concepts.ts`, contra el balance. Sumar una empresa pide el mismo control. Lo que abren por clase no viene en esos datos: con cada balance nuevo, leer las acciones de Visa y Berkshire y las preferidas de Bank of America, American Express, Boeing, Morgan Stanley y AT&T, y la inversión de ConocoPhillips, Freeport, NextEra y Phillips 66, y cargarlas en `us_readings.json`; sin eso falla `usCompanies.test.ts`. Conviene leer también las acciones de Strategy, IREN, CoreWeave, Satellogic y AST: si no, va el promedio del trimestre, que queda atrás cuando emiten. Con el balance de diciembre, probar las que quedaron afuera (ROADMAP, 9.6): FedEx, Skyworks, International Paper, Sysco, Kimberly-Clark, NovaGold y Tempus. Y con el 10-K, devolverles la depreciación a DuPont y Honeywell en `us_concepts.ts` |
| A mediados de marzo, mayo, agosto y noviembre | `npm run foreign:update`: suma los cierres nuevos de las empresas de otros países con CEDEAR, de Yahoo Finance, controlados contra el balance anual. La que deja de cerrar no se actualiza y el script la avisa: mirar si cambió una etiqueta o si Yahoo se equivoca, y no cambiar la tolerancia. Si la SEC no trae el anual, se lee del balance y se carga en `foreign_readings.json` (hoy ASR, BP, FEMSA, HDFC y XP; las acciones de ASR también). Un cambio de ratio de un ADR va en `sharesPerPaper` de `foreign_companies.ts` |
| Cuando se vende el control de una empresa con papeles en la app, y al cerrar cada balance anual | Actualizar `src/data/credit/groups.json`, con la fuente y la fecha. Una venta firmada que no cerró va en `pending`. Pendientes al 27/12/2026: MetroGAS (de YPF a Edenor) y el 24,99% de YPF Luz |
| Al cambiar una calificación soberana | Actualizar `em_comparables.json` con fuente y fecha |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

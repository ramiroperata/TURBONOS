import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { PortfolioHealthReport } from "@/engine/portfolio/health";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import type { HistoryLoadProgress } from "@/lib/portfolio/historyBatcher";
import type { KnownSplits } from "@/lib/portfolio/splitsStorage";
import type { EquityList } from "@/types/equity";
import type { Ccy, FeedKey, PortfolioBook } from "@/types/portfolio";
import type { BaseCurrency, UnifiedBookState, UnifiedValuationSnapshot } from "@/types/portfolioV2";
import type {
  BondCatalogItem,
  BondValuation,
  LiveFxSnapshot,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
} from "@/types/turbonos";

/** Estado de la historia de precios: la pantalla se muestra igual mientras llega o si falla. */
export interface HistoryState {
  status: "loading" | "ready" | "error";
  /** Lo último que llegó, también mientras se actualiza. */
  panel: ReturnPanel | null;
  /** Los splits que se conocen: los de la historia o, hasta que llega, los de la última vez. */
  splits: KnownSplits;
  /** Avance de descarga cuando hay lotes (> 25 claves). */
  progress?: HistoryLoadProgress | null;
  /** Las que se pidieron y no se pudieron bajar. Las que no tienen historia están en `panel.history.missing`. */
  failedKeys: readonly FeedKey[];
  /** Alguna fuente no contestó: se vuelve a pedir sola en unos minutos. */
  isPartial?: boolean;
}

/** El libro de eventos ya valuado, con la caja. */
export interface PortfolioV2Reading {
  unified: UnifiedBookState;
  snapshot: UnifiedValuationSnapshot;
  health: PortfolioHealthReport;
  cashMode: CashMode;
  baseCurrency: BaseCurrency;
}

/** Lo que recibe cada solapa de Cartera. */
export interface PortfolioTabProps {
  book: PortfolioBook;
  v2: PortfolioV2Reading;
  history: HistoryState;
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  liveFx: LiveFxSnapshot;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  rofexData?: RofexApiResponse | null;
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: EquityList; symbol: string }) => void;
  displayCurrency?: Ccy;
  onDisplayCurrency?: (currency: Ccy) => void;
  /** Abre otra solapa. */
  onOpenTab: (tab: PortfolioTab) => void;
}

export type PortfolioTab = "resumen" | "tenencias" | "rendimiento" | "composicion" | "riesgo" | "cobros" | "operaciones" | "probar";

export type { FeedKey };

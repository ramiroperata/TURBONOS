import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { KnownSplits } from "@/lib/portfolio/splitsStorage";
import type { FeedKey, PortfolioBook } from "@/types/portfolio";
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
}

/** Lo que recibe cada solapa de Cartera. */
export interface PortfolioTabProps {
  book: PortfolioBook;
  history: HistoryState;
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  liveFx: LiveFxSnapshot;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  rofexData?: RofexApiResponse | null;
  onSelectBond: (ticker: string) => void;
  /** Abre otra solapa. */
  onOpenTab: (tab: PortfolioTab) => void;
}

export type PortfolioTab = "resumen" | "tenencias" | "rendimiento" | "composicion" | "riesgo" | "cobros" | "operaciones";

export type { FeedKey };

import type { ResearchFailureCode } from "@/types/research";

/** Falla de una serie, con un texto que se puede mostrar en pantalla. */
export class ResearchFeedError extends Error {
  constructor(
    readonly code: ResearchFailureCode,
    message: string
  ) {
    super(message);
    this.name = "ResearchFeedError";
  }
}

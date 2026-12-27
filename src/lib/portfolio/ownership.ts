/** Quién controla a cada empresa con papeles en la app (`data/credit/groups.json`). Módulo puro y liviano. */
import groupsData from "@/data/credit/groups.json";

export interface GroupMember {
  /** El nombre que usa la app para la ON o la acción. */
  company: string;
  relation: string;
  source: string;
  url: string;
  asOf: string;
  /** Un cambio firmado que todavía no cerró. */
  pending?: string;
}

/** Una participación que no da el control. */
export interface OwnershipLink {
  owner: string;
  company: string;
  relation: string;
  source: string;
  url: string;
  asOf: string;
}

export const OWNERSHIP_GROUPS: ReadonlyArray<{ name: string; companies: readonly GroupMember[] }> = groupsData.groups;
export const OWNERSHIP_LINKS: readonly OwnershipLink[] = groupsData.links;
export const OWNERSHIP_AS_OF = groupsData._metadata.asOf;

const MEMBERS = new Map(OWNERSHIP_GROUPS.flatMap((g) => g.companies.map((c) => [c.company, { group: g.name, member: c }] as const)));

/** null: no comparte control con otra empresa de la app, o no se pudo confirmar. */
export const groupOf = (company: string): string | null => MEMBERS.get(company)?.group ?? null;
export const groupMember = (company: string): GroupMember | null => MEMBERS.get(company)?.member ?? null;

/** Las participaciones entre empresas que están las dos en la cartera. */
export const linksBetween = (companies: ReadonlySet<string>): OwnershipLink[] =>
  OWNERSHIP_LINKS.filter((l) => companies.has(l.owner) && companies.has(l.company));

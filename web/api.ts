// Messages between the page and the optimizer worker.
import type { Goal, Plan, S, Prices } from "../engine/optimizer";
import type { Guide } from "../engine/guide";

export interface TargetOption {
  key: string;             // mod type + side + domain
  label: string;           // readable text of the best tier
  affix: "prefix" | "suffix";
  source: "normal" | "desecrated" | "bloodforged";
  tiers: { id: string; level: number; text: string }[]; // best first
}
export interface BaseInfo { id: string; name: string; itemClass: string; limits: Record<"magic" | "rare", Record<"prefix" | "suffix", number>> }

export type ToWorker =
  | { type: "init"; baseUrl: string }
  | { type: "livePrices"; prices: Record<string, [number, number]>; fetchedAt: string }
  | { type: "targets"; baseId: string; itemLevel: number }
  | { type: "solve"; goal: Goal; basePrice: number; priceOverrides: Record<string, number>; excluded: string[]; markSide: "kept" | "either"; alsoFrom?: S[]; sensitivity: boolean; verifiedOnly: boolean };

export type FromWorker =
  | { type: "ready"; bases: BaseInfo[]; pricesFetchedAt: string | null; prices: Prices }
  | { type: "targets"; options: TargetOption[] }
  | { type: "prices"; prices: Prices; fetchedAt: string; count: number }
  | { type: "progress"; text: string }
  | { type: "solved"; plan: Pick<Plan, "expectedCost" | "policy" | "states" | "uncertain" | "reasons" | "notes" | "converged" | "unknownWeights">; guide: Guide; lowLevel: number; seconds: number; sensitivityPending: boolean; problems: string[] }
  | { type: "sensitivity"; sensitivity: { factor: number; expectedCost: number; start: string }[]; seconds: number }
  | { type: "baseCheck"; current: number; bases: number; checks: { price: number; bases: number; cost: number; start: string; changed: boolean }[] }
  | { type: "error"; message: string };

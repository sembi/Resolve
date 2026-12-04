import { readFileSync } from "node:fs";
import path from "node:path";
import { parseJsonl } from "./sources/csv";
import { repoRoot } from "./sources/fileLoader";
import type { CaseEvent } from "./engine/types";

/**
 * Fixture event player (mirrors fixtures/replay.py). Only events an operator explicitly delivers
 * are exposed to a case; undelivered variants are never read by the investigation or the model.
 */
export const PLAYABLE: Record<string, { label: string; file: string; step: number; description: string; liveAllowed: boolean }[]> = {
  "INV-NQ-11": [
    { label: "Buyer question (NQ)", file: "fixtures/inputs/NQ.jsonl", step: 1, description: "Buyer opens INV-NQ-11 and asks why employee-closed tickets were billed", liveAllowed: true },
    { label: "Retract ACT-801 (identity gap)", file: "fixtures/variants/NQ-identity-gap.jsonl", step: 1, description: "Provisioning retracts the entitlement→workspace link", liveAllowed: true },
    { label: "Confirm ACT-801 (identity restored)", file: "fixtures/variants/NQ-identity-restored.jsonl", step: 1, description: "Provisioning administrator confirms the scoped relationship", liveAllowed: true },
    { label: "Late actor correction NQ-04799", file: "fixtures/variants/NQ-late-actor.jsonl", step: 1, description: "Audit log corrects one ticket's final actor to an employee", liveAllowed: false },
  ],
  "LIN-884": [
    { label: "Buyer question (Grand Pier)", file: "fixtures/inputs/GP.jsonl", step: 1, description: "Hotel reviews the upcoming bill and questions empty-cart pickups", liveAllowed: true },
  ],
};

export function loadPlayable(file: string, step: number): CaseEvent {
  const allowed = Object.values(PLAYABLE).flat().some((p) => p.file === file);
  if (!allowed) throw new Error("Not a playable fixture event");
  const lines = parseJsonl(readFileSync(path.join(/*turbopackIgnore: true*/ repoRoot(), file), "utf8"));
  const e = lines[step - 1] as unknown as CaseEvent;
  if (!e) throw new Error("No such step");
  return e;
}

import { operator } from "@/lib/http";
import { addSlots, advancePool, listPool, poolSummary, retrySlot } from "@/lib/stripe/pool";
export const maxDuration = 60;
export const GET = operator(async () => ({ summary: await poolSummary(), slots: await listPool() }));
/** Operator-only: prepare N judge invoices ahead of judging, then advance them in bounded steps. */
export const POST = operator(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; n?: number; strategy?: string; slot?: string };
  if (b.action === "add") return { created: await addSlots(Number(b.n ?? 1), b.strategy === "cycle_reset" ? "cycle_reset" : "test_clock", "operator") };
  if (b.action === "retry" && b.slot) return retrySlot(String(b.slot));
  return { advanced: await advancePool(), summary: await poolSummary() };
});

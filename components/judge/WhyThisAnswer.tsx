import { Disclosure, Pill } from "../ui";
import type { TurnRecord } from "@/lib/assistant/types";
import { when } from "@/lib/view";

export function turnState(t: TurnRecord, replays: number) {
  const unavailable = /OPENAI_API_KEY not set/.test(t.plan?.error ?? "") || (t.checks?.notes ?? []).some((n) => /OPENAI_API_KEY not set/.test(n));
  const base = t.status === "held_identity" ? { label: "Held before reading usage", tone: "warn" as const }
    : unavailable ? { label: "Model unavailable · template answer", tone: "warn" as const }
      : t.by === "openai" && t.status === "answered" ? { label: `Live model · ${t.model ?? "unknown"}`, tone: "ok" as const }
        : t.status === "fallback" || t.by === "template" ? { label: "Template fallback", tone: "warn" as const }
          : { label: t.status, tone: "neutral" as const };
  return { ...base, replays };
}

/** Private walkthrough: exactly what was sent, which model answered, what was read and which facts the reply cites. */
export default function WhyThisAnswer({ turns, replays }: { turns: TurnRecord[]; replays: Record<number, number> }) {
  if (!turns.length) return <p className="small muted">No answers yet. Ask a question on the buyer invoice; each answer appears here with its evidence.</p>;
  return (
    <div className="stack">
      {turns.map((t, i) => {
        const st = turnState(t, replays[t.id] ?? 0);
        const facts = t.evidence?.flatMap((e) => e.facts) ?? [];
        const cited = new Set(t.checks?.cited ?? []);
        return (
          <Disclosure key={t.id} summary={<span className="small"><b>Q{i + 1}.</b> {t.question.slice(0, 80)}{t.question.length > 80 ? "…" : ""} <Pill tone={st.tone}>{st.label}</Pill>{st.replays ? <Pill tone="neutral">replayed ×{st.replays}, same turn</Pill> : null}</span>}>
            <div className="kv small">
              <div>Exact text sent</div><div className="quote"><div className="qt">{t.question}</div></div>
              <div>Returned model</div><div>{t.by === "openai" ? <span className="mono">{t.model}</span> : <>Template{t.plan?.model ? <> · planned by <span className="mono">{t.plan.model}</span></> : null}</>}</div>
              <div>Tool plan</div><div>{t.plan?.evidence_requests?.length ? t.plan.evidence_requests.map((r, k) => <code key={k} style={{ marginRight: 4 }}>{r.kind}{"ticket_id" in r && r.ticket_id ? `:${r.ticket_id}` : ""}{"clause" in r ? ` ${r.clause}` : ""}</code>) : t.plan?.clarifying_question ? "asked a clarifying question" : "none"}</div>
              <div>Source reads</div><div>{t.evidence?.map((e, k) => <div key={k}>{e.ok ? "✓" : "✗"} {e.activity}{e.refused ? <span className="err"> · {e.refused}</span> : null}</div>) ?? "none"}</div>
              <div>Facts cited</div><div>{facts.filter((f) => !cited.size || cited.has(f.id)).map((f) => <div key={f.id} className="fact"><code>{f.id}</code> {f.text} <span className="tiny faint mono">{f.source}</span></div>)}</div>
              <div>Checks</div><div>{t.checks?.passed ? <Pill tone="ok">every number and ID matches a fact</Pill> : <Pill tone="warn">{t.checks?.problems?.join("; ") || "not passed"}</Pill>}{t.checks?.notes?.map((n, k) => <div key={k} className="tiny muted">{n}</div>)}</div>
              <div>When</div><div>{when(t.created_at)} · case revision {t.revision ?? "—"}</div>
            </div>
          </Disclosure>
        );
      })}
    </div>
  );
}

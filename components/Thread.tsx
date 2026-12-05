import type { ReactNode } from "react";
import Icon from "./Icon";
import RowsTable from "./RowsTable";
import { Disclosure, Pill } from "./ui";
import type { MessageRow } from "@/lib/cases";
import type { TurnRecord } from "@/lib/assistant/types";
import { when } from "@/lib/view";

type Meta = { by?: string; status?: string; model?: string | null; activity?: string[]; display?: { title: string; rows: Record<string, unknown>[] }[]; clauses?: string[]; kind?: string; simulated?: boolean; held_draft?: boolean; problems?: string[] };

const statusText: Record<string, string> = {
  answered: "Answered", clarifying: "Asked a clarifying question", held_identity: "Held: customer match not confirmed",
  needs_review: "Sent to a billing specialist", fallback: "Template answer", working: "Working",
};

function assistantLabel(seller: string, m: Meta) {
  if (m.status === "held_identity") return <>{seller} Billing Assistant · <span className="muted">waiting for a billing specialist</span></>;
  if (m.status === "needs_review") return <>{seller} Billing Assistant · <span className="muted">handed to a billing specialist</span></>;
  if (m.by === "template" && m.status === "fallback") return <>{seller} Billing Assistant · <span className="muted">checked answer from verified facts</span></>;
  if (m.by === "template") return <>{seller} Billing Assistant · <span className="muted">automated answer · template (AI unavailable)</span></>;
  return <>{seller} Billing Assistant · <span className="muted">powered by Resolve</span></>;
}

function EventLine({ m }: { m: MessageRow }) {
  const meta = (m.meta ?? {}) as Meta & { status?: string };
  const tone = meta.kind === "payment" && meta.status === "failed" ? "bad" : "ok";
  return (
    <div className="evline">
      <span className={`evdot ${tone}`}><Icon name={meta.kind === "payment" ? "card" : "check"} size={12} stroke={3} /></span>
      <span>{m.body}</span>{meta.simulated && <Pill tone="sim">simulated</Pill>}
      <span className="tiny faint">{when(m.created_at)}</span>
    </div>
  );
}

/** One conversation, shared by the buyer portal and the analyst workspace. The analyst sees the turn internals. */
export default function Thread({ messages, turns, seller, customer, view, pending }: {
  messages: MessageRow[]; turns: TurnRecord[]; seller: string; customer: string; view: "buyer" | "analyst"; pending?: ReactNode;
}) {
  const turnById = new Map(turns.map((t) => [t.id, t]));
  const visible = messages.filter((m) => view === "analyst" || m.visibility === "buyer");
  return (
    <div className="chat">
      {visible.map((m) => {
        if (m.role === "system") return <EventLine key={m.id} m={m} />;
        const meta = (m.meta ?? {}) as Meta;
        if (m.role === "buyer") return (
          <div key={m.id} className={`msg ${view === "buyer" ? "mine" : "theirs"}`}>
            <div className="msg-meta"><b>{view === "buyer" ? "You" : customer}</b><span>{when(m.created_at)}</span></div>
            <div className="msg-body">{m.subject && <b className="subj">{m.subject}</b>}{m.body}</div>
          </div>
        );
        if (m.role === "analyst") return (
          <div key={m.id} className={`msg ${view === "buyer" ? "theirs" : "mine"}`}>
            <div className="msg-meta"><b>{seller} billing team</b><span>{when(m.created_at)}</span></div>
            <div className="msg-body">{m.subject && <b className="subj">{m.subject}</b>}{m.body}</div>
          </div>
        );
        // assistant
        if (m.visibility === "internal") return (
          <div key={m.id} className="msg theirs internal">
            <div className="msg-meta"><b>Held model draft</b><Pill tone="warn">not sent</Pill></div>
            <div className="msg-body">{m.body}</div>
            {meta.problems && <div className="tiny err" style={{ marginTop: 4 }}>{meta.problems.join(" · ")}</div>}
          </div>
        );
        const t = m.turn_id ? turnById.get(m.turn_id) : undefined;
        return (
          <div key={m.id} className="msg theirs assistant">
            <div className="msg-meta"><span className="avatar"><Icon name="sparkle" size={12} /></span><b>{assistantLabel(seller, meta)}</b><span>{when(m.created_at)}</span></div>
            {!!meta.activity?.length && <div className="activity">{meta.activity.map((a) => <span key={a}><Icon name="check" size={11} stroke={3} />{a}</span>)}</div>}
            <div className="msg-body">{m.body}</div>
            {(!!meta.clauses?.length || !!meta.display?.length) && (
              <Disclosure summary={<span className="small"><Icon name="file" size={13} /> Evidence</span>}>
                {meta.clauses?.map((c) => <div className="quote" key={c}><div className="qt">{c}</div></div>)}
                {meta.display?.map((d) => <div key={d.title}><h4 style={{ marginTop: 8 }}>{d.title}</h4><RowsTable rows={d.rows} /></div>)}
              </Disclosure>
            )}
            {view === "analyst" && t && (
              <Disclosure summary={<span className="small"><Icon name="code" size={13} /> Inspect this answer · {statusText[t.status] ?? t.status}</span>}>
                <div className="kv small">
                  <div>Model</div><div>{t.by === "openai" ? <span className="mono">{t.model}</span> : <>Template{t.model ? <> (planner <span className="mono">{t.model}</span>)</> : null}</>}</div>
                  <div>Question</div><div>{t.question}</div>
                  <div>Intent</div><div>{t.plan?.intent ?? "—"}{t.plan?.by ? <span className="muted"> · planned by {t.plan.by}</span> : null}</div>
                  <div>Evidence requested</div><div>{t.plan?.evidence_requests?.length ? t.plan.evidence_requests.map((r, i) => <code key={i} style={{ marginRight: 4 }}>{JSON.stringify(r)}</code>) : "none"}</div>
                  <div>Reads performed</div><div>{t.evidence?.map((e, i) => <div key={i}>{e.ok ? "✓" : "✗"} {e.activity}{e.refused ? <span className="err"> · {e.refused}</span> : null}</div>) ?? "none"}</div>
                  <div>Source records</div><div className="mono tiny">{[...new Set(t.evidence?.flatMap((e) => e.facts.map((f) => f.source)) ?? [])].map((s) => <div key={s}>{s}</div>)}</div>
                  <div>Checks</div><div>{t.checks?.passed ? <Pill tone="ok">numbers and IDs match the facts</Pill> : <Pill tone="warn">{t.checks?.problems?.join("; ") || "not passed"}</Pill>}{t.checks?.notes?.map((n, i) => <div key={i} className="tiny muted">{n}</div>)}</div>
                  <div>Status</div><div>{statusText[t.status] ?? t.status} · revision {t.revision ?? "—"}</div>
                </div>
              </Disclosure>
            )}
          </div>
        );
      })}
      {pending}
      {!visible.length && !pending && <p className="muted small thread-empty" style={{ textAlign: "center", margin: "18px 0" }}>No messages yet.</p>}
    </div>
  );
}

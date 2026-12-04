import type { ReactNode } from "react";
import Icon from "./Icon";
import type { Funnel, Link, CaseResult } from "@/lib/engine/types";
import { current } from "@/lib/engine/types";
import { nodeIcon, nodeLabel, rel, sourceLabel } from "@/lib/view";

type Tone = "ok" | "warn" | "bad" | "sim" | "info" | "neutral" | "live";

export const Pill = ({ tone = "neutral", dot, children, title }: { tone?: Tone; dot?: boolean; children: ReactNode; title?: string }) =>
  <span className={`pill p-${tone}${dot ? " dot" : ""}`} title={title}>{children}</span>;

export const toneFor = (s: string): Tone =>
  ["resolved", "adjusted", "credit_issued", "verified", "applied", "simulated_applied", "succeeded", "paid", "included"].includes(s) ? "ok"
    : ["identity_hold", "evidence_hold", "retracted", "failed", "unresolved"].includes(s) ? "bad"
      : ["superseded", "excluded", "none", "draft"].includes(s) ? "neutral" : "warn";

export function Callout({ tone = "info", icon, title, children }: { tone?: "info" | "ok" | "warn" | "bad" | "sim"; icon?: string; title?: ReactNode; children?: ReactNode }) {
  const ic = icon ?? { info: "info", ok: "check", warn: "alert", bad: "alert", sim: "flask" }[tone];
  return <div className={`callout ${tone}`}><span className="ci"><Icon name={ic} size={18} /></span><div>{title && <p style={{ marginBottom: children ? 4 : 0 }}><b>{title}</b></p>}{children}</div></div>;
}

export function Card({ title, sub, actions, children, className = "", id }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`card ${className}`} id={id}>
      {(title || actions) && <div className="card-h"><div>{title && <h2>{title}</h2>}{sub && <p>{sub}</p>}</div>{actions && <div className="row">{actions}</div>}</div>}
      <div className="card-b">{children}</div>
    </section>
  );
}

export const Stat = ({ label, value, hint, icon }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon?: string }) =>
  <div className="stat"><div className="stat-l">{icon && <Icon name={icon} size={14} />}{label}</div><div className="stat-v">{value}</div>{hint && <div className="stat-h">{hint}</div>}</div>;

export type StepState = "done" | "current" | "todo" | "blocked";
export function Stepper({ steps }: { steps: { label: string; state: StepState; hint?: ReactNode }[] }) {
  return (
    <ol className="stepper">
      {steps.map((s, i) => (
        <li key={s.label} className={s.state}>
          <span className="dot">{s.state === "done" ? <Icon name="check" size={13} stroke={3} /> : s.state === "blocked" ? <Icon name="x" size={12} stroke={3} /> : i + 1}</span>
          <span className="t">{s.label}</span>{s.hint && <span className="tiny">{s.hint}</span>}
        </li>
      ))}
    </ol>
  );
}

export function Disclosure({ summary, hint, children, open }: { summary: ReactNode; hint?: ReactNode; children: ReactNode; open?: boolean }) {
  return <details className="disc" open={open}><summary>{summary}{hint && <span className="muted small">{hint}</span>}</summary><div className="db">{children}</div></details>;
}

/** Visual usage funnel: totals as bars, removals as dashed red sub-rows with the reason. */
export function FunnelBars({ funnel }: { funnel: Funnel[] }) {
  const max = Math.max(...funnel.map((f) => Math.abs(f.value)), 1);
  const lastPositive = [...funnel].reverse().find((f) => f.value >= 0);
  return (
    <div className="funnel">
      {funnel.map((f) => f.value < 0
        ? <div className="f-row removed" key={f.label}><div><span className="f-label">{f.label}</span>{f.note && <div className="f-note">{f.note}</div>}</div><div className="f-val">−{Math.abs(f.value).toLocaleString()}</div></div>
        : <div className={`f-row${f === lastPositive ? " final" : ""}`} key={f.label}>
            <div><span className="f-label">{f.label}</span>{f.note && <span className="f-note"> · {f.note}</span>}<div className="f-bar"><div className="f-fill" style={{ width: `${(f.value / max) * 100}%` }} /></div></div>
            <div className="f-val">{f.value.toLocaleString()}</div>
          </div>)}
    </div>
  );
}

/** "How we matched this customer": the authorizing path as a vertical chain of records. */
/** The links shown in the chain: the verified path, or — on a hold — the path extended through connected links up to the failed scope link. */
export function chainLinks(identity: CaseResult["identity"]): Link[] {
  const byKey = new Map(identity.links.map((l) => [l.key, l]));
  const chain = identity.path.map((k) => byKey.get(k)).filter(Boolean) as Link[];
  if (identity.status !== "hold") return chain;
  const used = new Set(chain.map((l) => l.key));
  for (let i = 0; i < 6; i++) {
    const tail = chain.at(-1)?.to.id;
    const next = identity.links.filter((l) => !used.has(l.key) && l.from.id === tail).sort((a, b) => Number(!!b.authorizesScope) - Number(!!a.authorizesScope))[0];
    if (!next) break;
    chain.push(next); used.add(next.key);
    if (next.authorizesScope) break;
  }
  return chain;
}

export function IdentityChain({ identity }: { identity: CaseResult["identity"] }) {
  const chain = chainLinks(identity);
  if (!chain.length) return null;
  const nodes = [chain[0].from, ...chain.map((l) => l.to)];
  return (
    <div className="chain">
      {nodes.map((n, i) => {
        const inbound = i > 0 ? chain[i - 1] : undefined;
        const v = inbound ? current(inbound) : undefined;
        const bad = v && v.status !== "verified";
        const isGoal = i === nodes.length - 1;
        return (
          <div key={`${n.type}:${n.id}:${i}`}>
            {inbound && v && (
              <div className={`edge ${bad ? "bad" : "ok"}`}>
                <span className="rel">{rel(inbound.rel)}</span>
                {" · "}<Pill tone={toneFor(v.status)}>{v.status} v{v.version}</Pill>
                {" "}<span className="small">source: {sourceLabel(v.source)}{v.confirmedBy ? ` · confirmed by ${v.confirmedBy}` : ""}</span>
                <Disclosure summary={<span className="small">Why we trust this link</span>}>
                  <p className="small">{v.note}</p>
                  <p className="tiny muted mono">record {v.sourceRecord} · version {v.sourceVersion}{v.effectiveFrom ? ` · effective ${v.effectiveFrom}${v.effectiveThrough ? `–${v.effectiveThrough}` : ""}` : ""}</p>
                  {inbound.versions.length > 1 && <ul className="timeline" style={{ marginTop: 8 }}>{inbound.versions.map((x) => <li key={x.version} className={x.status === "verified" ? "t-ok" : x.status === "retracted" ? "t-bad" : "t-muted"}><div className="tt">v{x.version} {x.status}</div><div className="tm">{x.at} · {x.note}</div></li>)}</ul>}
                </Disclosure>
              </div>
            )}
            <div className={`node${isGoal ? (bad || identity.status === "hold" ? " held" : " goal") : ""}`}>
              <span className="ico"><Icon name={nodeIcon(n.type)} size={18} /></span>
              <div style={{ minWidth: 0 }}><div className="nt">{nodeLabel(n.type)}</div><div className="nn">{n.label && n.label !== "fixture bill" ? n.label : n.id}</div>{n.label && n.label !== "fixture bill" && <div className="nid">{n.id}</div>}</div>
              {isGoal && <Pill tone={identity.status === "hold" ? "bad" : "ok"} dot>{identity.status === "hold" ? "Not confirmed" : "Usage scope"}</Pill>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function MoneySummary({ cells }: { cells: { label: string; value: ReactNode; hint?: ReactNode; kind?: "strike" | "neg" | "key" }[] }) {
  return <div className="money">{cells.map((c) => <div key={c.label} className={c.kind ?? ""}><div className="l">{c.label}</div><div className="v">{c.value}</div>{c.hint && <div className="h">{c.hint}</div>}</div>)}</div>;
}

export function Bubble({ me, who, at, subject, children }: { me?: boolean; who: ReactNode; at?: ReactNode; subject?: ReactNode; children: ReactNode }) {
  return <div className={`bubble-wrap${me ? " me" : ""}`}><div className="bubble-meta"><b>{who}</b>{at && <span>{at}</span>}</div><div className={`bubble${me ? " me" : ""}`}>{subject && <span className="subj">{subject}</span>}{children}</div></div>;
}

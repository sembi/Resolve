"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

type Example = { title: string; subtitle: string; source: string; row_key: string; record: unknown };
export type ConnectorView = { key: string; label: string; system: string; description: string; connected: boolean; counts: { label: string; n: number }[]; examples: Example[]; note?: string };
type Linked = { agreement: string; names: { system: string; name: string; source: string; row_key: string }[]; covers: { name: string; detail: string; source: string; row_key: string } | null };

export default function Connect({ vendor, connectors: given, linked, nextHref, graph=false, scope }: { vendor: string; connectors: ConnectorView[]; linked: Linked | null; nextHref: string; graph?: boolean; scope?: { counted: string; excluded: string[] } | null }) {
  // Stripe first: the page tells the judge to start there.
  const connectors = [...given].sort((a, b) => Number(b.key === "stripe") - Number(a.key === "stripe"));
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<{ title: string; record: unknown } | null>(null);
  const all = connectors.every((c) => c.connected);
  const post = async (body: unknown, label: string) => {
    setBusy(label); setErr("");
    const r = await fetch(`/api/w/${vendor}/connect`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) setErr(j.error ?? `HTTP ${r.status}`);
    setBusy(""); router.refresh();
  };
  const openRecord = async (title: string, source: string, key: string) => {
    const r = await fetch(`/api/w/${vendor}/record?source=${encodeURIComponent(source)}&key=${encodeURIComponent(key)}`);
    const j = await r.json().catch(() => ({}));
    setOpen({ title, record: r.ok ? j.data : { error: j.error } });
  };
  const summary = linked && (() => {
    const [a, b, ...rest] = linked.names;
    const rec = (n: { system: string; name: string; source: string; row_key: string }) => <button className="link" onClick={() => openRecord(`${n.system} · ${n.name}`, n.source, n.row_key)}>{n.name}</button>;
    return (
      <p className="lead">
        {a && <>{rec(a)} in {a.system}</>}{b && <> is {rec(b)} in the {b.system}.</>}
        {rest.map((n) => <span key={n.system}> {n.system === "CRM" ? <>Sales calls it {rec(n)}.</> : <>The {n.system} record is {rec(n)}.</>}</span>)}
        {linked.covers && <> Its signed agreement covers <button className="link" onClick={() => openRecord(linked.covers!.name, linked.covers!.source, linked.covers!.row_key)}>{linked.covers.name}</button>.</>}
      </p>
    );
  })();
  return (
    <div className="stack">
      <div className="status-line"><span className="pill p-sim dot">Simulated connections · sample records</span> Each source exposes preloaded fixture records to your workspace only. Nothing outside this demo is contacted.</div>
      {!graph && <section className="card"><div className="card-b stack">
          <h1>Connect your tools</h1>
          <p>Start with Stripe to see an invoice. Add the sources your team uses to investigate charges and follow up with buyers.</p>
          <div className="row">{all
            ? <a className="btn btn-lg" href={nextHref}>Open Collections →</a>
            : <><button className="btn-lg" disabled={!!busy} onClick={()=>post({all:true},"all")}>{busy === "all" ? <span className="spin" /> : null}Connect demo sources</button><a className="small" href={nextHref}>or open Collections with what is connected</a></>}</div>
        </div></section>}
      {graph && !linked && <div className="card"><div className="card-b"><h2>Trace the customer match</h2><p>Connect billing, customer records and the agreement first. Relaydesk checks provisioning and can add a Salesforce alias. Tideway uses its dispatch directory.</p><a href={`/w/${vendor}?step=connect`}>Choose sources</a></div></div>}
      {err && <p className="err small">{err}</p>}
      {graph && linked && (
        <section className="card linked">
          <div className="card-b stack">
            <div className="tiny muted">Customer context graph</div>
            {scope && <div className="scope-line"><span className="pill p-ok dot">{scope.counted} counted</span>{scope.excluded.map((x) => <span key={x} className="pill p-neutral dot">{x} excluded · separate agreement</span>)}</div>}
            {summary}
            <div className="account-graph" aria-label="Source records linked to the signed agreement">
              {linked.names.map(n => <button key={n.source} className="graph-node" onClick={() => openRecord(n.name,n.source,n.row_key)}><small>{n.system}</small><strong>{n.name}</strong><span>{n.row_key}</span></button>)}
              <div className="graph-join">Linked by signed agreement <b>{linked.agreement}</b></div>
              {linked.covers && <button className="graph-node coverage" onClick={() => openRecord(linked.covers!.name,linked.covers!.source,linked.covers!.row_key)}><small>Authorized operational scope</small><strong>{linked.covers.name}</strong><span>{linked.covers.detail}</span></button>}
            </div>
            <div className="row"><a className="btn btn-lg" href={nextHref}>Open Collections →</a></div>
          </div>
        </section>
      )}
      {!graph && <section>
        <div className="conn-grid">
          {connectors.map((c) => (
            <section key={c.key} className={`card conn ${c.connected ? "on" : ""}`}>
              <div className="card-b">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <div><b>{c.label}</b> <span className="tiny muted">{c.system}</span></div>
                  {c.connected ? <span className="pill p-ok dot">Connected</span> : <button className="secondary" disabled={!!busy} onClick={() => post({ key: c.key }, c.key)}>{busy === c.key ? <span className="spin" /> : null}Connect</button>}
                </div>
                <p className="small muted">{c.description}</p>
                {c.note && <p className="small">{c.note}</p>}
                {c.connected && <>
                  <div className="tiny muted">{c.counts.map((x) => `${x.n.toLocaleString()} ${x.label}`).join(" · ")}</div>
                  {c.examples.map((e) => (
                    <button key={e.row_key} className="example" onClick={() => setOpen({ title: e.title, record: e.record })}>
                      <b>{e.title}</b><span className="small muted">{e.subtitle}</span><span className="tiny mono faint">{e.source} · {e.row_key}</span>
                    </button>
                  ))}
                </>}
              </div>
            </section>
          ))}
        </div>
      </section>}
      {open && (
        <div className="modal" role="dialog" aria-modal="true" aria-label={open.title} onClick={() => setOpen(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: "space-between" }}><b>{open.title}</b><button className="secondary" onClick={() => setOpen(null)}>Close</button></div>
            <p className="tiny muted">Original record, as imported. Field names and IDs are unchanged.</p>
            <pre>{JSON.stringify(open.record, null, 2)}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

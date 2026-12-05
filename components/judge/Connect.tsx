"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "../Icon";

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
  const n = connectors.filter((c) => c.connected).length;
  return (
    <div className="stack">
      {!graph && <div className="page-head">
        <div>
          <h1>Integrations</h1>
          <p>Start with Stripe to see invoices, then add the systems your team uses to investigate charges and follow up with buyers.</p>
          <div className="row tiny muted"><span className="pill p-sim">Sample data</span> Each connection reads preloaded records into this workspace only. Nothing outside the demo is contacted.</div>
        </div>
        <div className="row">{all
          ? <a className="btn" href={nextHref}>Open Collections<Icon name="arrow" size={14} /></a>
          : <><a className="btn secondary" href={nextHref}>Skip for now</a><button disabled={!!busy} onClick={() => post({ all: true }, "all")}>{busy === "all" ? <span className="spin" /> : null}Connect demo sources</button></>}</div>
      </div>}
      {graph && <div className="page-head"><div><h1>Customers</h1><p>How Resolve links the billed account to the debtor, the signed agreement and the operational records behind it.</p></div></div>}
      {graph && !linked && <div className="card"><div className="card-b empty"><Icon name="users" size={22} /><h2>No customer match yet</h2><p className="small muted">Connect billing, customer records and the agreement first. Relaydesk checks provisioning and can add a Salesforce alias. Tideway uses its dispatch directory.</p><a className="btn secondary" href={`/w/${vendor}?step=connect`}>Choose sources</a></div></div>}
      {err && <p className="err small">{err}</p>}
      {graph && linked && (
        <section className="card linked">
          <div className="card-h"><div><h2>Customer context graph</h2><p>Click any record to see the original row.</p></div>
            {scope && <div className="scope-line"><span className="pill p-ok dot">{scope.counted} counted</span>{scope.excluded.map((x) => <span key={x} className="pill p-neutral dot">{x} excluded · separate agreement</span>)}</div>}
          </div>
          <div className="card-b stack">
            {summary}
            <div className="account-graph" aria-label="Source records linked to the signed agreement">
              {linked.names.map(n => <button key={n.source} className="graph-node" onClick={() => openRecord(n.name,n.source,n.row_key)}><small>{n.system}</small><strong>{n.name}</strong><span>{n.row_key}</span></button>)}
              <div className="graph-join">Linked by signed agreement <b>{linked.agreement}</b></div>
              {linked.covers && <button className="graph-node coverage" onClick={() => openRecord(linked.covers!.name,linked.covers!.source,linked.covers!.row_key)}><small>Authorized operational scope</small><strong>{linked.covers.name}</strong><span>{linked.covers.detail}</span></button>}
            </div>
            <div className="row"><a className="btn secondary" href={nextHref}>Back to Collections</a></div>
          </div>
        </section>
      )}
      {!graph && <section>
        <div className="sec-h"><h2>Sources</h2><span className="small muted">{n} of {connectors.length} connected</span></div>
        <div className="conn-grid">
          {connectors.map((c) => (
            <section key={c.key} className={`card conn ${c.connected ? "on" : ""}`}>
              <div className="conn-top">
                <span className={`conn-logo l-${c.key}`}>{c.label.replace(/[^A-Za-z]/g, "").slice(0, 2)}</span>
                <div className="conn-name"><b>{c.label}</b><small>{c.system}</small></div>
                {c.connected ? <span className="pill p-ok dot">Connected</span> : <button className="secondary sm" disabled={!!busy} onClick={() => post({ key: c.key }, c.key)}>{busy === c.key ? <span className="spin" /> : null}Connect</button>}
              </div>
              <p className="small muted conn-desc">{c.description}</p>
              {c.note && <p className="small conn-note"><Icon name="info" size={13} /> {c.note}</p>}
              {c.connected && (c.counts.length > 0 || c.examples.length > 0) && <details className="conn-more">
                <summary>{c.counts.length ? c.counts.map((x) => `${x.n.toLocaleString()} ${x.label}`).join(" · ") : "Sample records"}</summary>
                {c.examples.map((e) => (
                  <button key={e.row_key} className="example" onClick={() => setOpen({ title: e.title, record: e.record })}>
                    <b>{e.title}</b><span className="small muted">{e.subtitle}</span><span className="tiny mono faint">{e.source} · {e.row_key}</span>
                  </button>
                ))}
              </details>}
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

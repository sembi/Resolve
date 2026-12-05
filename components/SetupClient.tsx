"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const mask = (id?: string) => (id ? `${id.slice(0, 9)}…${id.slice(-4)}` : "");
async function post(url: string, body: unknown = {}) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}
const Badge = ({ ok, warn, children }: { ok?: boolean; warn?: boolean; children: React.ReactNode }) => <span className={`pill dot ${ok ? "p-ok" : warn ? "p-warn" : "p-bad"}`}>{children}</span>;
type StepState = "done" | "current" | "todo";
function Step({ n, state, title, sub, children }: { n: number; state: StepState; title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className={`vstep ${state}`}>
      <span className="vdot">{state === "done" ? "✓" : n}</span>
      <section className="card"><div className="card-h"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{state === "done" ? <span className="pill p-ok">Done</span> : state === "current" ? <span className="pill p-info">Next</span> : null}</div><div className="card-b">{children}</div></section>
    </li>
  );
}

export default function SetupClient() {
  const [s, setS] = useState<Any | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [strategy, setStrategy] = useState("test_clock");
  const stop = useRef(false);
  const load = useCallback(async () => {
    const r = await fetch("/api/setup/status", { cache: "no-store" });
    const j = await r.json();
    if (!r.ok) setErr(j.error); else setS(j);
    return j;
  }, []);
  useEffect(() => { load(); return () => { stop.current = true; }; }, [load]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setErr("");
    try { await fn(); } catch (e) { setErr(`${label}: ${(e as Error).message}`); }
    await load(); setBusy("");
    window.dispatchEvent(new Event("resolve:setup-changed"));
  };
  const importAll = (force = false) => run("Import", async () => {
    for (let i = 0; i < 40 && !stop.current; i++) { const r = await post("/api/setup/import", { force }); await load(); if (r.done) break; }
    await post("/api/setup/seed");
  });
  const prepLoop = async () => {
    for (let i = 0; i < 400 && !stop.current; i++) {
      const p = await post("/api/setup/prepare", { action: "advance" });
      await load();
      if (p.status === "done" || p.status === "failed") return;
      if (p.status === "waiting") await new Promise((r) => setTimeout(r, 5000));
    }
  };

  if (!s) return <p className="muted">{err || "Loading status…"}</p>;
  const c = s.config ?? {};
  const migrated = !!s.db?.schema_version && s.db.schema_version >= (s.db.expected_version ?? 1);
  const imported = s.import?.cursor?.done;
  const counts: Record<string, number> = Object.fromEntries((s.import?.counts ?? []).map((x: Any) => [x.source, Number(x.n)]));
  const acct = s.account_check as Any | undefined;
  const prep = s.prepare as Any | undefined;
  const origin = typeof location !== "undefined" ? location.origin : "";
  const cases = (s.cases ?? []) as Any[];

  const cfgOk = !!c.DATABASE_URL && c.DEMO_ADMIN_SECRET === "set" && ["secret_test", "restricted_test"].includes(c.STRIPE_SECRET_KEY) && c.STRIPE_EXPECTED_ACCOUNT_ID === "set";
  const prepDone = !!s.bound_invoice && (!prep || prep.status === "done");
  const hooks = (s.webhooks ?? []) as Any[];
  const order: [string, boolean][] = [["cfg", cfgOk], ["db", migrated], ["data", !!imported], ["acct", !!acct?.ok], ["inv", prepDone], ["hook", c.STRIPE_WEBHOOK_SECRET === "set" && hooks.length > 0], ["roles", false]];
  const firstOpen = order.find(([, d]) => !d)?.[0];
  const stateOf = (k: string): StepState => (order.find(([x]) => x === k)![1] ? "done" : k === firstOpen ? "current" : "todo");
  const Cfg = ({ name, ok, warn, value, hint }: { name: string; ok: boolean; warn?: boolean; value: React.ReactNode; hint?: string }) =>
    <div title={hint}><code>{name}</code><Badge ok={ok} warn={warn}>{value}</Badge></div>;

  return (
    <>
      {err && <div className="callout bad"><span className="ci">!</span><div><b>Something went wrong</b><p className="small">{err}</p></div></div>}
      {busy && <div className="callout"><span className="ci"><span className="spin" /></span><div><b>Working: {busy}…</b><p className="small">You can leave and come back. Progress is saved on the server.</p></div></div>}

      <ol className="vsteps">
        <Step n={1} state={stateOf("cfg")} title="Check configuration" sub="Read-only. Values are entered only in Vercel → Settings → Environment Variables (Production), followed by a redeploy.">
          <div className="cfg">
            <Cfg name="DATABASE_URL" ok={!!c.DATABASE_URL} value={c.DATABASE_URL ? "set" : "missing"} />
            <Cfg name="DEMO_ADMIN_SECRET" ok={c.DEMO_ADMIN_SECRET === "set"} value={c.DEMO_ADMIN_SECRET} />
            <Cfg name="STRIPE_SECRET_KEY" ok={c.STRIPE_SECRET_KEY === "secret_test" || c.STRIPE_SECRET_KEY === "restricted_test"} value={c.STRIPE_SECRET_KEY} hint="Only sk_test_ / rk_test_ keys are accepted" />
            <Cfg name="STRIPE_EXPECTED_ACCOUNT_ID" ok={c.STRIPE_EXPECTED_ACCOUNT_ID === "set"} value={c.STRIPE_EXPECTED_ACCOUNT_ID} />
            <Cfg name="STRIPE_WEBHOOK_SECRET" ok={c.STRIPE_WEBHOOK_SECRET === "set"} warn={c.STRIPE_WEBHOOK_SECRET === "missing"} value={c.STRIPE_WEBHOOK_SECRET} />
            <Cfg name="OPENAI_API_KEY" ok={!!c.OPENAI_API_KEY} warn={!c.OPENAI_API_KEY} value={c.OPENAI_API_KEY ? `set · ${c.OPENAI_MODEL}` : "missing · fallback"} />
          </div>
        </Step>

        <Step n={2} state={stateOf("db")} title="Create the database tables" sub="Creates the Postgres schema. Safe to re-run.">
          <div className="row">
            {s.db?.connected ? <Badge ok>connected</Badge> : <Badge>{s.db?.error ?? "not connected"}</Badge>} {migrated ? <Badge ok>schema v{s.db.schema_version}</Badge> : s.db?.schema_version ? <Badge warn>schema v{s.db.schema_version}, this build needs v{s.db.expected_version}</Badge> : <Badge warn>not migrated</Badge>}
            <button className={migrated ? "secondary" : ""} disabled={!!busy || !s.db?.connected} onClick={() => run("Migrate", () => post("/api/setup/migrate"))}>{migrated ? "Re-run migration" : "Migrate database"}</button>
          </div>
        </Step>

        <Step n={3} state={stateOf("data")} title="Load the simulation data" sub="Imports the packaged source records (CRM, ERP, contracts, product and dispatch extracts) into Postgres in resumable batches, then creates the two disputes.">
          <div className="row" style={{ marginBottom: 12 }}>
            <button className={imported ? "secondary" : ""} disabled={!!busy || !migrated} onClick={() => importAll()}>{imported ? "Re-check import and cases" : "Load simulation data"}</button>
            {imported && s.dataset?.packaged && s.import?.cursor?.dataset_version !== s.dataset.packaged && <button disabled={!!busy} onClick={() => { if (confirm("Import the dataset version packaged with this build? Existing cases, approvals and payments are kept.")) importAll(true); }}>Import new dataset version</button>}
            {imported ? <Badge ok>import complete</Badge> : <Badge warn>pending</Badge>}
            {cases.length ? <Badge ok>{cases.filter((x) => x.kind !== "whatif").length} threads</Badge> : null}
            <span className="tiny muted">Dataset {s.import?.cursor?.dataset_version ?? "imported before versioning"}{s.dataset?.packaged && s.import?.cursor?.dataset_version !== s.dataset.packaged ? ` · this build packages ${s.dataset.packaged}` : ""}. Loading again skips an already-imported version.</span>
          </div>
          <details className="disc"><summary>Rows per source <span className="muted small">{(s.sources ?? []).length} sources</span></summary><div className="db"><div className="tablewrap"><table className="rows"><thead><tr><th>Source</th><th className="right">Rows</th></tr></thead><tbody>
            {(s.sources ?? []).map((x: Any) => <tr key={x.name}><td>{x.label} <span className="muted tiny mono">{x.name}</span></td><td className="right">{(counts[x.name] ?? 0).toLocaleString()}</td></tr>)}
          </tbody></table></div></div></details>
        </Step>

        <Step n={4} state={stateOf("acct")} title="Verify the Stripe test account" sub="Read-only. Every Stripe write repeats this check on the server and stops on any mismatch.">
          {acct && <div className="row" style={{ marginBottom: 12 }}>
            {acct.ok ? <Badge ok>verified</Badge> : <Badge>not verified</Badge>} <span className="small">key <code>{acct.key_kind}</code></span>
            {acct.account_id && <><span className="small">account <code>{mask(acct.account_id)}</code></span>{acct.matches ? <Badge ok>matches expected ID</Badge> : <><Badge>mismatch</Badge><span className="small">expected <code>{mask(acct.expected_account_id)}</code></span></>}</>}
            <span className="tiny muted">checked {acct.checked_at}</span>
          </div>}
          {acct?.reason && <p className="err small">{acct.reason}</p>}
          <button className={acct?.ok ? "secondary" : ""} disabled={!!busy || !migrated} onClick={() => run("Account check", () => post("/api/setup/stripe-check"))}>Verify Stripe account</button>
        </Step>

        <Step n={5} state={stateOf("inv")} title="Prepare the demo invoice" sub="Writes to the Stripe sandbox. Creates a usage meter and a $2 metered price, plus a customer and subscription. Reports the 6,000 outbox units as meter events and waits for Stripe to aggregate them. Then closes the period and finalizes a real OPEN invoice. Never runs on page load.">
          {s.bound_invoice && prep?.status === "done" && <div className="callout ok"><span className="ci">✓</span><div><b>Invoice ready: {prep.invoice_number ?? s.bound_invoice.stripe_id}</b><p className="small">{prep.message}</p>
            <div className="row"><a className="btn secondary" href={`https://dashboard.stripe.com/test/invoices/${s.bound_invoice.stripe_id}`} target="_blank">View in Stripe</a>{prep.hosted_invoice_url && <a className="btn secondary" href={prep.hosted_invoice_url} target="_blank">Hosted invoice page</a>}</div></div></div>}
          {prep && prep.status !== "done" && <div className={`callout ${prep.status === "failed" ? "bad" : ""}`}><span className="ci">{prep.status === "failed" ? "!" : <span className="spin" />}</span><div><b>Run {prep.run_id} · step {prep.step} · {prep.status}</b><p className="small">{prep.message}</p></div></div>}
          {prep && <details className="disc"><summary>Run log <span className="muted small">{prep.log?.length} entries · {prep.strategy}</span></summary><div className="db"><pre>{(prep.log ?? []).map((l: Any) => `${l.at}  ${l.msg}`).join("\n")}</pre></div></details>}
          <div className="row" style={{ marginTop: 8 }}>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value)} style={{ width: "auto" }}>
              <option value="test_clock">Test clock (default)</option>
              <option value="cycle_reset">Billing-cycle reset (fallback)</option>
            </select>
            {!s.bound_invoice && <button disabled={!!busy || !acct?.ok || !imported || (prep && prep.status !== "failed")} onClick={() => run("Prepare invoice", async () => { await post("/api/setup/prepare", { action: "start", strategy }); await prepLoop(); })}>Prepare demo invoice</button>}
            {prep && (prep.status === "working" || prep.status === "waiting") && <button className="secondary" disabled={!!busy} onClick={() => run("Prepare invoice", prepLoop)}>Resume</button>}
            {prep?.status === "failed" && <button className="secondary" disabled={!!busy} onClick={() => run("Retry", async () => { await post("/api/setup/prepare", { action: "retry" }); await prepLoop(); })}>Retry failed step</button>}
            {(prep || s.bound_invoice) && <button className="secondary" disabled={!!busy || !acct?.ok} onClick={() => { if (confirm("Start a fresh sandbox run? The current invoice binding is replaced (old Stripe objects stay in the sandbox).")) run("Fresh run", async () => { await post("/api/setup/prepare", { action: "start", strategy, force: true }); await prepLoop(); }); }}>Start a fresh run</button>}
          </div>
        </Step>

        <li className="vstep"><span className="vdot">5b</span><section className="card"><div className="card-h"><div><h2>Prepare judge invoices</h2><p>Each judge's Relaydesk workspace claims one verified, open sandbox invoice of its own when the judge opens the AR step. Prepare one per expected judge before judging. Each takes a few minutes (test clock and usage aggregation). Never runs on page load.</p></div></div><div className="card-b"><PoolPanel disabled={!!busy || !acct?.ok || !imported} strategy={strategy} /></div></section></li>

        <Step n={6} state={stateOf("hook")} title="Receive Stripe webhooks" sub={<>In the same Stripe test account, add the endpoint <code>{origin}/api/stripe/webhook</code> for <code>invoice.paid</code>, <code>invoice.payment_succeeded</code> and <code>invoice.payment_failed</code>. Then set <code>STRIPE_WEBHOOK_SECRET</code> in Vercel and redeploy.</>}>
          <div className="row" style={{ marginBottom: 10 }}>{c.STRIPE_WEBHOOK_SECRET === "set" ? <Badge ok>signing secret set</Badge> : <Badge warn>signing secret missing</Badge>}<span className="small muted">{hooks.length ? `${hooks.length} signed events received` : "No signed events yet. They arrive when the buyer pays."}</span></div>
          {!!hooks.length && <div className="tablewrap"><table className="rows"><thead><tr><th>Event</th><th>Type</th><th>Received</th><th>Outcome</th></tr></thead><tbody>
            {hooks.map((w) => <tr key={w.event_id}><td><code>{w.event_id}</code></td><td>{w.type}</td><td>{w.received_at}</td><td className="small">{JSON.stringify(w.outcome)}</td></tr>)}
          </tbody></table></div>}
        </Step>

        <Step n={7} state={stateOf("roles")} title="Open the two roles" sub="Use two browser tabs: one as the AR analyst (this session) and one as the buyer (a private link that can only read and ask about its own bill).">
          <div className="stack">
            <div className="row"><a className="btn" href="/analyst">Open the disputes queue (analyst)</a></div>
            {cases.filter((x) => !x.parent_case_id).map((x) => <div key={x.id} className="row" style={{ justifyContent: "space-between", padding: "8px 12px", background: "var(--code)", borderRadius: 7 }}><span className="small"><b>{x.label.split(" · ").slice(0, 2).join(" · ")}</b> <span className="muted">{x.invoice_ref}</span></span><a className="btn secondary" href={`/buyer/${x.buyer_token}`} target="_blank">Open buyer view ↗</a></div>)}
          </div>
        </Step>
      </ol>
    </>
  );
}

function PoolPanel({ disabled, strategy }: { disabled: boolean; strategy: string }) {
  const [p, setP] = useState<Any | null>(null);
  const [n, setN] = useState(3);
  const [msg, setMsg] = useState("");
  const [running, setRunning] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch("/api/setup/pool", { cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (r.ok) setP(j); else setMsg(j.error ?? `HTTP ${r.status}`);
    return j;
  }, []);
  useEffect(() => { load(); }, [load]);
  const loop = async () => {
    setRunning(true); setMsg("");
    try {
      for (let i = 0; i < 600; i++) {
        const r = await post("/api/setup/pool", { action: "advance" });
        await load();
        if (!r.advanced?.length) break;
        if (r.advanced.every((x: Any) => x.status === "waiting")) await new Promise((res) => setTimeout(res, 5000));
      }
    } catch (e) { setMsg((e as Error).message); }
    setRunning(false);
  };
  const sum = p?.summary ?? {};
  return (
    <div className="stack">
      <div className="row">
        <Badge ok={sum.ready > 0} warn={!sum.ready}>{sum.ready ?? 0} ready</Badge>
        <span className="small muted">{sum.preparing ?? 0} preparing · {sum.claimed ?? 0} claimed by judges · {sum.failed ?? 0} failed</span>
      </div>
      <div className="row">
        <input type="number" min={1} max={20} value={n} onChange={(e) => setN(Number(e.target.value))} style={{ width: 80 }} aria-label="Number of invoices" />
        <button disabled={disabled || running} onClick={async () => { try { await post("/api/setup/pool", { action: "add", n, strategy }); await loop(); } catch (e) { setMsg((e as Error).message); } }}>Prepare {n} judge invoice{n === 1 ? "" : "s"}</button>
        {(sum.preparing ?? 0) > 0 && <button className="secondary" disabled={running} onClick={loop}>{running ? "Working…" : "Resume preparing"}</button>}
      </div>
      {msg && <p className="err small">{msg}</p>}
      {!!p?.slots?.length && <div className="tablewrap"><table className="rows"><thead><tr><th>Slot</th><th>Status</th><th>Step</th><th>Invoice</th><th></th></tr></thead><tbody>
        {p.slots.map((x: Any) => <tr key={x.slot}><td className="mono tiny">{x.slot}</td><td>{x.status}</td><td className="small">{x.step} · {x.message}</td><td className="mono tiny">{x.invoice_number ?? (x.invoice_id ? mask(x.invoice_id) : "")}</td>
          <td>{x.status === "failed" && <button className="secondary" onClick={async () => { await post("/api/setup/pool", { action: "retry", slot: x.slot }); await loop(); }}>Retry</button>}</td></tr>)}
      </tbody></table></div>}
    </div>
  );
}

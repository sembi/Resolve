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
const Badge = ({ ok, warn, children }: { ok?: boolean; warn?: boolean; children: React.ReactNode }) => <span className={`badge ${ok ? "b-ok" : warn ? "b-warn" : "b-bad"}`}>{children}</span>;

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
  };
  const importAll = () => run("Import", async () => {
    for (let i = 0; i < 40 && !stop.current; i++) { const r = await post("/api/setup/import"); await load(); if (r.done) break; }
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
  const migrated = !!s.db?.schema_version;
  const imported = s.import?.cursor?.done;
  const counts: Record<string, number> = Object.fromEntries((s.import?.counts ?? []).map((x: Any) => [x.source, Number(x.n)]));
  const acct = s.account_check as Any | undefined;
  const prep = s.prepare as Any | undefined;
  const origin = typeof location !== "undefined" ? location.origin : "";
  const cases = (s.cases ?? []) as Any[];

  return (
    <>
      {err && <div className="banner b-bad">{err}</div>}
      {busy && <div className="banner b-warn">Working: {busy}… (you can leave and return; progress is stored server-side)</div>}

      <div className="panel">
        <div className="step"><div className="num">1</div><div>
          <h2>Configuration (read-only)</h2>
          <table><tbody>
            <tr><td>DATABASE_URL</td><td><Badge ok={c.DATABASE_URL}>{c.DATABASE_URL ? "set" : "missing"}</Badge></td></tr>
            <tr><td>DEMO_ADMIN_SECRET</td><td><Badge ok={c.DEMO_ADMIN_SECRET === "set"}>{c.DEMO_ADMIN_SECRET}</Badge></td></tr>
            <tr><td>STRIPE_SECRET_KEY</td><td><Badge ok={c.STRIPE_SECRET_KEY === "secret_test" || c.STRIPE_SECRET_KEY === "restricted_test"}>{c.STRIPE_SECRET_KEY}</Badge> <span className="muted small">only sk_test_ / rk_test_ are accepted</span></td></tr>
            <tr><td>STRIPE_EXPECTED_ACCOUNT_ID</td><td><Badge ok={c.STRIPE_EXPECTED_ACCOUNT_ID === "set"}>{c.STRIPE_EXPECTED_ACCOUNT_ID}</Badge></td></tr>
            <tr><td>STRIPE_WEBHOOK_SECRET</td><td><Badge ok={c.STRIPE_WEBHOOK_SECRET === "set"} warn={c.STRIPE_WEBHOOK_SECRET === "missing"}>{c.STRIPE_WEBHOOK_SECRET}</Badge></td></tr>
            <tr><td>OPENAI_API_KEY / OPENAI_MODEL</td><td><Badge ok={c.OPENAI_API_KEY} warn={!c.OPENAI_API_KEY}>{c.OPENAI_API_KEY ? "set" : "missing — deterministic fallback"}</Badge> <code>{c.OPENAI_MODEL}</code></td></tr>
          </tbody></table>
          <p className="muted small">Values are entered only in Vercel → Project → Settings → Environment Variables (Production), then redeploy.</p>
        </div></div>

        <div className="step"><div className="num">2</div><div>
          <h2>Database</h2>
          <p>{s.db?.connected ? <Badge ok>connected</Badge> : <Badge>{s.db?.error ?? "not connected"}</Badge>} {migrated ? <Badge ok>schema v{s.db.schema_version}</Badge> : <Badge warn>not migrated</Badge>}</p>
          <button disabled={!!busy || !s.db?.connected} onClick={() => run("Migrate", () => post("/api/setup/migrate"))}>Migrate database</button>
        </div></div>

        <div className="step"><div className="num">3</div><div>
          <h2>Load simulation data</h2>
          <p className="muted small">Imports the packaged raw source records (CSV/JSONL and the exported product database) into Postgres in resumable batches, then creates the two showcase cases. Re-running is safe.</p>
          <div className="tablewrap"><table><thead><tr><th>Source</th><th>Rows in Postgres</th></tr></thead><tbody>
            {(s.sources ?? []).map((x: Any) => <tr key={x.name}><td>{x.label} <span className="muted small">{x.name}</span></td><td>{counts[x.name] ?? 0}</td></tr>)}
          </tbody></table></div>
          <div className="row" style={{ marginTop: 8 }}>
            <button disabled={!!busy || !migrated} onClick={importAll}>{imported ? "Re-check import and cases" : "Load simulation data"}</button>
            {imported ? <Badge ok>import complete</Badge> : <Badge warn>pending</Badge>}
            {cases.length ? <Badge ok>{cases.length} cases</Badge> : null}
          </div>
        </div></div>

        <div className="step"><div className="num">4</div><div>
          <h2>Verify the assigned Stripe test account (read-only)</h2>
          {acct && <p>
            {acct.ok ? <Badge ok>verified</Badge> : <Badge>not verified</Badge>} key <code>{acct.key_kind}</code>
            {acct.account_id && <> · account <code>{mask(acct.account_id)}</code> {acct.matches ? <Badge ok>matches STRIPE_EXPECTED_ACCOUNT_ID</Badge> : <><Badge>mismatch</Badge> expected <code>{mask(acct.expected_account_id)}</code></>}</>}
            <br /><span className="muted small">checked {acct.checked_at}</span>
            {acct.reason && <><br /><span className="err">{acct.reason}</span></>}
          </p>}
          <button disabled={!!busy || !migrated} onClick={() => run("Account check", () => post("/api/setup/stripe-check"))}>Verify Stripe account</button>
          <p className="muted small">Every Stripe write repeats this check server-side and fails closed on any mismatch.</p>
        </div></div>

        <div className="step"><div className="num">5</div><div>
          <h2>Prepare the demo invoice (Stripe sandbox writes)</h2>
          <p className="muted small">Creates/reuses a sum meter and a $2 metered monthly price, a customer and a send_invoice subscription, reports the scoped billing outbox (6,000 units) as meter events, waits for aggregation, closes the period and finalizes an OPEN unpaid invoice. Explicit and rerunnable; never runs on page load.</p>
          {s.bound_invoice && <p><Badge ok>bound</Badge> INV-NQ-11 → <a href={`https://dashboard.stripe.com/test/invoices/${s.bound_invoice.stripe_id}`} target="_blank">{s.bound_invoice.stripe_id}</a></p>}
          {prep && <>
            <p>Run <code>{prep.run_id}</code> · {prep.strategy} · step <code>{prep.step}</code> · <Badge ok={prep.status === "done"} warn={prep.status === "working" || prep.status === "waiting"}>{prep.status}</Badge></p>
            <p>{prep.message}</p>
            {prep.hosted_invoice_url && <p><a href={prep.hosted_invoice_url} target="_blank">Hosted invoice page</a> · {prep.invoice_number}</p>}
            <details><summary>Run log ({prep.log?.length})</summary><pre>{(prep.log ?? []).map((l: Any) => `${l.at}  ${l.msg}`).join("\n")}</pre></details>
          </>}
          <div className="row" style={{ marginTop: 8 }}>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value)} style={{ width: "auto" }}>
              <option value="test_clock">Test clock (default)</option>
              <option value="cycle_reset">Billing-cycle reset (fallback)</option>
            </select>
            <button disabled={!!busy || !acct?.ok || !imported || (prep && prep.status !== "failed") || !!s.bound_invoice} onClick={() => run("Prepare invoice", async () => { await post("/api/setup/prepare", { action: "start", strategy }); await prepLoop(); })}>Prepare demo invoice</button>
            {prep && (prep.status === "working" || prep.status === "waiting") && <button className="secondary" disabled={!!busy} onClick={() => run("Prepare invoice", prepLoop)}>Resume</button>}
            {prep?.status === "failed" && <button className="secondary" disabled={!!busy} onClick={() => run("Retry", async () => { await post("/api/setup/prepare", { action: "retry" }); await prepLoop(); })}>Retry failed step</button>}
            {(prep || s.bound_invoice) && <button className="secondary" disabled={!!busy || !acct?.ok} onClick={() => { if (confirm("Start a fresh sandbox run? The current invoice binding is replaced (old Stripe objects stay in the sandbox).")) run("Fresh run", async () => { await post("/api/setup/prepare", { action: "start", strategy, force: true }); await prepLoop(); }); }}>Start a fresh run</button>}
          </div>
        </div></div>

        <div className="step"><div className="num">6</div><div>
          <h2>Webhook</h2>
          <p>Register <code>{origin}/api/stripe/webhook</code> in the assigned Stripe test account for <code>invoice.payment_succeeded</code>, <code>invoice.paid</code> and <code>invoice.payment_failed</code>, then set STRIPE_WEBHOOK_SECRET in Vercel and redeploy.</p>
          <div className="tablewrap"><table><thead><tr><th>Event</th><th>Type</th><th>Received</th><th>Outcome</th></tr></thead><tbody>
            {(s.webhooks ?? []).map((w: Any) => <tr key={w.event_id}><td><code>{w.event_id}</code></td><td>{w.type}</td><td>{w.received_at}</td><td className="small">{JSON.stringify(w.outcome)}</td></tr>)}
            {!(s.webhooks ?? []).length && <tr><td colSpan={4} className="muted">No signed events received yet.</td></tr>}
          </tbody></table></div>
        </div></div>

        <div className="step"><div className="num">7</div><div>
          <h2>Roles</h2>
          <p><b>AR analyst:</b> this operator session → <a href="/analyst">/analyst</a>.</p>
          <p><b>Buyer:</b> open a private buyer link in a separate tab (read/question own bill only):</p>
          <ul>{cases.map((x) => <li key={x.id}>{x.label}: <a href={`/buyer/${x.buyer_token}`} target="_blank">/buyer/{x.buyer_token?.slice(0, 6)}…</a></li>)}</ul>
        </div></div>
      </div>
    </>
  );
}

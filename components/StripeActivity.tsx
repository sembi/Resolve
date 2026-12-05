import type { Activity } from "@/lib/stripe/activity";
import { usd, when } from "@/lib/view";
import Icon from "./Icon";

/** The Stripe objects behind this dispute, in order, with IDs, amounts and dashboard links. */
export default function StripeActivity({ a, compact = false }: { a: Activity; compact?: boolean }) {
  if (a.preparing) {
    return compact
      ? <div className="sa-strip" aria-label="Stripe activity"><span className="sa-badge live">Stripe test mode</span><span className="sa-dot s-current"><i />Preparing your private test invoice: metering 6,000 events and closing the period</span></div>
      : <section className="card sa" id="stripe-activity"><div className="card-h"><div><h2><span className="sa-logo">S</span> Stripe activity</h2>
          <p>Stripe is building your private test invoice: it meters 6,000 ticket events and closes the billing period on a test clock. The objects appear here as soon as it is attached.</p></div>
          <span className="sa-badge live"><span className="spin" /> Preparing</span></div></section>;
  }
  if (compact) {
    return (
      <div className="sa-strip" aria-label="Stripe activity">
        <span className={`sa-badge ${a.live ? "live" : "sim"}`}>{a.live ? "Stripe test mode" : "Simulated"}</span>
        {a.steps.map((s) => <span key={s.key} className={`sa-dot s-${s.state}`} title={`${s.title}: ${s.detail}`}><i />{s.title.split(" · ")[0]}</span>)}
        {a.balance && <span className="sa-rem">{usd(a.balance.remaining)} remaining</span>}
      </div>
    );
  }
  return (
    <section className="card sa" id="stripe-activity">
      <div className="card-h">
        <div>
          <h2><span className="sa-logo">S</span> Stripe activity</h2>
          <p>{a.live ? "Real objects in the assigned Stripe test account, read from what Resolve recorded." : "This run uses sample data. No Stripe objects are created; every amount is simulated."}</p>
        </div>
        <div className="row">
          <span className={`sa-badge ${a.live ? "live" : "sim"}`}>{a.live ? "Test mode · livemode=false" : "Simulated"}</span>
          {a.hosted_url && <a className="btn secondary sm" href={a.hosted_url} target="_blank" rel="noreferrer"><Icon name="external" size={13} />Stripe-hosted invoice</a>}
        </div>
      </div>
      <div className="card-b">
        {a.balance && <div className="sa-bal">
          <div><small>Invoiced</small><b>{usd(a.balance.total)}</b></div>
          <span>−</span>
          <div><small>Credit note</small><b>{usd(a.balance.credited)}</b></div>
          <span>−</span>
          <div><small>Paid</small><b>{usd(a.balance.paid)}</b></div>
          <span>=</span>
          <div className={a.balance.remaining === 0 ? "ok" : ""}><small>Remaining</small><b>{usd(a.balance.remaining)}</b></div>
        </div>}
        <ol className="sa-list">
          {a.steps.map((s) => (
            <li key={s.key} className={`s-${s.state}`}>
              <i aria-hidden="true">{s.state === "done" ? <Icon name="check" size={11} stroke={3} /> : s.state === "failed" ? "!" : null}</i>
              <div>
                <div className="sa-t"><b>{s.title}</b>{s.at && <span className="tiny muted">{when(s.at)}</span>}</div>
                <div className="small muted">{s.detail}</div>
                {s.note && <div className="tiny sa-note"><Icon name="shield" size={12} /> {s.note}</div>}
                {s.refs.length > 0 && <div className="sa-refs">{s.refs.map((r) => r.href
                  ? <a key={r.id} href={r.href} target="_blank" rel="noreferrer" title={r.label}><span>{r.label}</span><code>{r.id}</code></a>
                  : <span key={r.id}><span>{r.label}</span><code>{r.id}</code></span>)}</div>}
              </div>
            </li>
          ))}
        </ol>
        <div className="sa-checks tiny muted">{a.checks.map((c) => <span key={c}><Icon name="check" size={11} /> {c}</span>)}</div>
        {a.live && <p className="tiny faint" style={{ margin: "8px 0 0" }}>Dashboard links open for the Stripe account owner. The hosted invoice page is public and shows Stripe&rsquo;s own balance.</p>}
      </div>
    </section>
  );
}

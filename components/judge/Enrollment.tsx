"use client";
import { useState } from "react";
export default function Enrollment({ checkout }: { checkout: boolean }) {
  const [vendor, setVendor] = useState("relaydesk"),
    [email, setEmail] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function start(simulated: boolean) {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/enroll/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vendor, email, simulated }),
      });
      const j = await r.json();
      if (!r.ok) throw Error(j.error);
      location.assign(j.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <form
      className="card auth"
      onSubmit={(e) => {
        e.preventDefault();
        const submit = (e.nativeEvent as SubmitEvent)
          .submitter as HTMLButtonElement | null;
        void start(submit?.value === "sample" || !checkout);
      }}
    >
      <div className="card-b stack">
        <h2>Get Resolve for your team</h2>
        <label className="field">
          <span>Demo organization</span>
          <select value={vendor} onChange={(e) => setVendor(e.target.value)}>
            <option value="relaydesk">Relaydesk · AI help desk</option>
            <option value="tideway">Tideway Linen · preview a service bill (simulated)</option>
          </select>
        </label>
        <label className="field">
          <span>Team member’s sign-in email</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <p>
          Five investigations for $5 in the Stripe sandbox. Create your team
          login after checkout.
        </p>
        {checkout && (
          <>
            <div className="callout small" role="note">
              <span className="ci">i</span>
              <div>
                <b>Stripe test card:</b> <span className="mono">4242 4242 4242 4242</span>, any future date, any CVC, any postcode. Stripe&rsquo;s sandbox Checkout opens next; no real money moves.
              </div>
            </div>
            <button disabled={busy} value="paid">
              Buy with a Stripe test card
            </button>
          </>
        )}
        <button
          disabled={busy}
          className={checkout ? "secondary" : ""}
          value="sample"
        >
          Try a simulated purchase
        </button>
        <small className="muted">
          The simulated path opens a private sample workspace without a charge.
        </small>
        {error && <p role="alert">{error}</p>}
        <a href="/signin">Already have an account? Sign in</a>
      </div>
    </form>
  );
}

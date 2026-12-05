"use client";
import { useState } from "react";

export default function Purchase({ vendor }: { vendor: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  const buy = async () => {
    setBusy(true);
    setError("");
    const attempt = key || crypto.randomUUID();
    setKey(attempt);
    try {
      const res = await fetch(`/api/w/${vendor}/purchase`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: attempt }),
      });
      const data = await res.json();
      if (!res.ok || !data.url)
        throw new Error(data.error ?? "Checkout is unavailable.");
      location.assign(data.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="tiny muted">Stripe test card <span className="mono">4242 4242 4242 4242</span>, any future date and CVC.</p>
      <button disabled={busy} onClick={buy}>
        {busy ? "Opening Checkout…" : "Buy 5 investigations · $5 test payment"}
      </button>
      {error && (
        <p role="alert" className="err">
          {error}
        </p>
      )}
    </div>
  );
}

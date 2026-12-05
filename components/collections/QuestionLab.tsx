"use client";
import { useState } from "react";

type Arm = {
  reply: string;
  state: string;
  model_requested: string;
  facts: { source: string; text: string }[];
};
async function post(url: string, body: unknown) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Request failed.");
  return data;
}
type Answer = {
  id: number;
  reply: string;
  by: string;
  status: string;
  question: string;
};
export default function QuestionLab({
  caseId,
  token,
  vendor,
  buyer,
  complete,
  prior,
  pair,
}: {
  caseId: string;
  token: string;
  vendor: string;
  buyer: string;
  complete: boolean;
  prior?: Answer;
  pair: Arm[];
}) {
  const [text, setText] = useState(""),
    [asked, setAsked] = useState(prior?.question ?? ""),
    [turn, setTurn] = useState<Omit<Answer, "question"> | null>(prior ?? null);
  const [tickets, setTickets] = useState<string[]>([]);
  const [arms, setArms] = useState<Arm[]>(pair),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  async function sample() {
    setBusy("Checking invoice scope…");
    setError("");
    try {
      const r = await fetch("/api/w/" + vendor + "/ticket-sample", {
        cache: "no-store",
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      setTickets(data.tickets);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function ask() {
    if (!text.trim()) return;
    setError("");
    setBusy("Reading your invoice and supporting records…");
    setArms([]);
    setTurn(null);
    try {
      const result = await post("/api/buyer/" + token + "/message", {
        body: text,
        client_msg_id: crypto.randomUUID(),
      });
      setTurn(result.turn);
      setAsked(text);
      setText("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function compare() {
    if (!turn) return;
    setError("");
    setBusy("Comparing the same question and invoice…");
    try {
      const r = await post("/api/cases/" + caseId + "/compare", {
        kind: "context",
        turn_id: turn.id,
        client_key: "context-turn-" + turn.id,
      });
      setArms(r.arms ?? []);
      if (!r.arms?.length)
        setError("This comparison is still running. Check again shortly.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="stack" aria-label="Try a buyer question">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <label className="field">
          <b>Ask as {buyer}</b>
          <textarea
            required
            maxLength={2000}
            placeholder="Write your own question about this invoice"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="row">
          <button disabled={!!busy || !text.trim()}>Send my question</button>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              setText(
                vendor === "relaydesk"
                  ? "What evidence tells you who closed ticket NQ-04801?"
                  : "Which deliveries qualified under our agreement?",
              )
            }
          >
            Suggest a question
          </button>
          {complete && vendor === "relaydesk" && (
            <button
              type="button"
              className="secondary"
              disabled={!!busy}
              onClick={sample}
            >
              Draw five tickets from this invoice
            </button>
          )}
        </div>
        {tickets.length > 0 && (
          <div className="row">
            {tickets.map((id) => (
              <button
                type="button"
                key={id}
                className="secondary"
                onClick={() =>
                  setText(
                    "Who closed " + id + ", and what should we pay for it?",
                  )
                }
              >
                {id}
              </button>
            ))}
          </div>
        )}
      </form>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {turn && (
        <div className="stack">
          <b>{asked}</b>
          <p style={{ whiteSpace: "pre-line" }}>{turn.reply}</p>
          <small>
            {turn.by === "openai"
              ? "OpenAI response"
              : "Evidence-based fallback"}{" "}
            · private buyer thread
          </small>
          {turn.status !== "held_identity" &&
            turn.status !== "clarifying" &&
            turn.status !== "needs_review" && (
              <button className="secondary" disabled={!!busy} onClick={compare}>
                Compare invoice alone with connected evidence
              </button>
            )}
        </div>
      )}
      {arms.length === 2 && (
        <div>
          <p>
            Same question, invoice revision and requested model. Each answer
            sees only the facts listed below.
          </p>
          <div className="conn-grid">
            {arms.map((a, i) => (
              <section className="card" key={i}>
                <div className="card-b stack">
                  <h3>{i ? "With linked records" : "Invoice alone"}</h3>
                  <small>
                    {a.state === "live"
                      ? a.model_requested
                      : "Evidence-based fallback"}
                  </small>
                  <p style={{ whiteSpace: "pre-line" }}>{a.reply}</p>
                  <details>
                    <summary>Inspect evidence ({a.facts.length})</summary>
                    {a.facts.map((f, j) => (
                      <p className="small" key={j}>
                        {f.text} <span className="muted">{f.source}</span>
                      </p>
                    ))}
                  </details>
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

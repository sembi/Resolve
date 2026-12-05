import type { TraceStep } from "@/lib/trace";

/** Renders a decision trace as a horizontal progress stepper (wraps on narrow screens). */
export default function Trace({ steps }: { steps: TraceStep[] }) {
  return (
    <ol className="trace" aria-label="What Resolve did">
      {steps.map((s, i) => (
        <li key={i} className={`t-${s.state}`}>
          <i aria-hidden="true">{s.state === "done" ? <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg> : s.state === "blocked" ? "!" : null}</i>
          <span>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

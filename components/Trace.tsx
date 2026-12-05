import type { TraceStep } from "@/lib/trace";

/** Renders a decision trace as one line of steps joined by arrows. */
export default function Trace({ steps }: { steps: TraceStep[] }) {
  return (
    <ol className="trace" aria-label="What Resolve did">
      {steps.map((s, i) => <li key={i} className={`t-${s.state}`}>{s.label}</li>)}
    </ol>
  );
}

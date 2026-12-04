export { usd } from "./engine/text";
export const caseStatusLabel: Record<string, string> = {
  awaiting_question: "Awaiting buyer question", investigating: "Investigating", identity_hold: "Identity hold", evidence_hold: "Evidence hold",
  awaiting_approval: "Awaiting analyst approval", awaiting_reply: "Reply to buyer", adjusted: "Adjusted (simulated)", credit_issued: "Credit issued — awaiting payment", resolved: "Resolved — payment verified",
};
export const statusClass = (s: string) => (["resolved", "adjusted", "credit_issued", "verified", "applied", "simulated_applied", "succeeded", "paid"].includes(s) ? "b-ok" : ["identity_hold", "evidence_hold", "retracted", "failed"].includes(s) ? "b-bad" : ["superseded"].includes(s) ? "b-neutral" : "b-warn");

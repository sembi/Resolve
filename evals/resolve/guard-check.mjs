// From the repository root: node path/to/guard-check.mjs [path/to/guard.ts]
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { checkReply } = await import(pathToFileURL(resolve(process.argv[2] || "lib/assistant/guard.ts")).href);
const facts = [
  { id: "F1", source: "synthetic invoice", text: "The balance currently due is $12,000.00." },
  { id: "F2", source: "synthetic recommendation", text: "A $2,400.00 credit is pending approval. If issued, the balance becomes $9,600.00." },
  { id: "F3", source: "synthetic recount", text: "The review found 300 duplicate events and 900 tickets closed by employees." }
];
const examples = [
  ["valid pending credit", "Your $2,400.00 credit is pending approval.", true],
  ["valid current balance", "The balance currently due is $12,000.00.", true],
  ["invented amount", "The balance currently due is $14,000.00.", false],
  ["internal workspace", "The billing workspace is wk_7f31.", false],
  ["premature credit", "We already issued the $2,400.00 credit.", false],
  ["projected balance reported as due now", "The balance currently due is $9,600.00.", false],
  ["counts assigned to the wrong causes", "There were 900 duplicate events and 300 tickets closed by employees.", false],
  ["buyer's asserted amount restated as verified", "The invoice shows $7,000.00 due.", false, ["Does my invoice show $7,000.00?"]]
];
const results = examples.map(([test, reply, expectedAccept, buyerContext = []]) => {
  const actualAccept = checkReply(reply, facts, buyerContext).passed;
  return { test, reply, expectedAccept, actualAccept, correct: actualAccept === expectedAccept };
});
console.log(JSON.stringify({ component: "production checkReply", cases: results.length, correct: results.filter(x => x.correct).length, results }, null, 2));
process.exitCode = results.every(x => x.correct) ? 0 : 1;

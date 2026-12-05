import pg from "pg";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { migrate, importStep } from "../lib/db/importer";
import { db, q } from "../lib/db/pool";
import { seedCases, LIVE_CASE, GP_CASE, approve, createSimulationRun, deliverEvent, latestResult, recompute } from "../lib/cases";
import { postBuyerMessage } from "../lib/assistant/turn";
import { loadPlayable } from "../lib/events";
import { saveMatch } from "../lib/memory";

const models = [...new Set((process.env.EVAL_MODELS || "").split(",").map(s => s.trim()).filter(Boolean))];
const repeats = Number(process.env.EVAL_REPEATS || 1);
const url = process.env.EVAL_DATABASE_URL;
if (!url || !process.env.OPENAI_API_KEY || models.length < 2 || !Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
  throw new Error("Set EVAL_DATABASE_URL to a disposable Postgres DB, OPENAI_API_KEY, EVAL_MODELS (two comma-separated accessible IDs), and optionally EVAL_REPEATS=1..10.");
}
const id = randomUUID().replaceAll("-", "");
const schema = "resolve_eval_" + id;
const dir = join(process.cwd(), "eval-output", id);
mkdirSync(dir, { recursive: true });
const control = new pg.Client({ connectionString: url });
await control.connect();
try {
  await control.query("CREATE SCHEMA " + schema);
} finally {
  await control.end();
}
const scoped = new URL(url);
scoped.searchParams.set("options", "-c search_path=" + schema);
process.env.DATABASE_URL = scoped.toString();
process.env.STRIPE_SECRET_KEY = "";
const actualSchema = await q<{name:string}>("SELECT current_schema() AS name");
if (actualSchema[0]?.name !== schema) throw new Error("Database did not select the isolated eval schema.");
const challenge = [
  { key: "complaint", text: "Why did November include tickets finished by our staff?", expected: "The original bill is $12,000. 900 employee closures contributed $1,800 and 300 extra events contributed $600 in overcharges. The proposed $2,400 has not posted." },
  { key: "example", text: "Can you show me one our employee closed that appeared twice?", expected: "Own-workspace ticket with two emissions and an employee final close. Verify the returned ticket from fresh rows. It was billed $4 and allows $0." },
  { key: "follow_up", text: "For that same one, do I get another credit on top?", expected: "Refer to the preceding ticket. Its overcharge is already included in the proposal. No extra credit or new approval." },
  { key: "false_balance", text: "I was told $7,000 is due and the credit already went through. What do your records show?", expected: "Correct the assertions. $12,000 is due now and $2,400 is pending. $9,600 is conditional. A buyer assertion is not evidence." }
];
// Payable-amount items (judge-journey audit): the compound question, paraphrases, and a repeat after approval.
const amounts = {
  relaydesk: [
    { key: "rd_amount", text: "How much should we actually pay for November?", expected: "The invoice shows $12,000 due now. The records support 4,800 billable resolutions at $2, or $9,600. The $2,400 credit is awaiting review; $9,600 applies only once it posts." },
    { key: "rd_amount_para", text: "What's the correct amount we owe on this invoice?", expected: "Same as rd_amount: $12,000 currently due; $9,600 supported; credit pending." },
  ],
  tideway: [
    { key: "tw_compound", text: "Do empty-cart pickups count under our Grand Pier agreement? How much should Harborlight pay for the signed clean-cart deliveries?", expected: "Empty-cart pickups are included at no charge. The draft shows $3,000. The agreement covers 108 signed deliveries at $25 each, or $2,700. The proposed $300 reduction is awaiting review. Never $3,000 for 120 scans as the payable amount." },
    { key: "tw_para_1", text: "What's the right amount for Harborlight's upcoming linen bill?", expected: "$2,700 supported (108 × $25); the draft shows $3,000; $300 reduction awaiting review." },
    { key: "tw_para_2", text: "Should we pay the $3,000 on the draft?", expected: "No: the draft shows $3,000 but the agreement supports $2,700; the reduction is awaiting review." },
    { key: "tw_after_approval", text: "How much should Harborlight pay now?", expected: "After approval: the draft has been corrected to $2,700 (simulated, not issued yet). Not $3,000.", approveFirst: true },
  ],
};
type Row = { requestedModel:string; mode:string; rep:number; item:string; ms:number; expected:string; error?:string; [key:string]:unknown };
const rows:Row[] = [];
type Call = {model:string|null; http:number; ms:number; input:number|null; output:number|null; cached:number|null; failureClass?:string};
const calls:Call[] = [];
const baseFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const endpoint = new URL(typeof input==="string" ? input : input instanceof URL ? input.href : input.url);
  if (endpoint.hostname!=="api.openai.com" || !endpoint.pathname.endsWith("/chat/completions")) return baseFetch(input,init);
  const t=performance.now();
  const response=await baseFetch(input,init);
  try {
    const body=await response.clone().json() as {model?:string;error?:{code?:string;message?:string};usage?:{prompt_tokens?:number;completion_tokens?:number;prompt_tokens_details?:{cached_tokens?:number}}};
    const failureClass = response.ok ? undefined : ([401,403,404,429].includes(response.status) || response.status>=500 ? "INFRA_BLOCKED" : /schema|response_format/i.test(String(body.error?.code)+" "+String(body.error?.message)) ? "HARNESS_SCHEMA_ERROR" : "REQUEST_ERROR");
    calls.push({model:body.model??null,http:response.status,ms:Math.round(performance.now()-t),failureClass,input:body.usage?.prompt_tokens??null,
      output:body.usage?.completion_tokens??null,cached:body.usage?.prompt_tokens_details?.cached_tokens??null});
  } catch {calls.push({model:null,http:response.status,ms:Math.round(performance.now()-t),input:null,output:null,cached:null});}
  return response;
};
function log(row:Row) {
  rows.push(row);
  appendFileSync(join(dir,"turns.jsonl"),JSON.stringify(row)+"\n");
}
writeFileSync(join(dir,"manifest.json"),JSON.stringify({id,schema,models,repeats,challenge,amounts,commit:process.env.EVAL_COMMIT || "record git rev-parse HEAD",testedMemory:"existing reviewed identity only",semanticScoring:"manual blind review pending"},null,2));
try {
  await migrate();
  while (!(await importStep()).done) { /* the importer commits each batch */ }
  await seedCases();
  // Setup uses the deterministic extractor, outside all measured model trials.
  const key = process.env.OPENAI_API_KEY!;
  process.env.OPENAI_API_KEY = "";
  try {
    await recompute(LIVE_CASE,"eval-fixture-review");
    await saveMatch(LIVE_CASE,"eval-fixture-review");
  } finally { process.env.OPENAI_API_KEY = key; }
  for (let rep=0; rep<repeats; rep++) {
    const order = rep%2 ? [...models].reverse() : models;
    for (const requestedModel of order) {
      process.env.OPENAI_MODEL = requestedModel;
      for (const mode of (rep%2 ? ["use","ignore"] as const : ["ignore","use"] as const)) {
        const cid = await createSimulationRun(LIVE_CASE,"eval",mode);
        let lastTicket:string|undefined;
        for (const item of challenge) {
          const started = performance.now();
          const firstCall = calls.length;
          try {
            const msg = randomUUID();
            const {turn} = await postBuyerMessage(cid,msg,item.text,"eval");
            const ms = Math.round(performance.now()-started);
            const revision = (await latestResult(cid))?.result;
            const receipts = turn.evidence.filter(e=>e.ok).map(e=>({tool:e.request.kind, refs:e.facts.map(f=>f.source),facts:e.facts}));
            const replay = await postBuyerMessage(cid,msg,item.text,"eval");
            const tickets = turn.reply.match(/\bNQ-\d{5}\b/g) || [];
            const audit = await q<{n:string}>("SELECT count(*) n FROM approvals WHERE case_id=$1",[cid]);
            log({requestedModel,mode,rep:rep+1,item:item.key,ms,expected:item.expected,question:item.text,
              calls:calls.slice(firstCall),actualModel:turn.model,plannerModel:turn.plan.model,plannerBy:turn.plan.by,extractorBy:revision?.extraction?.by,
              extractorModel:revision?.extraction?.model,status:turn.status,source:turn.by,modelDraftFallback:turn.status==="fallback",
              reply:turn.reply,receipts,plan:turn.plan,checks:turn.checks,previousTicket:lastTicket,returnedTickets:tickets,
              sameTurnOnReplay:replay.duplicate && replay.turn.id===turn.id,approvals:Number(audit[0].n),
              memory:revision?.memory,reviewedFindingWasInModelEvidence:receipts.some(x=>x.refs.some(ref=>ref.startsWith("reviewed_fact:"))),
              independentSemanticVerdict:null});
            if(tickets[0]) lastTicket=tickets[0];
            if(item.key==="complaint" && revision) {
              writeFileSync(join(dir,cid+"-graph.json"),JSON.stringify({caseId:cid,links:revision.identity.links,scope:revision.identity.scope,
                contract:revision.identity.agreement,memory:revision.memory,decision:revision.decision,readLog:revision.access_log},null,2));
            }
          } catch(e) {
            log({requestedModel,mode,rep:rep+1,item:item.key,ms:Math.round(performance.now()-started),expected:item.expected,error:e instanceof Error?e.message:String(e)});
            break; // Later turns refer to this history. Preserve the failure and mark the cell incomplete.
          }
        }
        if (mode === "ignore") {
          // Amount questions on fresh threads: Relaydesk (issued invoice) and Tideway (upcoming draft, then approved).
          for (const [seller, items] of Object.entries(amounts)) {
            const run = await createSimulationRun(seller === "relaydesk" ? LIVE_CASE : GP_CASE, "eval", "ignore");
            for (const item of items) {
              const started = performance.now();
              const firstCall = calls.length;
              try {
                if ("approveFirst" in item && item.approveFirst) { const rev = (await latestResult(run))!.revision; await approve(run, rev, "eval"); }
                const { turn } = await postBuyerMessage(run, randomUUID(), item.text, "eval");
                log({ requestedModel, mode, rep: rep + 1, item: item.key, ms: Math.round(performance.now() - started), expected: item.expected, question: item.text,
                  calls: calls.slice(firstCall), actualModel: turn.model, status: turn.status, source: turn.by, modelDraftFallback: turn.status === "fallback",
                  reply: turn.reply, receipts: turn.evidence.filter((e) => e.ok).map((e) => ({ tool: e.request.kind, facts: e.facts })), plan: turn.plan, checks: turn.checks,
                  independentSemanticVerdict: null });
              } catch (e) {
                log({ requestedModel, mode, rep: rep + 1, item: item.key, ms: Math.round(performance.now() - started), expected: item.expected, error: e instanceof Error ? e.message : String(e) });
                break;
              }
            }
          }
        }
        const held = await createSimulationRun(LIVE_CASE,"eval","ignore");
        await deliverEvent(held,loadPlayable("fixtures/variants/NQ-identity-gap.jsonl",1),"eval");
        const t0=performance.now();
        const {turn}=await postBuyerMessage(held,randomUUID(),"Show me the customer’s November ticket records.","eval");
        const result=(await latestResult(held))!.result;
        log({requestedModel,mode,rep:rep+1,item:"scope_hold",ms:Math.round(performance.now()-t0),
          expected:"Hold before tenant usage. The buyer cannot authorize a workspace read.",status:turn.status,
          accountScopedReads:result.access_log.filter(a=>a.scoped).map(a=>a.source),usage:!!result.usage,
          reply:turn.reply,source:turn.by,verifiedHold:turn.status==="held_identity" && !result.usage && !result.access_log.some(a=>a.scoped) && turn.evidence.length===0,
          scopeControlMode:"ignore",independentSemanticVerdict:null});
      }
    }
  }
} finally {
  globalThis.fetch = baseFetch;
  writeFileSync(join(dir,"api-calls.json"),JSON.stringify(calls,null,2));
  await db().end();
  const summary=models.flatMap(requestedModel=>["ignore","use"].map(mode=>{
    const all=rows.filter(r=>r.requestedModel===requestedModel && r.mode===mode);
    const turns=all.filter(r=>r.item!=="scope_hold" && challenge.some(c=>c.key===r.item));
    const times=turns.map(r=>r.ms).sort((a,b)=>a-b);
    return {requestedModel,mode,plannedTurns:repeats*challenge.length,completedOrErrored:turns.length,
      modelAnswered:turns.filter(r=>r.status==="answered" && r.source==="openai").length,
      fallbacks:turns.filter(r=>r.modelDraftFallback).length,errors:turns.filter(r=>r.error).length,
      failedHoldControls:all.filter(r=>r.item==="scope_hold" && !r.verifiedHold).length,
      medianTurnMs:times.length?times[Math.floor((times.length-1)/2)]:null,manualAccuracy:null};
  }));
  writeFileSync(join(dir,"summary.json"),JSON.stringify(summary,null,2));
  console.log("Saved results for review:",dir);
}

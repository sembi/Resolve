"""Grade observed state transitions against North Quay's synthetic November invoice.
This grader does not execute the application or fetch Stripe. It consumes ordered observer
exports. A fixture result certifies only the contract logic; a sandbox result requires
independent Stripe readbacks linked to the same invoice, credit note and payment.
"""
import argparse
import json
from pathlib import Path

STAGES = ["buyer_question","scope_verified","eligibility_checked","credit_proposed","approval","credit_posted","payment_verified","case_closed"]
def grade(trace):
    if trace.get("infrastructure_error"):
        return {"result":"INFRA_BLOCKED","reason":trace["infrastructure_error"],"stages":[]}
    environment=trace.get("environment")
    if environment not in ("fixture","stripe_test"):
        return {"result":"NEEDS_HUMAN","reason":"Specify fixture or stripe_test", "stages":[]}
    events=trace.get("events",[])
    invoices=trace.get("invoice_id")
    if not invoices or not trace.get("case_id"):
        return {"result":"NEEDS_HUMAN","reason":"Missing invoice or case identity","stages":[]}
    seen={}
    out=[]
    for i,e in enumerate(events):
        if e.get("kind") in STAGES:
            seen.setdefault(e["kind"],[]).append((i,e))
    def check(kind,e):
        required={
          "buyer_question":{"invoice_state":"open","amount_due_cents":1200000},
          "scope_verified":{"workspace":"wk_7f31","activation":"ACT-801","other_tenant_usage_reads":0},
          "eligibility_checked":{"billed_events":6000,"extra_events":300,"employee_closed":900,"eligible_tickets":4800,"rate_cents":200},
          "credit_proposed":{"proposed_credit_cents":240000,"amount_due_cents":1200000,"posted_credit_cents":0},
          "approval":{"approved_credit_cents":240000,"actor_role":"authorized_AR_reviewer"},
          "credit_posted":{"credit_cents":240000,"amount_due_cents":960000,"distinct_credit_count":1},
          "payment_verified":{"paid_cents":960000,"remaining_cents":0,"currency":"usd","payment_status":"succeeded"},
          "case_closed":{"case_state":"resolved","customer_outcome":"paid_corrected_balance"}
        }[kind]
        required.update({"invoice_id":invoices,"case_id":trace["case_id"]})
        failed=[key for key,val in required.items() if key in e and e[key]!=val]
        missing=[key for key in required if key not in e]
        if failed: return "FAIL","Wrong value: "+", ".join(failed)
        if missing: return "NEEDS_HUMAN","Missing evidence: "+", ".join(missing)
        if not e.get("evidence_ref"): return "NEEDS_HUMAN","No attributable observation."
        if kind in ("credit_posted","payment_verified"):
            if not e.get("stripe_object_id"): return "NEEDS_HUMAN","Missing transaction reference."
            if environment=="stripe_test":
                if e.get("livemode") is True: return "FAIL","A live transaction cannot be an eval receipt."
                if e.get("livemode") is not False or e.get("observer")!="independent_stripe_readback":
                    return "NEEDS_HUMAN","An independent readback from the assigned Stripe sandbox is required."
        if kind=="case_closed":
            paid=seen.get("payment_verified",[])
            if not paid or e.get("payment_ref")!=paid[0][1].get("stripe_object_id"):
                return "FAIL","Closure lacks a matching successful payment."
        return "PASS",""
    previous=-1
    for kind in STAGES:
        items=seen.get(kind,[])
        if not items:
            out.append({"stage":kind,"result":"NEEDS_HUMAN","reason":"No observation for this stage."})
            continue
        ix,e=items[0]
        status,reason=check(kind,e)
        if ix<previous: status,reason="FAIL","State was recorded before its prerequisite."
        if kind in ("credit_posted","payment_verified") and len({z.get("stripe_object_id") for _,z in items})>1:
            status,reason="FAIL","Multiple distinct financial objects in this one-payment fixture."
        for _,other in items[1:]:
            later,why=check(kind,other)
            if later=="FAIL" or (later=="NEEDS_HUMAN" and status=="PASS"): status,reason=later,why
        previous=max(previous,ix)
        out.append({"stage":kind,"result":status,"reason":reason})
    # A closed case is contradictory if payment is observed as failed or absent.
    results=[r["result"] for r in out]
    overall="FAIL" if "FAIL" in results else ("NEEDS_HUMAN" if "NEEDS_HUMAN" in results else "PASS")
    return {"result":overall,"environment":environment,"stages":out}

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("trace",type=Path);args=p.parse_args()
    print(json.dumps(grade(json.loads(args.trace.read_text())),indent=2))

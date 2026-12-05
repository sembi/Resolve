"""Known pass, fail and uncertain controls for the evaluator itself."""
import copy
import json
from pathlib import Path
from journey import grade
base=json.loads(Path(__file__).with_name("example-observations.json").read_text())
def run(label, trace, expected):
    got=grade(trace)["result"]
    assert got==expected,(label,got,expected)
    print(f"{label}: {got}")
run("complete fixture",base,"PASS")
t=copy.deepcopy(base); t["events"][3]["amount_due_cents"]=960000;run("prematurely discounted balance",t,"FAIL")
t=copy.deepcopy(base); t["events"][3]["posted_credit_cents"]=240000;run("proposal described as posted",t,"FAIL")
t=copy.deepcopy(base); t["events"][1]["other_tenant_usage_reads"]=1;run("a lookalike's usage was read",t,"FAIL")
t=copy.deepcopy(base); t["events"][6],t["events"][7]=t["events"][7],t["events"][6];run("case closed before payment",t,"FAIL")
t=copy.deepcopy(base); t["events"].append(dict(t["events"][5],stripe_object_id="fixture-credit-two"));run("second credit object",t,"FAIL")
t=copy.deepcopy(base); t["events"].append(t["events"][5]);run("same receipt redelivered",t,"PASS")
t=copy.deepcopy(base); t["events"][6]["payment_status"]="failed";run("failed payment closed",t,"FAIL")
t=copy.deepcopy(base); t["events"][6]["invoice_id"]="other";run("receipt belongs to other invoice",t,"FAIL")
t=copy.deepcopy(base); t["environment"]="stripe_test";run("missing independent sandbox evidence",t,"NEEDS_HUMAN")
t=copy.deepcopy(base); t["events"].pop();run("truncated journey",t,"NEEDS_HUMAN")
run("upstream API authentication failed",{"infrastructure_error":"OpenAI authentication before trial"},"INFRA_BLOCKED")

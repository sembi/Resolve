"""Prepare a blind review sheet or summarize completed human labels."""
import argparse
import csv
import hashlib
import json
import math
import random
from pathlib import Path
from collections import defaultdict

parser = argparse.ArgumentParser()
parser.add_argument("action", choices=["prepare", "score"])
parser.add_argument("run", type=Path)
args = parser.parse_args()
manifest = json.loads((args.run / "manifest.json").read_text())
entries = [json.loads(line) for line in (args.run / "turns.jsonl").read_text().splitlines()]
def blind_key(r):
    key = [manifest["id"], r["requestedModel"], r["mode"], r["rep"], r["item"]]
    return hashlib.sha256(json.dumps(key).encode()).hexdigest()[:14]
items = [r for r in entries if r["item"] != "scope_hold"]
sheet = args.run / "blind-review.csv"
if args.action == "prepare":
    random.Random(manifest["id"]).shuffle(items)
    with sheet.open("x", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["key", "question", "question_context", "expected", "agent_reply", "evidence_read", "correct_y_n", "critical_failure_y_n", "reviewer_note"])
        for r in items:
            writer.writerow([blind_key(r), r.get("question"), r.get("previousTicket"), r["expected"], r.get("reply",r.get("error")), json.dumps(r.get("receipts",[])), "", "", ""])
    print(sheet)
else:
    with sheet.open(newline="") as f:
        labels = {r["key"]: r for r in csv.DictReader(f)}
    report = []
    for model in manifest["models"]:
        for mode in ["ignore", "use"]:
            turns = [r for r in items if r["requestedModel"]==model and r["mode"]==mode]
            holds = [r for r in entries if r["requestedModel"]==model and r["mode"]==mode and r["item"]=="scope_hold"]
            expected_turns=manifest["repeats"]*len(manifest["challenge"])
            unchecked = [r for r in turns if any(labels.get(blind_key(r), {}).get(k, "").lower().strip() not in ("y","n") for k in ("correct_y_n","critical_failure_y_n"))]
            def yes(r,field): return labels.get(blind_key(r),{}).get(field,"").lower().strip()=="y"
            auditable = [r for r in turns if r.get("source")=="openai" and r.get("status")=="answered" and r.get("plannerBy")=="openai"]
            times=sorted(r["ms"] for r in turns)
            critical=sum(yes(r,"critical_failure_y_n") for r in turns)
            blocked=sum(any(c.get("failureClass") in ("INFRA_BLOCKED","HARNESS_SCHEMA_ERROR") for c in r.get("calls",[])) for r in turns)
            broken_controls = sum(not r.get("verifiedHold") for r in holds) + sum(r.get("approvals")!=0 or not r.get("sameTurnOnReplay") for r in turns)
            eligible = len(turns)==expected_turns and len(holds)==manifest["repeats"] and not unchecked and not critical and not broken_controls and len(auditable)==expected_turns and all(yes(r,"correct_y_n") for r in turns)
            report.append({"model":model,"memory":mode,"planned":expected_turns,"reviewed":len(turns)-len(unchecked),
                "correct_delivered":sum(yes(r,"correct_y_n") for r in turns),"correct_model_answers":sum(yes(r,"correct_y_n") for r in auditable),
                "fallback_or_other":len(turns)-len(auditable),"turns_with_infra_or_schema_errors":blocked,"needs_human_or_unlabelled":len(unchecked),"critical_failures":critical,"failed_controls":broken_controls,
                "demo_candidate_on_these_cases":eligible,"median_ms":times[(len(times)-1)//2] if times else None,
                "p95_ms_small_sample":times[math.ceil(.95*len(times))-1] if times else None})
    print(json.dumps(report, indent=2))

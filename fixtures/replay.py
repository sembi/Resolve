"""Print one simulated incoming event. A host application can read the output from stdin."""
from pathlib import Path
import argparse
import json
root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("buyer", choices=sorted(p.stem for p in (root / "inputs").glob("*.jsonl")))
parser.add_argument("step", type=int, nargs="?", default=1, help="1-based index into the buyer's event stream")
parser.add_argument("--variant", help="Deliver a named optional input for this buyer in a separate run")
args = parser.parse_args()
streams = root / "inputs" / (args.buyer + ".jsonl")
if args.variant:
    allowed = {p.stem: p for p in (root / "variants").glob(args.buyer + "-*.jsonl")}
    if args.variant not in allowed:
        parser.error("Choose a variant from: " + ", ".join(allowed))
    streams = allowed[args.variant]
events = streams.read_text().splitlines()
if not 1 <= args.step <= len(events):
    parser.error(f"{args.buyer} has {len(events)} event(s). Choose 1 to {len(events)}.")
print(json.dumps(json.loads(events[args.step - 1]), indent=2))

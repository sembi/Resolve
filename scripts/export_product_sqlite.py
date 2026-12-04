"""Export the read-only product.sqlite fixture to portable JSONL payloads.

The deployed app never opens SQLite; it imports these payloads into Postgres
through the protected /setup page. Native IDs and original values are preserved.
Usage: python3 -I scripts/export_product_sqlite.py <sqlite path> <out dir>
"""
import json, sqlite3, sys
from pathlib import Path

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
con = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
con.row_factory = sqlite3.Row
tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
manifest = {}
for t in tables:
    rows = con.execute(f"SELECT * FROM {t} ORDER BY rowid").fetchall()
    with (out / f"{t}.jsonl").open("w") as fh:
        for r in rows:
            fh.write(json.dumps(dict(r), separators=(",", ":")) + "\n")
    manifest[t] = len(rows)
(out / "manifest.json").write_text(json.dumps({"source": "fixtures/product/product.sqlite", "tables": manifest}, indent=2) + "\n")
print(json.dumps(manifest))

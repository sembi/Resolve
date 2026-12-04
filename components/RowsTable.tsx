export default function RowsTable({ rows }: { rows: Record<string, unknown>[] }) {
  if (!rows?.length) return <p className="muted small">No rows.</p>;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r ?? {})))];
  return (
    <div className="tablewrap"><table><thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}><code>{String(r?.[c] ?? "")}</code></td>)}</tr>)}</tbody></table></div>
  );
}

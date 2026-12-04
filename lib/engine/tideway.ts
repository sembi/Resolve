import type { ScopedStore } from "../sources/store";
import type { Row } from "../sources/catalog";
import { parseUsdMinor } from "./text";
import type { AgreementInfo, InvoiceSnapshot, UsageEvidence } from "./types";

const s = (r: Row, k: string) => String(r[k] ?? "");

/** §3: USD 25 once per distinct clean-cart delivery with a signed POD; empty pickups included (no charge); rescans free. */
export async function tidewayUsage(store: ScopedStore, inv: InvoiceSnapshot, agreement: AgreementInfo, site: string): Promise<UsageEvidence & { unit_price_minor: number | null }> {
  const inPeriod = (d: string) => d >= inv.period_start.slice(0, 10) && d < inv.period_end_exclusive.slice(0, 10);
  const scans = (await store.rows("dispatch.billing_scans", { dispatch_site: site })).filter((r) => s(r, "export_status") === "posted");
  const manifests = (await store.rows("dispatch.route_manifests", { dispatch_site: site })).filter((m) => inPeriod(s(m, "service_date")));
  const receipts = await store.rows("dispatch.signed_receipts", { dispatch_site: site });
  const manByRef = new Map(manifests.map((m) => [s(m, "delivery_ref"), m]));
  const recByRef = new Map(receipts.filter((r) => s(r, "signature_status") === "signed").map((r) => [s(r, "delivery_ref"), r]));

  const scanned = new Map<string, Row[]>();
  for (const sc of scans) scanned.set(s(sc, "delivery_ref"), [...(scanned.get(s(sc, "delivery_ref")) ?? []), sc]);
  const distinct = [...scanned.keys()].filter((ref) => manByRef.has(ref));
  const rescans = scans.length - scanned.size;
  const pickups = distinct.filter((r) => s(manByRef.get(r)!, "movement") === "empty_cart_pickup");
  const clean = distinct.filter((r) => s(manByRef.get(r)!, "movement") === "clean_cart_delivery");
  const signed = clean.filter((r) => recByRef.has(r));
  const unsigned = clean.filter((r) => !recByRef.has(r));
  const outside = await store.countOutsideScope("dispatch.route_manifests");

  const clause = agreement.clauses.find((c) => c.id === "§3")?.text ?? "";
  const exampleRef = signed.find((r) => scanned.get(r)!.length > 1) ?? signed[0];
  const pickupRef = pickups[0];
  return {
    unit_price_minor: parseUsdMinor(clause),
    rule: {
      clauses: [{ doc_id: agreement.document_id, clause: "§3", quote: clause }],
      statement: "Bill once per distinct clean-linen cart delivery to the scheduled property with a signed proof of delivery. Empty-cart collections are included in the service (no separate charge). Additional scans carry no charge.",
    },
    funnel: [
      { label: `Billing scans at ${site}`, value: scans.length },
      { label: "Rescans of the same delivery", value: -rescans },
      { label: "Distinct movements", value: distinct.length },
      { label: "Empty-cart pickups (included, no charge)", value: -pickups.length },
      ...(unsigned.length ? [{ label: "Clean deliveries without signed receipt", value: -unsigned.length }] : []),
      { label: "Signed distinct clean-cart deliveries", value: signed.length },
    ],
    billable_units: signed.length,
    examples: [
      ...(exampleRef ? [
        { title: `Delivery ${exampleRef}: scans`, rows: scanned.get(exampleRef)!, caption: "Two scans, one delivery — billed once." },
        { title: `Delivery ${exampleRef}: manifest and signed receipt`, rows: [manByRef.get(exampleRef)!, recByRef.get(exampleRef)!] },
      ] : []),
      ...(pickupRef ? [{ title: `Movement ${pickupRef}: empty-cart pickup`, rows: [manByRef.get(pickupRef)!, ...scanned.get(pickupRef)!] }] : []),
    ],
    excluded_items: [
      ...pickups.map((r) => ({ id: r, reason: "Empty-cart pickup — included in service, no charge" })),
      ...[...scanned.entries()].flatMap(([ref, rows]) => rows.slice(1).map((r) => ({ id: `${s(r, "scan_id")} (${ref})`, reason: "Rescan of a delivery already counted" }))),
      ...unsigned.map((r) => ({ id: r, reason: "No signed proof of delivery" })),
    ],
    outside_scope: outside,
    overlays_applied: [],
  };
}

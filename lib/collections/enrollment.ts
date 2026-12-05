import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import {
  currentJudge,
  isVendor,
  normalizeEmail,
  validEmail,
  type Vendor,
} from "../judges";
import { stripe, requireVerifiedAccount } from "../stripe/client";
import { ensureWorkspace } from "../workspaces";
import { q, tx } from "../db/pool";

export const enrollmentCookie = "resolve_enrollment";
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
type Order = {
  id: string;
  vendor: Vendor;
  email: string;
  simulated: boolean;
  session_id: string | null;
  paid: boolean;
  claimed_by: string | null;
};

export async function enrollment() {
  const token = (await cookies()).get(enrollmentCookie)?.value;
  if (!token) return null;
  return enrollmentForToken(token);
}
export async function enrollmentForToken(token: string) {
  return (
    (
      await q<Order>(
        "SELECT * FROM resolve_enrollments WHERE id=$1 AND created_at>now()-interval '7 days'",
        [digest(token)],
      )
    )[0] ?? null
  );
}

export async function startEnrollment(
  vendor: unknown,
  contact: string,
  simulated: boolean,
  origin: string,
) {
  const email = normalizeEmail(contact);
  if (!isVendor(vendor) || !validEmail(email))
    throw new Error(
      "Choose an organization and enter the email you will use to sign in.",
    );
  if (!simulated) await requireVerifiedAccount();
  const token = randomBytes(24).toString("hex");
  const id = digest(token);
  await q(
    "INSERT INTO resolve_enrollments(id,vendor,email,simulated) VALUES ($1,$2,$3,$4)",
    [id, vendor, email, simulated],
  );
  let url = "/join";
  if (!simulated) {
    const session = await stripe().checkout.sessions.create(
      {
        mode: "payment",
        allowed_payment_method_types: ["card"],
        customer_email: email,
        client_reference_id: id,
        metadata: { resolve_product: "resolve_enrollment_v1", order: id },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "usd",
              unit_amount: 500,
              product_data: { name: "Resolve · five investigations" },
            },
          },
        ],
        success_url: origin + "/join",
        cancel_url: origin + "/",
      },
      { idempotencyKey: "enroll-" + id },
    );
    if (session.livemode || !session.url)
      throw new Error("Test checkout is unavailable.");
    await q("UPDATE resolve_enrollments SET session_id=$2 WHERE id=$1", [
      id,
      session.id,
    ]);
    url = session.url;
  }
  return { token, url };
}

export async function verifyEnrollment(sessionId: string) {
  await requireVerifiedAccount();
  const s = await stripe().checkout.sessions.retrieve(sessionId);
  if (
    s.livemode ||
    s.mode !== "payment" ||
    s.payment_status !== "paid" ||
    s.currency !== "usd" ||
    s.amount_total !== 500 ||
    s.metadata?.resolve_product !== "resolve_enrollment_v1" ||
    !s.client_reference_id ||
    s.client_reference_id !== s.metadata.order
  )
    throw new Error("Payment has not been verified.");
  const updated = await q(
    "UPDATE resolve_enrollments SET paid=true, session_id=$2 WHERE id=$1 AND NOT simulated AND (session_id IS NULL OR session_id=$2) RETURNING id",
    [s.client_reference_id, s.id],
  );
  if (!updated.length) throw new Error("Unknown Resolve purchase.");
}

export async function claimEnrollment() {
  const order = await enrollment(),
    judge = await currentJudge();
  if (!order || !judge || judge.email !== order.email)
    throw new Error("Sign in with the email assigned to this purchase.");
  if (!order.simulated && !order.paid) {
    if (!order.session_id) throw new Error("Awaiting payment.");
    await verifyEnrollment(order.session_id);
  }
  const { ws } = await ensureWorkspace(judge, order.vendor);
  await tx(async (cl) => {
    const claimed = await cl.query(
      "UPDATE resolve_enrollments SET claimed_by=$2 WHERE id=$1 AND (simulated OR paid) AND (claimed_by IS NULL OR claimed_by=$2) RETURNING id",
      [order.id, judge.id],
    );
    if (!claimed.rowCount) throw new Error("This purchase cannot be claimed.");
    if (!order.simulated)
      await cl.query(
        "INSERT INTO resolve_pack_orders(id,workspace_id,session_id,fulfilled) VALUES($1,$2,$3,true) ON CONFLICT (id) DO NOTHING",
        ["enroll:" + order.id, ws.id, order.session_id],
      );
  });
  return { vendor: order.vendor };
}

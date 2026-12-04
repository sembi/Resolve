import { randomBytes } from "node:crypto";
import { POST as message } from "../message/route";

export const maxDuration = 60;
/** Backwards-compatible alias of /message. */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const b = (await req.json().catch(() => ({}))) as { body?: string; useFixture?: boolean; client_msg_id?: string };
  const fwd = new Request(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...b, client_msg_id: b.client_msg_id ?? `q-${randomBytes(8).toString("hex")}` }) });
  return message(fwd, ctx);
}

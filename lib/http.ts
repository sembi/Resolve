import { NextResponse } from "next/server";
import { AuthError, requireOperator } from "./auth";

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Wrap an operator-only handler: validates the server-side session, maps errors to safe messages. */
export function operator<A extends unknown[]>(fn: (req: Request, ...a: A) => Promise<unknown>) {
  return async (req: Request, ...a: A) => {
    try {
      await requireOperator();
      return json(await fn(req, ...a));
    } catch (e) {
      if (e instanceof AuthError) return json({ error: "Operator login required" }, 401);
      const msg = (e as Error).message.replace(/(sk|rk|whsec)_(test|live)?_?[A-Za-z0-9]+/g, "[redacted]");
      return json({ error: msg }, 400);
    }
  };
}

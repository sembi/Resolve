import { NextResponse } from "next/server";
import { AuthError, requireOperator } from "./auth";
import { requireCaseAccess, requireJudge, type Judge } from "./judges";

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

const safe = (e: unknown) => (e as Error).message.replace(/(sk|rk|whsec)_(test|live)?_?[A-Za-z0-9]+/g, "[redacted]");

/** Wrap an operator-only handler: validates the server-side session, maps errors to safe messages. */
export function operator<A extends unknown[]>(fn: (req: Request, ...a: A) => Promise<unknown>) {
  return async (req: Request, ...a: A) => {
    try {
      await requireOperator();
      return json(await fn(req, ...a));
    } catch (e) {
      if (e instanceof AuthError) return json({ error: "Operator login required" }, 401);
      return json({ error: safe(e) }, 400);
    }
  };
}

type CaseCtx = { params: Promise<{ id: string }> };
export type Access = { id: string; actor: string; judge: Judge | null; workspace_id: string | null };

/** Case-scoped action: allowed for the operator, or for the signed-in judge whose workspace owns the case. */
export function caseRoute(fn: (req: Request, a: Access) => Promise<unknown>) {
  return async (req: Request, ctx: CaseCtx) => {
    try {
      const { id } = await ctx.params;
      const a = await requireCaseAccess(id);
      return json(await fn(req, { id, ...a }));
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.message }, e.message === "Sign in required" ? 401 : 403);
      return json({ error: safe(e) }, 400);
    }
  };
}

/** Signed-in judge action. */
export function judgeRoute<A extends unknown[]>(fn: (req: Request, j: Judge, ...a: A) => Promise<unknown>) {
  return async (req: Request, ...a: A) => {
    try {
      const j = await requireJudge();
      return json(await fn(req, j, ...a));
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.message }, 401);
      return json({ error: safe(e) }, 400);
    }
  };
}

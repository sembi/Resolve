import {
  enrollmentCookie,
  startEnrollment,
} from "@/lib/collections/enrollment";
import { json } from "@/lib/http";

export async function POST(req: Request) {
  try {
    const b = await req.json();
    if (typeof b.simulated !== "boolean")
      return json({ error: "Choose a purchase option." }, 400);
    const { token, url } = await startEnrollment(
      b.vendor,
      String(b.email ?? ""),
      b.simulated,
      new URL(req.url).origin,
    );
    const res = json({ url });
    res.cookies.set(enrollmentCookie, token, {
      httpOnly: true,
      secure: new URL(req.url).protocol === "https:",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 86400,
    });
    return res;
  } catch {
    return json(
      {
        error:
          "Could not start this enrollment. Check your email address or try the simulated purchase.",
      },
      400,
    );
  }
}

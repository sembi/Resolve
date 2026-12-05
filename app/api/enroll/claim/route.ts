import {
  claimEnrollment,
  enrollmentCookie,
} from "@/lib/collections/enrollment";
import { json } from "@/lib/http";
export async function POST() {
  try {
    const res = json(await claimEnrollment());
    res.cookies.delete(enrollmentCookie);
    return res;
  } catch (e) {
    return json({ error: (e as Error).message.slice(0, 180) }, 400);
  }
}

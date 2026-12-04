import { operator } from "@/lib/http";
import { migrate } from "@/lib/db/importer";
import { audit } from "@/lib/db/pool";
export const POST = operator(async () => { const r = await migrate(); await audit(null, "operator", "migrate", r); return r; });

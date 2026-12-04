import { operator } from "@/lib/http";
import { seedCases } from "@/lib/cases";
import { audit } from "@/lib/db/pool";
export const POST = operator(async () => { const r = await seedCases(); await audit(null, "operator", "seed_cases"); return { cases: r }; });

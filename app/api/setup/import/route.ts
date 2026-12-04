import { operator } from "@/lib/http";
import { importStep } from "@/lib/db/importer";
export const maxDuration = 60;
export const POST = operator(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as { force?: boolean };
  return importStep({ force: !!b.force });
});

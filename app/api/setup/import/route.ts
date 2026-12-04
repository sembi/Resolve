import { operator } from "@/lib/http";
import { importStep } from "@/lib/db/importer";
export const maxDuration = 60;
export const POST = operator(async () => importStep());

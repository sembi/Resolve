import { operator } from "@/lib/http";
import { createSecondThread, currentLiveThread } from "@/lib/cases";
export const POST = operator(async () => {
  const primary = await currentLiveThread();
  if (!primary) throw new Error("Seed the cases first");
  return createSecondThread(primary, "operator");
});

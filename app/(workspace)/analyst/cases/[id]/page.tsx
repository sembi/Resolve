import Login from "@/components/Login";
import CaseView from "@/components/CaseView";
import { currentOperator } from "@/lib/auth";
import { getCase } from "@/lib/cases";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await currentOperator())) return <Login next={`/analyst/cases/${id}`} />;
  const c = await getCase(id);
  return <CaseView id={id} back={{ href: `/inbox?seller=${encodeURIComponent(c?.seller ?? "Relaydesk")}`, label: "Inbox" }} />;
}

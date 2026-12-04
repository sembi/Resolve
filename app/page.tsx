import { redirect } from "next/navigation";
import { currentLiveThread } from "@/lib/cases";
import { q } from "@/lib/db/pool";

export const dynamic = "force-dynamic";
/** The product opens on the prepared North Quay invoice, as the buyer sees it. */
export default async function Page() {
  let token: string | undefined;
  let problem = "";
  try {
    const id = await currentLiveThread();
    if (id) token = (await q<{ token: string }>("SELECT token FROM buyer_links WHERE case_id=$1 LIMIT 1", [id]))[0]?.token;
    if (!token) problem = "The demo data has not been loaded yet.";
  } catch {
    problem = "The database is not set up yet.";
  }
  if (token) redirect(`/buyer/${token}`);
  return (
    <div className="portal"><div className="status-line"><span className="pill p-warn dot">Not ready</span> {problem} <a href="/presenter">Open presenter tools</a></div></div>
  );
}

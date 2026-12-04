import Login from "@/components/Login";
export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <Login next={next && next.startsWith("/") ? next : "/analyst"} />;
}

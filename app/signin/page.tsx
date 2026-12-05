import AuthForm from "@/components/judge/AuthForm";
export default function SignIn() {
  return (
    <main className="jmain">
      <AuthForm needsCode={false} loginOnly />
    </main>
  );
}

export default function Home() {
  return (
    <>
      <h1>Resolve more usage-billing disputes with the same AR team.</h1>
      <p className="muted">When a buyer questions a bill, Resolve connects the charge to the right customer, the signed agreement and the work actually delivered. The AR analyst reviews one investigation, approves any correction and gives the buyer an explanation they can verify.</p>
      <div className="grid2">
        <div className="panel">
          <h2>AR analyst</h2>
          <p>Sign in with the operator secret to work the queue, inspect “How we matched this customer”, approve corrections and run the simulator.</p>
          <a className="btn" href="/analyst">Open the AR queue</a>
        </div>
        <div className="panel">
          <h2>Buyer</h2>
          <p>Buyers use a private link to view only their own bill and ask a question. Links are listed on the protected setup page and in each case.</p>
          <a className="btn secondary" href="/setup">Go to setup</a>
        </div>
      </div>
    </>
  );
}

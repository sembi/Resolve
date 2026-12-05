/**
 * First-run walkthrough for a new judge (live journey audit, Dec 5), against a running server.
 * Simulated purchase → connect → worklist → customer graph → buyer questions including the repeat-credit
 * follow-up → AR decision → approve. Stripe-dependent steps (Checkout, sandbox credit note, card payment) need the
 * deployed app with test keys and are not covered here. Prints a JSON report; exit code 1 on any failed check.
 * Usage: BASE=http://localhost:3100 node e2e/first-run.cjs
 */
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://localhost:3100";
const tag = Date.now().toString(36);
const report = { base: BASE, steps: [] };
const step = (name, ok, detail) => { report.steps.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) process.exitCode = 1; };

async function ask(p, text) {
  const before = await p.locator(".msg.theirs").count();
  await p.getByLabel("Ask about this bill").fill(text);
  await p.getByRole("button", { name: "Send" }).click();
  await p.waitForFunction((n) => document.querySelectorAll(".msg.theirs").length > n && !document.querySelector(".typing"), before, { timeout: 120000 });
  return (await p.locator(".msg.theirs").last().innerText()).replace(/\s+/g, " ");
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  const shot = async (name) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false }); };
  p.on("dialog", (d) => d.accept());

  await p.goto(BASE + "/");
  const landing = await p.locator("body").innerText();
  step("vendor selector labels Tideway as a service-bill preview", /Tideway Linen · preview a service bill/.test(landing));
  await p.locator('input[type="email"]').fill(`first-run-${tag}@example.test`);
  await p.getByRole("button", { name: "Try a simulated purchase" }).click();
  await p.waitForURL(/\/join/);
  await p.locator('input[type="password"]').fill("first-run-password");
  await p.getByRole("button", { name: "Create my demo workspace" }).click();
  await p.waitForURL(/\/w\//, { timeout: 30000 });

  await p.goto(BASE + "/w/relaydesk?step=connect");
  step("connect: 'Connect demo sources' is the primary action before anything is connected", (await p.getByRole("button", { name: "Connect demo sources" }).count()) === 1);
  step("connect: Stripe is the first source card", (await p.locator(".conn b").first().innerText()) === "Stripe Billing");
  await shot("1-integrations-before");
  await p.getByRole("button", { name: "Connect demo sources" }).click();
  await p.getByRole("link", { name: /Open Collections/ }).first().waitFor({ timeout: 30000 });
  step("connect: after connecting, the primary action opens Collections", true);

  await p.goto(BASE + "/w/relaydesk?step=collect");
  const strip = await p.locator(".stats").innerText();
  step("worklist shows the vendor's Resolve plan separately from the buyer invoice", /Relaydesk’s Resolve plan/.test(strip), { strip });
  await shot("2-collections");
  step("worklist graph card opens the graph", (await p.getByRole("link", { name: /Customer context graph/ }).getAttribute("href")) === "/w/relaydesk?step=graph");
  const buyer = await p.getByRole("link", { name: "Open buyer conversation" }).first().getAttribute("href");

  await p.goto(BASE + buyer);
  const q1 = await ask(p, "Why did you charge us for tickets our staff closed?");
  step("first answer is not mislabelled 'AI unavailable' when the model is configured", !/AI unavailable/.test(q1), { q1: q1.slice(0, 300) });
  const q2 = await ask(p, "Who closed NQ-05532, what did it cost, and what supports that?");
  step("free-text ticket question answered from connected evidence", /NQ-05532/.test(q2) && /\$2\.00/.test(q2), { q2: q2.slice(0, 300) });
  const sug = (await p.locator(".chip-btn").allInnerTexts()).join(" ");
  step("repeat-credit suggestion names the discussed ticket, not a fixed amount", !/\$4/.test(sug) && /NQ-05532|another credit/.test(sug), { sug });
  const q3 = await ask(p, "If I ask about NQ-05532 twice, do I get another $2?");
  step("repeat-credit follow-up says the $2 is already in the proposed credit", /NQ-05532/.test(q3) && /(included|part of)[^.]*\$2,400/.test(q3), { q3: q3.slice(0, 500) });
  await shot("4-buyer");
  const pay = await p.locator(".inv-actions").innerText();
  step("buyer sees the dispute status next to the payment state", /under review|credit is proposed/.test(pay), { pay });

  await p.goto(BASE + "/w/relaydesk?step=ar");
  await p.getByText(/Card payment is unavailable for this run|Approve \$2,400/).first().waitFor({ timeout: 30000 }).catch(() => {});
  const cont = p.getByRole("button", { name: /Practice with sample data|Use sample data instead/ });
  if (await cont.count()) { await cont.first().click(); await p.waitForTimeout(2500); await p.reload(); }
  await shot("5-ar");
  const ar = await p.locator("main").innerText();
  step("AR shows the plain decision trace", /Buyer disputed the charge[\s\S]*Matched quay-live[\s\S]*Proposed \$2,400\.00 credit[\s\S]*Waiting for AR approval/.test(ar));
  const delivered = await p.locator("text=/delivered to the buyer/").count();
  step("AR shows the reply the buyer received (same text)", delivered === 1 && ar.includes(q3.slice(q3.indexOf("Ticket NQ-05532"), q3.indexOf("Ticket NQ-05532") + 60)), {});
  await p.getByRole("button", { name: /Approve \$2,400(\.00)? credit/ }).click();
  await p.getByText(/Credit (recorded|posted)/).first().waitFor({ timeout: 30000 });
  await p.reload();
  await shot("6-ar-approved");
  for (const [n, st] of [["7-graph", "graph"], ["8-portal", "buyer"], ["9-integrations", "connect"], ["10-learn", "learn"], ["11-compare", "compare"]]) { await p.goto(BASE + "/w/relaydesk?step=" + st); await shot(n); }
  await p.goto(BASE + "/w/relaydesk?step=ar");
  step("trace advances after approval", /AR approved · credit posted/.test(await p.locator("main").innerText()));

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => { console.error(e); console.log(JSON.stringify(report, null, 2)); process.exit(1); });

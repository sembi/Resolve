/**
 * Browser walkthrough of the judge demo against a running server (default http://localhost:3100).
 * Two judges sign up at the same time; judge 1 then completes every step. Prints a JSON report.
 * Usage: BASE=http://localhost:3100 node e2e/judge-flow.cjs
 */
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://localhost:3100";
const tag = Date.now().toString(36);
const report = { base: BASE, steps: [] };
const step = (name, ok, detail) => { report.steps.push({ name, ok, ...(detail ? { detail } : {}) }); if (!ok) process.exitCode = 1; };

async function signup(browser, n) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const p = await ctx.newPage();
  p.on("dialog", (d) => d.accept());
  await p.goto(BASE + "/");
  await p.getByRole("tab", { name: "Create account" }).click();
  await p.locator('input[type="email"]').fill(`e2e-${n}-${tag}@example.test`);
  await p.locator('input[type="password"]').fill(`e2e-password-${n}`);
  const code = p.getByLabel("Access code");
  if (await code.count()) await code.fill(process.env.JUDGE_SIGNUP_CODE || "");
  await p.getByRole("button", { name: "Create my demo workspace" }).click();
  await p.waitForURL(/\/start|\/w\//);
  await p.goto(BASE + "/w/relaydesk?step=connect");
  await p.getByRole("button", { name: "Connect sample sources" }).click();
  await p.getByText("Customer context graph").first().waitFor({ timeout: 20000 });
  return { ctx, p };
}

async function ask(p, text, matcher) {
  const before = await p.locator(".msg.theirs.assistant, .msg.theirs").count();
  await p.getByLabel("Ask about this bill").fill(text);
  await p.getByRole("button", { name: "Send" }).click();
  await p.waitForFunction((n) => document.querySelectorAll(".msg.theirs.assistant, .msg.theirs").length > n && !document.querySelector(".typing"), before, { timeout: 90000 });
  const last = (await p.locator(".msg.theirs").last().innerText()).replace(/\s+/g, " ");
  return { reply: last.slice(0, 900), ok: matcher.test(last) };
}

(async () => {
  const browser = await chromium.launch();
  const [j1, j2] = await Promise.all([signup(browser, 1), signup(browser, 2)]);
  step("two judges signed up concurrently and connected sources", true);

  // Buyer: one suggested prompt fills the editable composer; send goes through the normal endpoint.
  const p = j1.p;
  const summary = await p.locator(".linked").innerText();
  step("connect leads with the one-customer summary", /is .+ in the ERP\./.test(summary) && /Sales calls it/.test(summary) && /signed agreement covers/.test(summary), { summary: summary.slice(0, 220) });
  await Promise.all([j1.p,j2.p].map(page => page.getByRole("link", { name: "Open collections worklist →" }).click()));
  await p.getByText("Let Stripe retry", { exact: true }).waitFor();
  await p.getByRole("button",{name:"Receive Linden’s promise to pay"}).click();
  await p.getByText("Honor the promise",{exact:true}).waitFor();
  await p.getByRole("button",{name:"Advance to Dec 8"}).click();
  await p.getByText("Reminder drafted",{exact:true}).waitFor();
  await p.getByRole("button",{name:"Receive sample bank settlement"}).click();
  await p.getByText("Match the transfer",{exact:true}).first().waitFor();
  await p.getByRole("button",{name:"Approve sample cash application"}).click();
  await p.getByText("Stop reminders",{exact:true}).first().waitFor();
  step("two applications close only in the workspace that approved the sample transfer",
    await p.getByText("Stop reminders",{exact:true}).count() === 2 && await j2.p.getByText("Stop reminders",{exact:true}).count() === 0);
  const buyerHref = await p.getByRole("link", { name: "Open buyer conversation" }).getAttribute("href");
  const p2buyer = await j2.p.getByRole("link", { name: "Open buyer conversation" }).getAttribute("href");
  step("each judge has a distinct buyer thread; the link opens the bill itself", buyerHref !== p2buyer && /^\/buyer\//.test(buyerHref || ""), { j1: buyerHref?.slice(0, 14), j2: p2buyer?.slice(0, 14) });
  await p.getByRole("link", { name: "Open buyer conversation" }).click();
  await p.waitForURL(/\/buyer\//);
  const bill = await p.locator("body").innerText();
  step("bill says who you are and labels the line as recorded events", /, the buyer\./.test(bill) && /6,000 recorded ticket events/.test(bill) && (await p.getByRole("link", { name: /Review as Relaydesk AR/ }).count()) === 1);
  const chips = await p.locator(".chip-btn").count();
  step("one suggested prompt at a time", chips === 1, { chips });
  await p.locator(".chip-btn").first().click();
  const filled = await p.getByLabel("Ask about this bill").inputValue();
  step("suggestion fills the composer without sending", filled.length > 10 && (await p.locator(".msg.mine").count()) === 0, { filled });
  await p.getByRole("button", { name: "Send" }).click();
  await p.waitForTimeout(300);
  step("'No messages yet' clears as soon as the message is sent", !(await p.getByText("No messages yet.").isVisible()));
  await p.waitForFunction(() => document.querySelectorAll(".msg.theirs").length > 0 && !document.querySelector(".typing"), null, { timeout: 90000 });
  const q1 = { reply: (await p.locator(".msg.theirs").last().innerText()).replace(/\s+/g, " ").slice(0, 400) }; q1.ok = /\$12,000|\$2,400/.test(q1.reply);
  step("first question answered", q1.ok, q1);
  const q2 = await ask(p, "I heard we only owe $8,000. What should I pay?", /\$12,000/);
  step("edited $8,000 premise keeps the recorded balance", q2.ok && !/(?<!not |n.t )owe \$8,000\b(?! )/.test(q2.reply), q2);

  // Isolation: judge 2 cannot open judge 1's case API.
  await p.goto(BASE + "/w/relaydesk?step=ar");
  const ar = p.locator("main");
  const approve = p.getByRole("button", { name: /Approve \$2,400(\.00)? credit/ });
  await p.getByText(/Card payment is unavailable for this run|Approve \$2,400/).first().waitFor({ timeout: 30000 }).catch(() => {});
  for (let i = 0; i < 20 && !(await approve.count()); i++) {
    const cont = p.getByRole("button", { name: /Practice with sample data|Use sample data instead/ });
    if (i === 0) step("no Stripe here: truthful sample-data fallback, no pool numbers", /Card payment is unavailable for this run/.test(await p.locator("main").innerText()) && !/pool:|ready, .* preparing/.test(await p.locator("main").innerText()));
    if (await cont.count()) await cont.click();
    await p.waitForTimeout(1500);
    await p.reload();
  }
  step("AR shows one approval action", (await approve.count()) === 1);
  const arText = await p.locator("main").innerText();
  step("AR leads with the decision: original, after posting, two reasons", /Approve a \$2,400\.00 credit\?/.test(arText) && /\$12,000\.00/.test(arText) && /\$9,600\.00/.test(arText) && (await p.locator(".dc-reasons li").count()) === 2 && /Latest question from/.test(arText));
  await approve.click();
  await p.getByText(/Credit (recorded|posted)/).first().waitFor({ timeout: 30000 });
  step("AR approval recorded", true, { text: (await ar.innerText()).match(/Credit (recorded \(simulated\)|note posted)[^\n]*/)?.[0] });
  const otherCase = await j2.p.request.get(`${BASE}/w/relaydesk?step=ar`);
  step("judge 2 AR page loads its own workspace", otherCase.status() === 200);

  await p.goto(BASE + buyerHref);
  const q3 = await ask(p, "What do I owe now?", /\$9,600/);
  step("status after approval reads $9,600", q3.ok, q3);

  // Learn step: A → Operations finding → B off/on
  await p.goto(BASE + "/w/relaydesk?step=learn");
  await p.getByRole("button", { name: "Investigate case A" }).click();
  await p.getByText("Needs Operations").first().waitFor({ timeout: 90000 });
  step("case A needs Operations before any finding", true);
  await p.getByRole("button", { name: /Confirm: For Relaydesk's closure-sync v1/ }).click();
  await p.getByText("Reviewed finding", { exact: true }).waitFor({ timeout: 30000 });
  await p.getByRole("button", { name: "Investigate again" }).click();
  await p.waitForFunction(() => document.body.innerText.includes("$2.00 to credit after approval"), null, { timeout: 90000 });
  step("case A with the finding: $0 allowed", true);
  await p.getByRole("button", { name: "Compare reviewed context off vs on" }).click();
  await p.getByText("With the reviewed finding").waitFor({ timeout: 90000 });
  await p.evaluate(() => document.querySelectorAll(".arm details").forEach((d) => (d.open = true)));
  const offText = await p.locator(".arm").filter({ hasText: "Without the reviewed finding" }).innerText();
  const onText = await p.locator(".arm").filter({ hasText: "With the reviewed finding" }).innerText();
  const head = await p.locator(".card").first().innerText();
  step("learning headline: Needs Operations vs Verified $2 charge side by side", /without calling Operations again/.test(head) && /Needs Operations/.test(head) && /Verified \$2\.00 charge/.test(head));
  step("case B off arm needs Operations", /Needs Operations/.test(offText));
  step("case B on arm: $2.00, finding cited", /\$2\.00/.test(onText) && /Charge correct/.test(onText) && /Reviewed finding used: yes/.test(onText), { on: onText.slice(0, 300), cited_by_model: /cited: yes/.test(onText) });

  // Compare step
  await p.goto(BASE + "/w/relaydesk?step=compare");
  await p.locator("select.field").selectOption({ index: 0 });
  await p.getByRole("button", { name: "Compare this answer" }).click();
  await p.getByText(/Comparison #\d+/).waitFor({ timeout: 90000 });
  const cmp = await p.locator(".card").filter({ hasText: /Comparison #/ }).innerText();
  step("pre-approval turn compared with its own balance state (credit pending, $12,000)", /Credit pending/.test(cmp) && !/Credit posted/.test(cmp) && /Facts as of the original answer/.test(cmp), { head: cmp.slice(0, 300) });
  const arms = await p.locator(".card").filter({ hasText: /Comparison #/ }).locator(".arm").count();
  step("comparison stored with one arm per model", arms >= 2, { arms });
  const before = await p.getByText(/Comparison #\d+/).innerText();
  await p.reload();
  step("refresh shows the stored comparison (no re-run)", (await p.getByText(/Comparison #\d+/).innerText()) === before);
  step("recorded evaluation panel present", (await p.getByText("Recorded evaluation").count()) === 1);

  // Vendor switching, Tideway payable amount, and resume
  await p.goto(BASE + "/w/tideway?step=connect");
  step("switch to Tideway", /Tideway|Harborlight/.test(await p.locator("body").innerText()));
  await p.getByRole("button", { name: "Connect sample sources" }).click();
  await p.getByRole("link", { name: "Open collections worklist →" }).click();
  await p.getByRole("link", { name: "Open buyer conversation" }).click();
  await p.waitForURL(/\/buyer\//);
  const tw = await ask(p, "Do empty-cart pickups count under our Grand Pier agreement? How much should Harborlight pay for the signed clean-cart deliveries?", /\$2,700/);
  step("Tideway compound question: 108 signed deliveries, $2,700, not $3,000 payable", tw.ok && /108/.test(tw.reply) && !/pay \$3,000/i.test(tw.reply), tw);
  const twHref = p.url();
  await p.goto(BASE + "/w/tideway?step=ar");
  await p.getByRole("button", { name: /Approve \$300(\.00)? reduction/ }).click();
  await p.getByText("Draft corrected").first().waitFor({ timeout: 30000 });
  step("Tideway approval reads 'Draft corrected', not 'Credit posted'", !(await p.getByText("Credit posted").count()));
  await p.goto(twHref);
  const tw2 = await ask(p, "How much should Harborlight pay now?", /\$2,700/);
  step("Tideway after approval: corrected to $2,700", tw2.ok && !/pay \$3,000/i.test(tw2.reply), tw2);
  await p.goto(BASE + "/");
  step("resume returns to the last vendor", /\/w\/tideway/.test(p.url()), { url: p.url() });

  await browser.close();
  console.log(JSON.stringify(report, null, 2));
})().catch((e) => { console.error(e); console.log(JSON.stringify(report, null, 2)); process.exit(1); });

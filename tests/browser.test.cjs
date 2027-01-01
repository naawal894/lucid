/* End-to-end journeys in real Chrome, one isolated context per account. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright-core");
const { start } = require("../scripts/stack.cjs");
const { call, logins } = require("../scripts/client.cjs");
let stack, browser, tk;
const shots = "evidence/screens";
test.before(async () => {
  fs.mkdirSync(shots, { recursive: true });
  stack = await start({ base: 8500, dir: ".local/browser", fresh: true });
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "chrome",
  });
  tk = await logins(stack.url);
});
test.after(async () => {
  await browser?.close();
  await stack?.stop();
});
const wide = { width: 1366, height: 900 };
const phone = { width: 390, height: 844 };
async function seat(role, viewport = wide) {
  const ctx = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.goto(stack.url);
  await page.getByLabel("Seat").selectOption(role);
  await page.getByLabel("Passphrase").fill(`${role}-local`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sign out" }).waitFor();
  return page;
}
const go = (p, path) => p.goto(stack.url + path);
const press = (p, bit) =>
  p.getByRole("button", { name: bit ? "Release 1" : "Hold 0" }).click();
const fits = async (p) =>
  assert.ok(
    await p.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    "no sideways page scroll",
  );

test("journey 1: three seats rehearse, publish, replay and annotate", async () => {
  const [k, i, e] = await Promise.all([
    seat("keeper"),
    seat("iris", phone),
    seat("echo", phone),
  ]);
  await Promise.all([k, i, e].map((p) => go(p, "/theatre/bridge")));
  await k.getByLabel("World").selectOption("D");
  await k.getByLabel("Line").selectOption("iris");
  await k.getByRole("button", { name: "Open dive" }).click();
  await i.getByText("Beat 1 of 3").waitFor();
  await i.screenshot({ path: `${shots}/iris-390-open.png`, fullPage: true });
  await fits(i);
  for (const [n, [a, b]] of [
    [0, 0],
    [0, 0],
    [1, 0],
  ].entries()) {
    await e.getByText(`Beat ${n + 1} of 3`).waitFor();
    // Keyboard only for Iris
    const button = i.getByRole("button", { name: a ? "Release 1" : "Hold 0" });
    await i.getByText(`Beat ${n + 1} of 3`).waitFor();
    await button.focus();
    await i.keyboard.press("Enter");
    if (n < 2) await i.getByTestId("sealed").waitFor();
    if (n === 2)
      await e.screenshot({
        path: `${shots}/echo-390-message.png`,
        fullPage: true,
      });
    if (n === 2)
      assert.match(
        await e.getByTestId("message").textContent(),
        /Iris|other guide chose 0/,
      );
    await press(e, b);
  }
  await i.getByText("All beats are complete").waitFor();
  await k.getByRole("button", { name: "Publish this dive" }).click();
  await i.getByRole("link", { name: "Open the public record" }).click();
  await i.getByRole("button", { name: "Next beat" }).click();
  await i.getByText("Beat 2 of 3").waitFor();
  await i.getByLabel("Note").fill("Lanterns came on here");
  await i.getByRole("button", { name: "Add note" }).click();
  await i.getByTestId("notes").getByText("Lanterns came on here").waitFor();
  await fits(i);
  await i.screenshot({ path: `${shots}/iris-390-archive.png`, fullPage: true });
  await go(k, "/archive/bridge");
  await k.getByText("Add a correction for world D").click();
  await k.getByLabel("End beat (not included)").fill("3");
  await k.getByLabel("One tile per beat").fill("-++- +--+");
  await k.getByLabel("Reason").fill("Wrong street");
  await k.getByRole("button", { name: "Append correction" }).click();
  await k.getByText("Accepted as archive sequence 1").waitFor();
  await k.getByLabel("Archive sequence").selectOption("1");
  await k
    .getByTestId("interpretation-1")
    .getByText("After correction 1")
    .waitFor();
  await k
    .getByTestId("interpretation-1")
    .getByText("Stored through journal version 8 of 8")
    .waitFor();
  await k.screenshot({
    path: `${shots}/keeper-1366-archive.png`,
    fullPage: true,
  });
  for (const p of [k, i, e]) assert.deepEqual(p.errors, []);
});

test("journey 2: offline draft, lost reply, reload and a second window", async () => {
  const url = `${stack.url}/api/dive/dark`;
  await call(url, tk.keeper, {
    key: "o",
    action: "open",
    version: 0,
    world: "C",
    channel: "iris",
  });
  const i = await seat("iris", phone);
  await go(i, "/theatre/dark");
  await i.getByText("Beat 1 of 3").waitFor();
  // The choice reaches the server but its reply is lost.
  let cut = true;
  let sent = false;
  await i.route("**/api/dive/dark", async (r) => {
    if (r.request().method() === "POST" && cut) {
      await r.fetch();
      sent = true;
      return r.abort();
    }
    return cut && sent ? r.abort() : r.continue();
  });
  await press(i, 0);
  await i.waitForTimeout(500);
  assert.equal(sent, true);
  cut = false;
  await i.reload();
  await i.getByTestId("sealed").waitFor();
  await i.getByText("Choices made on this device").click();
  await i.getByText("only its reply was lost").waitFor();
  await call(url, tk.echo, {
    key: "e1",
    action: "choose",
    seat: "echo",
    beat: 1,
    bit: 0,
  });
  await i.getByText("Beat 2 of 3").waitFor();
  // Offline: draft, while another window for the same seat seals the other bit.
  await i.context().setOffline(true);
  await press(i, 1);
  await i.getByText("Draft waiting").waitFor();
  await i.screenshot({ path: `${shots}/iris-390-offline.png`, fullPage: true });
  await call(url, tk.iris, {
    key: "other-window",
    action: "choose",
    seat: "iris",
    beat: 2,
    bit: 0,
  });
  await i.context().setOffline(false);
  await i.getByText("Another window for this seat already sealed 0").waitFor();
  const k = await call(url, tk.keeper);
  assert.deepEqual(k.trace, [{ iris: 0, echo: 0 }]);
  assert.deepEqual(k.pending, { iris: 0 });
  // A session revoked while away is recovered by signing in again.
  await i.context().clearCookies();
  const sql = new (require("pg").Client)({
    connectionString: stack.env.DATABASE_URL,
  });
  await sql.connect();
  await sql.query("UPDATE session SET revoked=true WHERE actor='iris'");
  await sql.end();
  await i.getByText("Your session ended").waitFor();
  await i.getByLabel("Passphrase").fill("iris-local");
  await i.getByRole("button", { name: "Sign in" }).click();
  await i.getByText("Beat 2 of 3").waitFor();
  assert.deepEqual(i.errors, []);
});

test("journey 3: official dive, policy comparison and certificates", async () => {
  const [k, i, e] = await Promise.all([
    seat("keeper"),
    seat("iris"),
    seat("echo"),
  ]);
  await Promise.all([k, i, e].map((p) => go(p, "/theatre/gala")));
  await k.getByLabel("World").selectOption("A");
  await k.getByLabel("Designation").selectOption("official");
  await k.getByLabel("Test ticket").fill("2");
  await k.getByRole("button", { name: "Open dive" }).click();
  for (let b = 1; b <= 3; b++)
    for (const p of [e, i]) {
      await p.getByText(`Beat ${b} of 3`).waitFor();
      await p.locator(".choices button:enabled").first().click();
    }
  await k.getByRole("button", { name: "Publish this dive" }).click();
  await k.getByRole("link", { name: "Open the public record" }).click();
  await k.getByText("TEST MODE").first().waitFor();
  await k.screenshot({
    path: `${shots}/keeper-1366-official.png`,
    fullPage: true,
  });
  await k.getByRole("link", { name: "Policy lab" }).click();
  await k.getByRole("button", { name: "Policy 1, world A" }).click();
  await k.getByTestId("run").getByText("Intact").first().waitFor();
  const box = await Promise.all(
    ["left", "right"].map((s) => k.getByTestId(`policy-${s}`).boundingBox()),
  );
  assert.ok(
    Math.abs(box[0].y - box[1].y) < 2 && box[1].x > box[0].x,
    "side by side at 1366",
  );
  await k.getByTestId("apart").waitFor();
  await k.screenshot({ path: `${shots}/keeper-1366-lab.png`, fullPage: true });
  await k.getByRole("link", { name: "Certificates" }).click();
  await k.getByTestId("mode-silent").getByText("15/2").waitFor();
  await k.screenshot({
    path: `${shots}/keeper-1366-certificates.png`,
    fullPage: true,
  });
  for (const p of [k, i, e]) assert.deepEqual(p.errors, []);
});

test("curtain: two worlds with one Iris history look the same in the browser", async () => {
  const look = async (world, bit) => {
    const id = `twin-${world.toLowerCase()}`;
    const url = `${stack.url}/api/dive/${id}`;
    await call(url, tk.keeper, {
      key: "o",
      action: "open",
      version: 0,
      world,
      channel: "silent",
    });
    const p = await seat("iris", phone);
    const traffic = [];
    p.on("response", async (r) => {
      if (r.url().includes(`/api/dive/${id}`) && !r.url().endsWith("/feed"))
        traffic.push([r.status(), await r.text().catch(() => "")]);
    });
    await go(p, `/theatre/${id}`);
    await p.getByText("Beat 1 of 3").waitFor();
    await press(p, 0);
    await p.getByTestId("sealed").waitFor();
    await call(url, tk.echo, {
      key: "e",
      action: "choose",
      seat: "echo",
      beat: 1,
      bit,
    });
    await p.getByText("Beat 2 of 3").waitFor();
    await p.waitForTimeout(700);
    const page = await p.locator("main").innerText();
    const stored = await p.evaluate(async () => {
      const db = await new Promise((r) => {
        const q = indexedDB.open("lucid-v2");
        q.onsuccess = () => r(q.result);
      });
      const all = (s) =>
        new Promise((r) => {
          const q = db.transaction(s).objectStore(s).getAll();
          q.onsuccess = () => r(q.result);
        });
      return {
        views: await all("views"),
        drafts: await all("drafts"),
        local: { ...localStorage },
        session: { ...sessionStorage },
      };
    });
    // Excluded: dive name, client command key and wall-clock time of a draft.
    stored.drafts.forEach((d) => {
      delete d.id;
      delete d.at;
    });
    await p.context().close();
    const body = JSON.stringify({
      page,
      stored,
      traffic: [...new Set(traffic.map(String))].sort(),
    });
    return body
      .replaceAll(id, "DIVE")
      .replace(/receipt\/[0-9a-f-]+/g, "receipt/KEY");
  };
  const [a, b] = [await look("A", 0), await look("B", 0)];
  assert.equal(a, b);
  const c = await look("C", 0);
  assert.notEqual(a, c, "a legitimate cue difference at beat 2 is visible");
});

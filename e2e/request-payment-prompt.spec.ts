import { expect, test, type Page } from "@playwright/test";

/** Browse → claim → track, with every API response mocked. */
const requester = { id: 7001, name: "Rhea Requester", helper_status: "none" };
const helper = { id: 7002, name: "Hank Helper", helper_status: "approved" };
const base = {
  id: 4242, title: "Emergency ride", description: null, category: "transportation", urgency: "emergency",
  payment_type: "immediate", pay_it_forward_amount: 12, requester_id: requester.id, lat: 32.75, lng: -97.33,
  created_at: "2026-12-26T00:00:00.000Z",
};

async function open(page: Page, viewer: typeof requester, path: string, state: { claimed: boolean }) {
  await page.addInitScript((user) => {
    window.localStorage.setItem("niakofa_user", JSON.stringify(user));
    window.localStorage.setItem("niakofa_token", "browser-test-token");
  }, { ...viewer, email: "t@example.test", approval_status: "approved", account_type: "member", trust_score: 50, created_at: "2026-01-01T00:00:00.000Z" });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const current = { ...base, status: state.claimed ? "claimed" : "open", helper_id: state.claimed ? helper.id : null, helper_name: state.claimed ? helper.name : null };
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/api/requests" ) return json([current]);
    if (url.pathname === `/api/requests/${base.id}`) return json(current);
    if (url.pathname === `/api/requests/${base.id}/claim`) { state.claimed = true; return json({ ...current, status: "claimed", helper_id: helper.id }); }
    if (url.pathname === `/api/stripe/payment-due/${base.id}`) return json({ due: true });
    return json({ error: "Unstubbed browser-test request" }, 404);
  });
  await page.goto(path);
}

const prompt = (page: Page) => page.getByRole("button", { name: "Complete Payment — $12.00" });

test("requester still sees the payment prompt after browse, claim and track", async ({ browser }) => {
  const state = { claimed: false };
  const requesterPage = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await open(requesterPage, requester, "/requests", state);
  await requesterPage.getByRole("button", { name: "View request" }).click();
  await expect(requesterPage).toHaveURL(/\/request\/4242\/view$/);
  await expect(prompt(requesterPage)).toBeVisible();

  const helperPage = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await open(helperPage, helper, "/request/4242/view", state);
  await expect(prompt(helperPage)).toHaveCount(0);
  await helperPage.getByRole("button", { name: /Accept This Request/ }).click();
  await expect.poll(() => state.claimed).toBe(true);

  await requesterPage.goto("/request/4242/track");
  await expect(prompt(requesterPage)).toBeVisible();

  for (const path of ["/request/4242", "/request/4242/track"]) {
    await helperPage.goto(path);
    // Wait for the loaded screen: the active job screen has no title.
    await expect(helperPage.getByText(path.endsWith("track") ? "Emergency ride" : "Cancel Claim").first()).toBeVisible();
    await expect(prompt(helperPage)).toHaveCount(0);
  }
});

test("assigned helper can record the start of work after arriving", async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  let started = false;
  await open(page, helper, "/", { claimed: true });
  await page.route(`**/api/requests/${base.id}`, (route) => route.fulfill({ json: { ...base, status: "arrived", helper_id: helper.id, work_started_at: null } }));
  await page.route(`**/api/requests/${base.id}/work-start`, (route) => { started = true; return route.fulfill({ json: {} }); });
  await page.goto(`/request/${base.id}`);
  await page.getByRole("button", { name: "Start Work" }).click();
  await expect.poll(() => started).toBe(true);
  await expect(page.getByRole("button", { name: "Start Work" })).toHaveCount(0);
});

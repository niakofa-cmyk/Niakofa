import { expect, test } from "@playwright/test";

/** Account language wins over the device, and is cleared on logout. API mocked. */
const user = {
  id: 7003, name: "Elena Vecina", email: "e@example.test", approval_status: "approved", account_type: "member",
  is_helper: true, helper_status: "approved", trust_score: 50, created_at: "2026-01-01T00:00:00.000Z",
};

test("dashboard and settings follow the account language until logout", async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await page.addInitScript((u) => {
    if (window.sessionStorage.getItem("seeded")) return;
    window.sessionStorage.setItem("seeded", "1");
    window.localStorage.setItem("niakofa_user", JSON.stringify(u));
    window.localStorage.setItem("niakofa_token", "browser-test-token");
    window.localStorage.setItem("niakofa_lang", "en");
  }, user);
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === `/api/users/${user.id}/settings`) return route.fulfill({ json: { preferred_language: "es" } });
    if (pathname === `/api/users/${user.id}` || pathname === "/api/users/me") return route.fulfill({ json: user });
    return route.fulfill({ status: 404, json: { error: "Unstubbed browser-test request" } });
  });

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Hola de nuevo, Elena" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  await page.screenshot({ path: test.info().outputPath("dashboard-es.png") });

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Configuración" })).toBeVisible();
  await expect(page.getByText("Ajustes de ayudante")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("settings-es.png") });

  await page.goto("/dashboard");
  await page.getByRole("button", { name: /Elena Vecina/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Abrir menú de navegación" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("mobile-es.png") });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await page.evaluate(() => window.localStorage.getItem("niakofa_lang"))).toBeNull();
});

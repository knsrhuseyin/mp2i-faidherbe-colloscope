import { test, expect } from "@playwright/test";
import DEFAULT from "../src/default-data.js";
const baseReport = (days) => ({
  schema: 1,
  source: "cloudflare-web-analytics",
  host: "mp2i-faidherbe.pages.dev",
  days,
  range: { start: "2026-12-03T00:00:00Z", end: "2026-12-09T08:30:00Z" },
  fetched_at: "2026-12-09T08:30:00Z",
  metrics: { visits: days === 1 ? 10 : 200, page_views: days === 1 ? 12 : 240 },
  daily: Array.from({ length: days }, (_, i) => ({
    date: "2026-12-" + String(i + 1).padStart(2, "0"),
    visits: i + 1,
    page_views: i + 2,
  })),
  countries: [{ name: "FR", page_views: 230 }],
  browsers: [
    { name: "Firefox", page_views: 120 },
    { name: "<img src=x onerror=alert(1)>", page_views: 3 },
  ],
  devices: [{ name: "mobile", page_views: 180 }],
});
test("private statistics show real report metadata, periods, safe labels and token controls", async ({
  page,
}, info) => {
  const errors = [],
    writes = [];
  let configured = false,
    refuse = false;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("collo-group-v2", "14");
    sessionStorage.setItem("collo-admin-token", "fixture-owner");
  });
  await page.route("**/config.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'window.COLLOSCOPE_CONFIG={API_URL:"http://127.0.0.1:4173"}',
    }),
  );
  await page.route("**/api/**", (route) => {
    const request = route.request(),
      u = new URL(request.url()),
      path = u.pathname;
    if (path === "/api/admin/analytics") {
      if (refuse) return route.fulfill({ status: 401, json: { error: "Session expirée" } });
      expect(request.headers().authorization).toBe("Bearer fixture-owner");
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        writes.push(body);
        configured = body.action === "save";
        return route.fulfill({ json: { ok: true, configured } });
      }
      return route.fulfill({
        json: {
          configured,
          ready: true,
          stale: !configured,
          report: baseReport(Number(u.searchParams.get("days") || 7)),
          refresh_error: null,
        },
      });
    }
    return route.fulfill({
      json:
        path === "/api/colloscope"
          ? { data: DEFAULT, updated_at: "2026-12-01T00:00:00Z" }
          : path === "/api/admin/session"
            ? { authenticated: true }
            : path === "/api/push/config"
              ? { enabled: false }
              : {},
    });
  });
  await page.goto("/");
  await page.locator("#adminOpen").click();
  await page.locator("[data-admin-tab=analytics]").click();
  await expect(page.locator("#analyticsVisits")).toHaveText("200");
  await expect(page.locator("#analyticsViews")).toHaveText("240");
  await expect(page.locator("#analyticsRatio")).toHaveText("1,2");
  await expect(page.locator("#analyticsChart .analytics-chart-column")).toHaveCount(7);
  await expect(page.locator("#analyticsCountries")).toContainText("France");
  await expect(page.locator("#analyticsDevices")).toContainText("Téléphone");
  await expect(page.locator("#analyticsBrowsers img")).toHaveCount(0);
  await expect(page.locator("#saveAdmin")).toBeHidden();
  await expect(page.locator("#analyticsNotice")).toContainText("enregistré");
  await page.screenshot({
    path: `/tmp/collo-analytics-overview-${info.project.name}.png`,
    fullPage: true,
  });
  await page.locator("#analyticsDays").selectOption("1");
  await expect(page.locator("#analyticsVisits")).toHaveText("10");
  await expect(page.locator("#analyticsChart .analytics-chart-column")).toHaveCount(1);
  await page.locator("#analyticsDays").selectOption("30");
  await expect(page.locator("#analyticsChart .analytics-chart-column")).toHaveCount(30);
  await page.locator(".analytics-daily summary").click();
  await expect(page.locator("#analyticsDailyBody tr")).toHaveCount(30);
  expect(
    await page.locator("#analyticsPanel").evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(false);
  await page.screenshot({ path: `/tmp/collo-analytics-${info.project.name}.png`, fullPage: true });
  await page.locator(".analytics-settings summary").click();
  await page.locator("#analyticsToken").fill("fixture_private_read_only_0123456789012345");
  await page.locator("#analyticsSaveToken").click();
  await expect(page.locator("#analyticsToken")).toHaveValue("");
  await expect(page.locator("#analyticsConnectionStatus")).toContainText("activée");
  expect(writes[0].action).toBe("save");
  await expect(page.locator("#analyticsNotice")).toContainText("à jour");
  await page.locator("#analyticsRemoveToken").click();
  await expect(page.locator("#analyticsConnectionStatus")).toContainText("à configurer");
  await expect(page.locator("#analyticsVisits")).toHaveText("200");
  refuse = true;
  await page.locator("#analyticsRefresh").click();
  await expect(page.locator("#adminLogin")).toBeVisible();
  await expect(page.locator("#analyticsChart .analytics-chart-column")).toHaveCount(0);
  await expect(page.locator("#analyticsVisits")).toHaveText("—");
  expect(errors).toEqual([]);
});

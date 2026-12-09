import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./src/index.js";
import DEFAULT from "./src/default-data.js";
import {
  analyticsQuery,
  analyticsRange,
  analyticsReport,
  fetchAnalytics,
  configureAnalytics,
  getAnalytics,
  removeAnalyticsCredential,
} from "./src/analytics.js";
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("./migrations/0001_initial.sql", import.meta.url), "utf8"));
db.exec(readFileSync(new URL("./migrations/0007_admin_analytics.sql", import.meta.url), "utf8"));
const env = {
  ADMIN_PASSWORD: "fixture-password",
  SESSION_SECRET: "fixture-encryption-secret-not-deployed",
  ALLOWED_ORIGINS: "https://collo.test",
  DB: {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let params = [];
      return {
        bind(...args) {
          params = args;
          return this;
        },
        async first() {
          return stmt.get(...params) || null;
        },
        async run() {
          return { meta: { changes: stmt.run(...params).changes } };
        },
        runSync() {
          return stmt.run(...params);
        },
      };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((x) => x.runSync());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  },
};
const raw = {
  data: {
    viewer: {
      accounts: [
        {
          totals: [{ count: 24, sum: { visits: 20 } }],
          daily: [{ count: 24, sum: { visits: 20 }, dimensions: { date: "2026-12-09" } }],
          countries: [{ count: 24, dimensions: { countryName: "FR" } }],
          browsers: [{ count: 24, dimensions: { userAgentBrowser: "Firefox" } }],
          devices: [{ count: 24, dimensions: { deviceType: "desktop" } }],
        },
      ],
    },
  },
  errors: null,
};
const now = new Date("2026-12-09T08:30:00Z");
assert.deepEqual(analyticsRange(7, now), {
  start: "2026-12-03T00:00:00.000Z",
  end: now.toISOString(),
});
assert.throws(() => analyticsRange(31, now));
assert.match(analyticsQuery(7, now), /requestHost: "mp2i-faidherbe.pages.dev"/);
assert.match(analyticsQuery(7, now), /siteTag: "1f0b6858c8f64fd48651e8b523882180"/);
const report = analyticsReport(raw, 7, now);
assert.equal(report.daily.length, 7);
assert.equal(report.daily[0].visits, 0);
assert.equal(report.metrics.visits, 20);
assert.equal(report.daily.at(-1).visits, 20);
assert.throws(() => analyticsReport({ errors: [{ message: "private" }] }, 7, now));
const token = "fixture_private_cloudflare_token_0123456789";
let calls = 0;
const upstream = async (url, options) => {
  calls++;
  assert.equal(url, "https://api.cloudflare.com/client/v4/graphql");
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers.authorization, "Bearer " + token);
  return Response.json(raw);
};
assert.equal((await fetchAnalytics(token, 7, upstream, now)).metrics.page_views, 24);
for (const response of [
  new Response("private upstream", { status: 403 }),
  new Response("invalid json"),
  new Response("x".repeat(262145)),
])
  await assert.rejects(
    () => fetchAnalytics(token, 7, async () => response, now),
    (e) => !e.message.includes("private upstream"),
  );
await configureAnalytics(env, { action: "save", token }, upstream);
const sealed = db.prepare("SELECT value FROM admin_analytics WHERE key='credential'").get().value;
assert.equal(sealed.includes(token), false);
const fetched = await getAnalytics(env, 7, upstream);
assert.equal(fetched.configured, true);
assert.equal(JSON.stringify(fetched).includes(token), false);
const before = calls;
await getAnalytics(env, 7, upstream);
assert.equal(calls, before);
await assert.rejects(() => configureAnalytics(env, { action: "save", token: "bad" }, upstream));
assert.equal(
  db.prepare("SELECT value FROM admin_analytics WHERE key='credential'").get().value,
  sealed,
);
await assert.rejects(() =>
  configureAnalytics(
    env,
    { action: "save", token },
    async () => new Response("private", { status: 403 }),
  ),
);
assert.equal(
  db.prepare("SELECT value FROM admin_analytics WHERE key='credential'").get().value,
  sealed,
);
const later = new Date(Date.now() + 600000);
const stale = await getAnalytics(
  env,
  7,
  async () => {
    throw new Error("private token " + token);
  },
  later,
);
assert.equal(stale.stale, true);
assert.equal(stale.ready, true);
assert.equal(JSON.stringify(stale).includes(token), false);
await removeAnalyticsCredential(env);
const stored = await getAnalytics(env, 7, upstream);
assert.equal(stored.configured, false);
assert.equal(stored.ready, true);
const call = (path, { auth, method = "GET", origin, body } = {}) =>
  worker.fetch(
    new Request("https://api.test" + path, {
      method,
      headers: {
        ...(auth ? { authorization: "Bearer " + auth } : {}),
        ...(origin ? { origin } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
  );
for (const method of ["GET", "POST"])
  assert.equal(
    (
      await call("/api/admin/analytics", {
        method,
        ...(method === "POST" ? { body: { action: "remove" } } : {}),
      })
    ).status,
    401,
  );
const auth = (
  await (
    await call("/api/admin/login", { method: "POST", body: { password: env.ADMIN_PASSWORD } })
  ).json()
).token;
assert.equal((await call("/api/admin/analytics", { auth })).status, 200);
assert.equal((await call("/api/admin/analytics?days=999", { auth })).status, 400);
assert.equal(
  (await call("/api/admin/analytics", { auth, method: "POST", body: { action: "remove" } })).status,
  403,
);
assert.equal(
  (
    await call("/api/admin/analytics", {
      auth,
      method: "POST",
      origin: "https://evil.test",
      body: { action: "remove" },
    })
  ).status,
  403,
);
assert.equal(
  (
    await call("/api/admin/analytics", {
      auth,
      method: "POST",
      origin: "https://collo.test",
      body: { action: "remove" },
    })
  ).status,
  200,
);
assert.equal(db.prepare("SELECT count(*) n FROM colloscope_data").get().n, 0);
const privatePlanning = structuredClone(DEFAULT);
privatePlanning.groups[0].members_raw = "Fixture private student";
db.prepare("INSERT INTO colloscope_data (id,json,updated_at) VALUES (1,?,?)").run(
  JSON.stringify(privatePlanning),
  "2026-12-09T00:00:00Z",
);
const publicPlanning = await (await call("/api/colloscope")).json();
assert.ok(publicPlanning.data.groups.every((group) => group.members_raw === ""));
assert.equal(JSON.stringify(publicPlanning).includes("Fixture private student"), false);
console.log(
  "Analytics verified: host/site isolation, encryption, safe errors and bounds, atomic credential validation, cache and stale fallback, authenticated reads, origin checks, period bounds and untouched planning.",
);

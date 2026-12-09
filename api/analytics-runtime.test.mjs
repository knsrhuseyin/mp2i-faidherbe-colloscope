import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

let redirectStatus = 0;
const requests = [];
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modulesRoot: resolve("."),
    modules: [
      {
        type: "ESModule",
        path: resolve("analytics-runtime-fixture.js"),
        contents: `import { fetchAnalytics } from './src/analytics.js';
          export default { async fetch() {
            try { return Response.json(await fetchAnalytics('fixture_read_only_token_0123456789', 7)); }
            catch (e) { return Response.json({ error: e.message }, { status: e.status || 500 }); }
          } };`,
      },
      {
        type: "ESModule",
        path: resolve("src/analytics.js"),
        contents: readFileSync("src/analytics.js", "utf8"),
      },
    ],
    compatibilityDate: "2026-09-26",
    cf: false,
    outboundService: async (request) => {
      requests.push(new URL(request.url).hostname);
      assert.equal(new URL(request.url).hostname, "api.cloudflare.com");
      assert.equal(
        request.headers.get("authorization"),
        "Bearer fixture_read_only_token_0123456789",
      );
      if (redirectStatus)
        return new Response(null, {
          status: redirectStatus,
          headers: { location: "https://unexpected.test/collect" },
        });
      return Response.json({
        data: {
          viewer: { accounts: [{ totals: [{ count: 24, sum: { visits: 20 } }] }] },
        },
      });
    },
  }),
);
try {
  const response = await mf.dispatchFetch("https://runtime.test/");
  const report = await response.json();
  assert.equal(response.status, 200, JSON.stringify(report));
  assert.equal(report.metrics.visits, 20);
  assert.equal(report.metrics.page_views, 24);
  assert.equal(requests.length, 1);
  for (const status of [301, 302, 303, 307, 308]) {
    redirectStatus = status;
    const before = requests.length;
    assert.equal((await mf.dispatchFetch("https://runtime.test/")).status, 502);
    assert.equal(requests.length, before + 1, "A redirect must never forward the token");
  }
  console.log(
    "Analytics Workers runtime verified: upstream reads succeed and redirects never forward credentials.",
  );
} finally {
  await mf.dispose();
}

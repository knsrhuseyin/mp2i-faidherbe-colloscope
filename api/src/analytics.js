/** Owner-only Cloudflare RUM reports. Credentials are encrypted and never returned. */
export const ANALYTICS = Object.freeze({
  account: "46074ba519523ccc3e3f434b48ed26dd",
  site: "1f0b6858c8f64fd48651e8b523882180",
  host: "mp2i-faidherbe.pages.dev",
});
const CACHE_MS = 300_000;
const encoder = new TextEncoder();
const encode = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
export class AnalyticsError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function analyticsRange(days, now = new Date()) {
  if (![1, 7, 30].includes(days))
    throw new AnalyticsError("Choisis une période de 1, 7 ou 30 jours.");
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { start: start.toISOString(), end: now.toISOString() };
}
export function analyticsQuery(days, now = new Date()) {
  const range = analyticsRange(days, now);
  const filter = `{siteTag: "${ANALYTICS.site}", requestHost: "${ANALYTICS.host}", datetime_geq: "${range.start}", datetime_lt: "${range.end}"}`;
  const group = (name, limit, dimension, order = "count_DESC") =>
    `${name}: rumPageloadEventsAdaptiveGroups(limit: ${limit}, filter: ${filter}, orderBy: [${order}]) { count ${name === "daily" ? "sum { visits }" : ""} dimensions { ${dimension} } }`;
  return `query { viewer { accounts(filter: {accountTag: "${ANALYTICS.account}"}) {
    totals: rumPageloadEventsAdaptiveGroups(limit: 1, filter: ${filter}) { count sum { visits } }
    ${group("daily", 31, "date", "date_ASC")}
    ${group("countries", 6, "countryName")}
    ${group("browsers", 6, "userAgentBrowser")}
    ${group("devices", 6, "deviceType")}
  } } }`;
}
const count = (value) => {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new AnalyticsError("La réponse Cloudflare est illisible.", 502);
  return value;
};
export function analyticsReport(payload, days, now = new Date()) {
  const account = payload?.data?.viewer?.accounts?.[0];
  if (payload?.errors?.length || !account || !Array.isArray(account.totals))
    throw new AnalyticsError("Cloudflare n’a pas fourni de statistiques exploitables.", 502);
  const totals = account.totals[0],
    range = analyticsRange(days, now);
  const dailyRows = new Map((account.daily || []).map((r) => [r.dimensions.date, r]));
  const daily = [];
  for (let d = new Date(range.start); d <= now; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10),
      row = dailyRows.get(date);
    daily.push({
      date,
      page_views: row ? count(row.count) : 0,
      visits: row ? count(row.sum.visits) : 0,
    });
  }
  const rank = (name, dimension) =>
    (account[name] || []).slice(0, 6).map((row) => ({
      name: String(row.dimensions[dimension] || "Non renseigné").slice(0, 100),
      page_views: count(row.count),
    }));
  return {
    schema: 1,
    source: "cloudflare-web-analytics",
    host: ANALYTICS.host,
    days,
    range,
    fetched_at: now.toISOString(),
    metrics: {
      page_views: totals ? count(totals.count) : 0,
      visits: totals ? count(totals.sum.visits) : 0,
    },
    daily,
    countries: rank("countries", "countryName"),
    browsers: rank("browsers", "userAgentBrowser"),
    devices: rank("devices", "deviceType"),
  };
}
async function boundedJSON(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new AnalyticsError("Réponse Cloudflare vide.", 502);
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 262144) {
        await reader.cancel();
        throw new AnalyticsError("Réponse Cloudflare trop volumineuse.", 502);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  } finally {
    reader.releaseLock();
  }
}
export async function fetchAnalytics(token, days, fetchImpl = fetch, now = new Date()) {
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetchImpl("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      // Supported by the production compatibility date; reject 3xx below without following them.
      redirect: "manual",
      signal: controller.signal,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ query: analyticsQuery(days, now) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AnalyticsError(
        response.status === 401 || response.status === 403
          ? "Jeton refusé par Cloudflare. Vérifie le droit Account Analytics · Read et le compte autorisé."
          : "Cloudflare est temporairement indisponible.",
        response.status === 401 || response.status === 403 ? 422 : 502,
      );
    }
    return analyticsReport(await boundedJSON(response), days, now);
  } catch (error) {
    if (error instanceof AnalyticsError) throw error;
    throw new AnalyticsError(
      "Impossible de joindre les statistiques Cloudflare. Réessaie dans un instant.",
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}
async function read(env, key) {
  const row = await env.DB.prepare("SELECT value, updated_at FROM admin_analytics WHERE key = ?")
    .bind(key)
    .first();
  return row ? { ...row, value: JSON.parse(row.value) } : null;
}
async function write(env, key, value, at = new Date().toISOString()) {
  await env.DB.prepare(
    "INSERT INTO admin_analytics (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
  )
    .bind(key, JSON.stringify(value), at)
    .run();
}
async function cipher(env) {
  if (!env.SESSION_SECRET)
    throw new AnalyticsError("Le chiffrement des statistiques n’est pas disponible.", 503);
  return crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode("collo-analytics-v1:" + env.SESSION_SECRET),
    ),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}
async function tokenFor(env) {
  const row = await read(env, "credential");
  if (!row) return null;
  try {
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(row.value.iv),
          additionalData: encoder.encode("collo-analytics-token-v1"),
        },
        await cipher(env),
        decode(row.value.data),
      ),
    );
  } catch {
    throw new AnalyticsError(
      "Le jeton enregistré ne peut pas être lu. Enregistre-le à nouveau.",
      503,
    );
  }
}
export async function configureAnalytics(env, input, fetchImpl = fetch) {
  if (
    !input ||
    input.action !== "save" ||
    typeof input.token !== "string" ||
    !/^[A-Za-z0-9_-]{20,200}$/.test(input.token)
  )
    throw new AnalyticsError("Saisis un jeton Cloudflare de lecture valide.");
  const report = await fetchAnalytics(input.token, 7, fetchImpl),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = {
    iv: encode(iv),
    data: encode(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: encoder.encode("collo-analytics-token-v1") },
        await cipher(env),
        encoder.encode(input.token),
      ),
    ),
  };
  // Atomic publication: a failed configuration leaves both the previous token and report intact.
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO admin_analytics (key,value,updated_at) VALUES ('credential',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
    ).bind(JSON.stringify(sealed), report.fetched_at),
    env.DB.prepare(
      "INSERT INTO admin_analytics (key,value,updated_at) VALUES ('report:7',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
    ).bind(JSON.stringify(report), report.fetched_at),
  ]);
  return { ok: true, configured: true };
}
export async function removeAnalyticsCredential(env) {
  await env.DB.prepare("DELETE FROM admin_analytics WHERE key = 'credential'").run();
  return { ok: true, configured: false };
}
export async function getAnalytics(env, days, fetchImpl = fetch, now = new Date()) {
  analyticsRange(days, now);
  const cached = await read(env, "report:" + days),
    credential = await read(env, "credential");
  const fresh =
    cached &&
    now - new Date(cached.value.fetched_at) < CACHE_MS &&
    now.toISOString().slice(0, 10) === cached.value.fetched_at.slice(0, 10);
  if (fresh || !credential)
    return {
      configured: !!credential,
      ready: !!cached,
      report: cached?.value || null,
      stale: !fresh,
      refresh_error: null,
    };
  try {
    const report = await fetchAnalytics(await tokenFor(env), days, fetchImpl, now);
    await write(env, "report:" + days, report, report.fetched_at);
    return { configured: true, ready: true, report, stale: false, refresh_error: null };
  } catch (error) {
    return {
      configured: true,
      ready: !!cached,
      report: cached?.value || null,
      stale: true,
      refresh_error:
        error instanceof AnalyticsError
          ? error.message
          : "Les statistiques ne peuvent pas être actualisées.",
    };
  }
}

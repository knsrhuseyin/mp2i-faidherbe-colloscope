import { api } from "./api-client.mjs";
const $ = (id) => document.getElementById(id);
const number = (value, digits = 0) =>
  new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(value);
const dateTime = (value) =>
  new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Paris",
  }).format(new Date(value));
function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}
export function initAdminAnalytics({ onUnauthorized }) {
  let controller,
    sequence = 0,
    loading = false;
  function controls() {
    $("analyticsRefresh").disabled = loading;
    $("analyticsDays").disabled = loading;
  }
  function clear() {
    controller?.abort();
    sequence++;
    loading = false;
    controls();
    $("analyticsToken").value = "";
    $("analyticsData").hidden = true;
    $("analyticsEmpty").hidden = true;
    $("analyticsNotice").textContent = "";
    $("analyticsConnectionStatus").textContent = "";
    $("analyticsRemoveToken").hidden = true;
    $("analyticsTokenStatus").textContent = "";
    for (const id of [
      "analyticsChart",
      "analyticsCountries",
      "analyticsBrowsers",
      "analyticsDevices",
      "analyticsDailyBody",
    ])
      $(id).replaceChildren();
    for (const id of ["analyticsVisits", "analyticsViews", "analyticsAverage", "analyticsRatio"])
      $(id).textContent = "—";
  }
  function rank(id, items, total, type) {
    const list = $(id);
    list.replaceChildren();
    if (!items.length) {
      list.append(node("li", "Aucune donnée sur cette période.", "analytics-muted"));
      return;
    }
    for (const item of items) {
      let label = item.name;
      if (type === "country" && /^[A-Z]{2}$/.test(label)) {
        try {
          label = new Intl.DisplayNames(["fr"], { type: "region" }).of(label);
        } catch {}
      }
      if (type === "device")
        label =
          { mobile: "Téléphone", desktop: "Ordinateur", tablet: "Tablette" }[label.toLowerCase()] ||
          label;
      const li = node("li"),
        line = node("div", undefined, "analytics-rank-label");
      line.append(node("span", label), node("strong", number(item.page_views)));
      const track = node("div", undefined, "analytics-rank-track"),
        fill = node("span");
      fill.style.width = (total ? Math.min(100, (item.page_views / total) * 100) : 0) + "%";
      track.append(fill);
      li.append(line, track);
      list.append(li);
    }
  }
  function render(payload) {
    const report = payload.report;
    $("analyticsRefresh").textContent = payload.configured ? "Actualiser" : "Recharger";
    $("analyticsData").hidden = !payload.ready;
    $("analyticsEmpty").hidden = payload.ready;
    $("analyticsConnectionStatus").textContent = payload.configured
      ? "Actualisation automatique activée · cache de 5 minutes"
      : "Actualisation automatique à configurer";
    $("analyticsRemoveToken").hidden = !payload.configured;
    $("analyticsNotice").textContent = payload.refresh_error
      ? payload.refresh_error + " Le dernier relevé disponible est conservé."
      : !payload.configured
        ? "Relevé enregistré. Connecte Cloudflare ci-dessous pour l’actualisation automatique."
        : payload.stale
          ? "Ce relevé est ancien. Vérifie la connexion Cloudflare."
          : "Données Cloudflare à jour. Leur collecte peut avoir quelques minutes de retard.";
    if (!report) return;
    const visits = report.metrics.visits,
      views = report.metrics.page_views;
    $("analyticsVisits").textContent = number(visits);
    $("analyticsViews").textContent = number(views);
    $("analyticsAverage").textContent = number(visits / report.days, 1);
    $("analyticsRatio").textContent = visits ? number(views / visits, 2) : "—";
    $("analyticsUpdated").textContent = "Relevé le " + dateTime(report.fetched_at);
    $("analyticsRange").textContent =
      "Du " +
      new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(
        new Date(report.range.start),
      ) +
      " au " +
      new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(
        new Date(report.range.end),
      ) +
      " · jours en UTC";
    const chart = $("analyticsChart"),
      body = $("analyticsDailyBody");
    chart.replaceChildren();
    body.replaceChildren();
    const max = Math.max(1, ...report.daily.map((d) => d.visits));
    chart.setAttribute(
      "aria-label",
      report.daily.map((d) => d.date + " : " + number(d.visits) + " visites").join(" ; "),
    );
    report.daily.forEach((day, index) => {
      const column = node("div", undefined, "analytics-chart-column"),
        track = node("div", undefined, "analytics-chart-track"),
        bar = node("div", undefined, "analytics-chart-bar");
      bar.style.height = (day.visits / max) * 100 + "%";
      bar.title = day.date + " : " + number(day.visits) + " visites";
      track.append(bar);
      column.append(
        track,
        node(
          "span",
          report.days <= 7 || index % 5 === 0 || index === report.daily.length - 1
            ? day.date.slice(8) + "/" + day.date.slice(5, 7)
            : "",
          "analytics-chart-label",
        ),
      );
      chart.append(column);
      const tr = node("tr");
      tr.append(
        node(
          "td",
          new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(
            new Date(day.date),
          ),
        ),
        node("td", number(day.visits)),
        node("td", number(day.page_views)),
      );
      body.append(tr);
    });
    rank("analyticsCountries", report.countries, views, "country");
    rank("analyticsBrowsers", report.browsers, views);
    rank("analyticsDevices", report.devices, views, "device");
  }
  async function load() {
    controller?.abort();
    controller = new AbortController();
    const ticket = ++sequence;
    loading = true;
    controls();
    $("analyticsNotice").textContent = "Lecture des statistiques…";
    try {
      const data = await api("/api/admin/analytics?days=" + $("analyticsDays").value, {
        auth: "admin",
        signal: controller.signal,
      });
      if (ticket === sequence) render(data);
    } catch (error) {
      if (ticket !== sequence || error.name === "AbortError") return;
      if (error.status === 401) {
        clear();
        onUnauthorized();
        return;
      }
      $("analyticsNotice").textContent = error.message || "Les statistiques sont indisponibles.";
    } finally {
      if (ticket === sequence) {
        loading = false;
        controls();
      }
    }
  }
  $("analyticsDays").addEventListener("change", load);
  $("analyticsRefresh").addEventListener("click", load);
  $("analyticsTokenForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const token = $("analyticsToken").value.trim();
    $("analyticsToken").value = "";
    $("analyticsSaveToken").disabled = true;
    $("analyticsTokenStatus").textContent = "Vérification du jeton auprès de Cloudflare…";
    try {
      await api("/api/admin/analytics", {
        method: "POST",
        auth: "admin",
        json: { action: "save", token },
      });
      $("analyticsTokenStatus").textContent = "Connexion enregistrée. Le jeton reste masqué.";
      $("analyticsDays").value = "7";
      await load();
    } catch (error) {
      $("analyticsTokenStatus").textContent = error.message;
      if (error.status === 401) {
        clear();
        onUnauthorized();
      }
    } finally {
      $("analyticsSaveToken").disabled = false;
    }
  });
  $("analyticsRemoveToken").addEventListener("click", async () => {
    $("analyticsRemoveToken").disabled = true;
    try {
      await api("/api/admin/analytics", {
        method: "POST",
        auth: "admin",
        json: { action: "remove" },
      });
      $("analyticsTokenStatus").textContent =
        "Actualisation automatique déconnectée. Les relevés sont conservés.";
      await load();
    } catch (error) {
      $("analyticsTokenStatus").textContent = error.message;
    } finally {
      $("analyticsRemoveToken").disabled = false;
    }
  });
  return { open: load, clear };
}

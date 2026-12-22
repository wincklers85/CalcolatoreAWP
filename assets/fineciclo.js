import {
  createState,
  loadManifest,
  pickLatestFromManifest,
  parseDateFromFilename,
  loadCicloSlot,
  parseSinotticoSheet,
  mergeState,
  cycleMetrics,
  interpolateHistory,
  modelPhaseProfile,
  forecastBacktest,
  payoutWindowMetrics,
  fmtItDate
} from "./engine.js";

const S = createState();
const state = {
  latest: null,
  rows: [],
  visible: [],
  running: false,
  loadErrors: []
};

const $ = id => document.getElementById(id);
const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, value));

function euro(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0
  }).format(number);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}

function sameDay(a, b) {
  return a && b && a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function hoursBetween(a, b) {
  return (new Date(a).getTime() - new Date(b).getTime()) / 3600000;
}

function scoreBand(score) {
  if (score >= 85) return { key: "top", label: "Ottima" };
  if (score >= 70) return { key: "good", label: "Buona" };
  if (score >= 45) return { key: "mid", label: "Media" };
  return { key: "low", label: "Scarsa" };
}

function phaseTag(etaDate, anchor) {
  if (!etaDate) return { cls: "", text: "ETA non disponibile" };
  if (sameDay(etaDate, anchor)) return { cls: "today", text: `Oggi · ${fmtItDate(etaDate).slice(11)}` };
  const hours = hoursBetween(etaDate, anchor);
  if (hours >= 0 && hours <= 24) return { cls: "soon", text: `Entro 24h · ${fmtItDate(etaDate)}` };
  return { cls: "", text: fmtItDate(etaDate) };
}

function currentCycleState(machine, cyc, targetPayout) {
  if (!cyc.ok) return { inCycle: null, paidCycle: null, outResidualTarget: null, payoutCycle: null };
  const cycle = cyc.cicloEur;
  const payout = (Number(targetPayout) || 65) / 100;
  const cyclesDone = Math.floor(Number(machine.inTot) / cycle);
  const inCycle = Number(machine.inTot) - cyclesDone * cycle;
  const targetPrevious = cyclesDone * payout * cycle;
  const paidCycle = Math.max(0, Number(machine.outTot) - targetPrevious);
  const targetCurrent = payout * cycle;
  return {
    inCycle,
    paidCycle,
    outResidualTarget: Math.max(0, targetCurrent - paidCycle),
    payoutCycle: inCycle > 0 ? (paidCycle / inCycle) * 100 : 0
  };
}

function weightedRate(points, key) {
  let total = 0;
  let hours = 0;
  for (const point of points) {
    if (!Number.isFinite(point[key]) || !Number.isFinite(point.hours) || point.hours <= 0) continue;
    total += point[key];
    hours += point.hours;
  }
  return hours > 0 ? total / hours : 0;
}

function fastForecast(machine, modelProfile) {
  const history = S.historyById.get(machine.codeid) || [];
  const rebuilt = interpolateHistory(history);
  const valid = rebuilt.points.filter(point =>
    Number.isFinite(point.dIn) && Number.isFinite(point.dOut)
    && Number.isFinite(point.hours) && point.hours > 0 && !point.counterReset
  );
  const recent = valid.slice(-10);
  const cyc = cycleMetrics(machine, S.cicloMap);
  const inRate = weightedRate(recent, "dIn");
  const outRate = weightedRate(recent, "dOut");
  const etaHours = cyc.ok && inRate > 0 ? cyc.leftEur / inRate : null;

  let phaseOutPerIn = null;
  if (cyc.ok && modelProfile?.ok) {
    const start = Math.min(9, Math.max(0, Math.floor((cyc.phasePct || 0) / 10)));
    let remainingIn = 0;
    let remainingOut = 0;
    for (let index = start; index < modelProfile.bins.length; index++) {
      remainingIn += modelProfile.bins[index].sumIn;
      remainingOut += modelProfile.bins[index].sumOut;
    }
    if (remainingIn > 0) phaseOutPerIn = remainingOut / remainingIn;
  }

  const target = (Number(cyc.payout) || 65) / 100;
  const ratio = Number.isFinite(phaseOutPerIn) ? phaseOutPerIn : target;
  const projectedOutToCycleEnd = cyc.ok ? Math.max(0, cyc.leftEur * ratio) : null;
  const backtest = forecastBacktest(history);
  const coverage = rebuilt.actual + rebuilt.estimated > 0
    ? rebuilt.actual / (rebuilt.actual + rebuilt.estimated) : 0;
  const sampleScore = Math.min(1, rebuilt.actual / 20);
  const modelScore = Math.min(1, (modelProfile?.segments || 0) / 100);
  const stabilityScore = backtest.accuracy == null ? .45 : backtest.accuracy / 100;
  const confidence = Math.round(100 * clamp(
    .35 * coverage + .25 * sampleScore + .20 * modelScore + .20 * stabilityScore,
    0,
    1
  ));

  const etaDate = Number.isFinite(etaHours) && etaHours >= 0 && machine.snapshotTs
    ? new Date(machine.snapshotTs + etaHours * 3600000) : null;
  return {
    rebuilt,
    cyc,
    inRate,
    outRate,
    etaHours,
    etaDate,
    projectedOutToCycleEnd,
    confidence,
    backtest,
    modelProfile,
    phaseOutPerIn,
    targetPayoutPct: Number(cyc.payout) || 65
  };
}

function paymentIndex(machine, forecast, outMetrics) {
  const cyc = forecast.cyc;
  if (!cyc.ok) return { score: 0, components: {} };

  const phaseUrgency = clamp(((cyc.phasePct || 0) - 55) / 45 * 100);
  const etaScore = Number.isFinite(forecast.etaHours)
    ? clamp(100 * Math.exp(-Math.max(0, forecast.etaHours) / 60))
    : 0;
  const target = Number(forecast.targetPayoutPct) || 65;
  const deficitScore = outMetrics.windowPayout == null
    ? 40
    : clamp(50 + (target - outMetrics.windowPayout) * 1.15);
  const activityScore = clamp(100 * (1 - Math.exp(-Math.max(0, forecast.inRate) / 22)));
  const qualityScore = clamp(forecast.confidence || 0);

  const lastReadAge = machine.lastRead && machine.snapshotTs
    ? hoursBetween(new Date(machine.snapshotTs), machine.lastRead)
    : null;
  const recencyScore = lastReadAge == null ? 20
    : lastReadAge <= 6 ? 100 : lastReadAge <= 18 ? 80 : lastReadAge <= 36 ? 55 : 25;

  const raw = phaseUrgency * .48 + etaScore * .17 + deficitScore * .15
    + activityScore * .10 + qualityScore * .06 + recencyScore * .04;
  const score = Math.round(clamp(raw));

  return {
    score,
    components: {
      phaseUrgency: Math.round(phaseUrgency),
      etaScore: Math.round(etaScore),
      deficitScore: Math.round(deficitScore),
      activityScore: Math.round(activityScore),
      qualityScore: Math.round(qualityScore),
      recencyScore: Math.round(recencyScore)
    }
  };
}

async function fetchSheet(filename) {
  const response = await fetch(`Dati/${filename}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array" });
  let bestSheet = null;
  let bestRows = -1;
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null }).length;
    if (rows > bestRows) {
      bestRows = rows;
      bestSheet = sheet;
    }
  }
  if (!bestSheet) throw new Error("Nessun foglio leggibile");
  return bestSheet;
}

async function loadHistory(files) {
  let cursor = 0;
  let completed = 0;
  state.loadErrors = [];
  const total = files.length;
  const workers = Math.min(7, Math.max(1, total));

  async function worker() {
    while (cursor < total) {
      const position = cursor++;
      const item = files[position];
      try {
        const sheet = await fetchSheet(item.file);
        const machines = parseSinotticoSheet(sheet);
        mergeState(S, machines, item.date, item.file);
        S.loadedFiles.push(item.file);
      } catch (error) {
        state.loadErrors.push({ file: item.file, error: String(error?.message || error) });
      } finally {
        completed++;
        const percent = total ? completed / total * 100 : 0;
        $("progressBar").style.width = `${percent}%`;
        $("loadStatus").textContent = `Analisi storico ${completed}/${total}`;
        $("loadDetail").textContent = item.file;
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
}

function buildRows() {
  const latestFile = state.latest?.file;
  const latestMachines = [...S.machinesById.values()].filter(machine => machine.snapshotFile === latestFile);
  const profileCache = new Map();
  for (const machine of latestMachines) {
    const code = String(machine.modelCode || "");
    if (!profileCache.has(code)) profileCache.set(code, modelPhaseProfile(S, code, 10));
  }
  const rows = [];

  for (const machine of latestMachines) {
    const forecast = fastForecast(machine, profileCache.get(String(machine.modelCode || "")));
    const out = payoutWindowMetrics(S.historyById.get(machine.codeid) || [], forecast.cyc.payout || 65);
    const cycle = currentCycleState(machine, forecast.cyc, forecast.targetPayoutPct);
    const index = paymentIndex(machine, forecast, out);
    const band = scoreBand(index.score);
    rows.push({
      machine,
      forecast,
      out,
      cycle,
      index,
      band,
      etaDate: forecast.etaDate ? new Date(forecast.etaDate) : null,
      projectedPayment: Number.isFinite(forecast.projectedOutToCycleEnd)
        ? forecast.projectedOutToCycleEnd : null
    });
  }

  state.rows = rows;
}

function filteredRows() {
  const query = $("searchInput").value.trim().toLowerCase();
  const period = $("periodFilter").value;
  const minimumScore = Number($("scoreFilter").value) || 0;
  const sort = $("sortSelect").value;
  const anchor = state.latest?.date || new Date();
  const endToday = new Date(anchor);
  endToday.setHours(23, 59, 59, 999);

  const limits = { "24h": 24, "3d": 72, "7d": 168 };
  const view = state.rows.filter(row => {
    if (row.index.score < minimumScore) return false;
    if (query) {
      const m = row.machine;
      const haystack = `${m.codeid} ${m.modelCode} ${m.modelName} ${m.locale} ${m.comune} ${m.provincia} ${m.indirizzo}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (period === "today") return row.etaDate && row.etaDate >= anchor && row.etaDate <= endToday;
    if (limits[period]) {
      const hours = row.etaDate ? hoursBetween(row.etaDate, anchor) : Infinity;
      return hours >= 0 && hours <= limits[period];
    }
    return true;
  });

  view.sort((a, b) => {
    if (sort === "eta") return (a.etaDate?.getTime() ?? Infinity) - (b.etaDate?.getTime() ?? Infinity);
    if (sort === "residual") return (a.forecast.cyc.leftEur ?? Infinity) - (b.forecast.cyc.leftEur ?? Infinity);
    if (sort === "payment") return (b.projectedPayment ?? -1) - (a.projectedPayment ?? -1);
    if (sort === "confidence") return b.forecast.confidence - a.forecast.confidence;
    return b.index.score - a.index.score
      || (a.etaDate?.getTime() ?? Infinity) - (b.etaDate?.getTime() ?? Infinity);
  });
  return view;
}

function renderScore(row) {
  return `<div class="score band-${row.band.key}">
    <div class="score-number">${row.index.score}%</div>
    <div class="score-track"><div class="score-fill" style="width:${row.index.score}%"></div></div>
    <div class="score-label">${row.band.label}</div>
  </div>`;
}

function render() {
  const view = filteredRows();
  state.visible = view;
  const anchor = state.latest?.date || new Date();
  const tbody = $("resultsBody");
  $("resultCount").textContent = `${view.length} di ${state.rows.length} macchine`;

  if (!view.length) {
    tbody.innerHTML = `<tr><td class="empty" colspan="9">Nessuna macchina corrisponde ai filtri selezionati.</td></tr>`;
    return;
  }

  tbody.innerHTML = view.map(row => {
    const m = row.machine;
    const eta = phaseTag(row.etaDate, anchor);
    const phase = row.forecast.cyc.ok ? `${row.forecast.cyc.phasePct.toFixed(1)}%` : "—";
    return `<tr data-id="${escapeHtml(m.codeid)}">
      <td>${renderScore(row)}</td>
      <td><div class="primary-text">${escapeHtml(m.modelName || "Modello non indicato")}</div><div class="secondary-text mono">${escapeHtml(m.codeid)}</div></td>
      <td><div class="primary-text">${escapeHtml(m.locale || "—")}</div><div class="secondary-text">${escapeHtml([m.comune, m.provincia].filter(Boolean).join(" · "))}</div></td>
      <td><span class="tag">${phase}</span></td>
      <td class="num"><strong>${euro(row.forecast.cyc.leftEur)}</strong></td>
      <td><span class="tag ${eta.cls}">${escapeHtml(eta.text)}</span></td>
      <td class="num">${euro(row.projectedPayment)}</td>
      <td class="num">${row.forecast.confidence}%</td>
      <td>${m.lastRead ? fmtItDate(m.lastRead) : "—"}</td>
    </tr>`;
  }).join("");

  tbody.querySelectorAll("tr[data-id]").forEach(element => {
    element.addEventListener("click", () => openDetail(element.dataset.id));
  });
}

function updateKpis() {
  const anchor = state.latest?.date || new Date();
  const endToday = new Date(anchor);
  endToday.setHours(23, 59, 59, 999);
  const today = state.rows.filter(row => row.etaDate && row.etaDate >= anchor && row.etaDate <= endToday).length;
  const next24 = state.rows.filter(row => {
    const hours = row.etaDate ? hoursBetween(row.etaDate, anchor) : Infinity;
    return hours >= 0 && hours <= 24;
  }).length;
  const mapped = state.rows.filter(row => row.forecast.cyc.ok).length;
  const best = state.rows.reduce((value, row) => Math.max(value, row.index.score), 0);
  $("kpiMachines").textContent = state.rows.length;
  $("kpiToday").textContent = today;
  $("kpi24h").textContent = next24;
  $("kpiBest").textContent = `${best}%`;
  $("kpiCoverage").textContent = state.rows.length ? `${Math.round(mapped / state.rows.length * 100)}%` : "—";

  const unmapped = state.rows.filter(row => !row.forecast.cyc.ok);
  if (unmapped.length) {
    const models = [...new Set(unmapped.map(row => `${row.machine.modelName || "Senza nome"} (${row.machine.modelCode || "senza codice"})`))];
    $("unmappedNotice").classList.remove("hidden");
    $("unmappedNotice").textContent = `${unmapped.length} macchine non sono calcolabili perché il modello non è presente in cicloslot.json: ${models.join(", ")}.`;
  } else {
    $("unmappedNotice").classList.add("hidden");
  }
}

function detailKv(items) {
  return `<div class="kv">${items.map(([label, value]) => `<div>${escapeHtml(label)}</div><div>${escapeHtml(value)}</div>`).join("")}</div>`;
}

function openDetail(codeid) {
  const row = state.rows.find(item => item.machine.codeid === codeid);
  if (!row) return;
  const m = row.machine;
  const f = row.forecast;
  const c = row.cycle;
  const components = row.index.components;
  $("modalTitle").textContent = m.modelName || "Dettaglio macchina";
  $("modalSubtitle").textContent = `${m.locale || "—"} · ${m.codeid}`;
  $("modalBody").innerHTML = `
    <div class="modal-score band-${row.band.key}">
      <div class="big-score">${row.index.score}<small>%</small></div>
      <div class="score-copy"><strong>Indice ${row.band.label.toLowerCase()}</strong><p>È una graduatoria operativa ricavata dallo storico; non è la probabilità matematica di vincere una singola partita.</p></div>
    </div>
    <div class="detail-grid">
      <article class="detail-card">
        <h4>Fine ciclo</h4>
        ${detailKv([
          ["Fase ciclo", f.cyc.ok ? `${f.cyc.phasePct.toFixed(1)}%` : "—"],
          ["Ciclo modello", f.cyc.ok ? euro(f.cyc.cicloEur) : "—"],
          ["IN residuo", f.cyc.ok ? euro(f.cyc.leftEur) : "—"],
          ["ETA fine ciclo", row.etaDate ? fmtItDate(row.etaDate) : "—"],
          ["Velocità IN recente", f.inRate > 0 ? `${euro(f.inRate)}/h` : "—"],
          ["OUT stimato sul residuo", euro(row.projectedPayment)],
          ["Affidabilità forecast", `${f.confidence}%`]
        ])}
      </article>
      <article class="detail-card">
        <h4>Pagamento e ciclo corrente</h4>
        ${detailKv([
          ["IN nel ciclo corrente", euro(c.inCycle)],
          ["OUT attribuito al ciclo", euro(c.paidCycle)],
          ["OUT residuo al target", euro(c.outResidualTarget)],
          ["Payout ciclo stimato", Number.isFinite(c.payoutCycle) ? `${c.payoutCycle.toFixed(1)}%` : "—"],
          ["Payout finestra recente", row.out.windowPayout != null ? `${row.out.windowPayout.toFixed(1)}%` : "—"],
          ["ΔIN ultimo intervallo", euro(row.out.lastIn)],
          ["ΔOUT ultimo intervallo", euro(row.out.lastOut)]
        ])}
      </article>
      <article class="detail-card">
        <h4>Componenti indice 0–100</h4>
        ${detailKv([
          ["Avanzamento ciclo", `${components.phaseUrgency ?? 0}%`],
          ["Prossimità ETA", `${components.etaScore ?? 0}%`],
          ["Deficit payout recente", `${components.deficitScore ?? 0}%`],
          ["Attività IN", `${components.activityScore ?? 0}%`],
          ["Qualità storico", `${components.qualityScore ?? 0}%`],
          ["Recenza lettura", `${components.recencyScore ?? 0}%`]
        ])}
      </article>
      <article class="detail-card">
        <h4>Scheda macchina</h4>
        ${detailKv([
          ["CODEID", m.codeid],
          ["Codice modello", m.modelCode || "—"],
          ["Locale", m.locale || "—"],
          ["Indirizzo", m.indirizzo || "—"],
          ["Comune", [m.comune, m.provincia].filter(Boolean).join(" · ") || "—"],
          ["Ultima lettura valida", m.lastRead ? fmtItDate(m.lastRead) : "—"],
          ["Stato", m.stato || "—"],
          ["Warning", m.warning || "—"]
        ])}
      </article>
    </div>`;
  $("modalBackdrop").classList.remove("hidden");
  $("detailModal").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeDetail() {
  $("modalBackdrop").classList.add("hidden");
  $("detailModal").classList.add("hidden");
  document.body.style.overflow = "";
}

function exportCsv() {
  const headers = ["Indice", "Valutazione", "CODEID", "Modello", "Locale", "Comune", "Fase ciclo", "IN residuo", "Fine ciclo stimata", "OUT stimato", "Affidabilità"];
  const rows = state.visible.map(row => [
    row.index.score,
    row.band.label,
    row.machine.codeid,
    row.machine.modelName,
    row.machine.locale,
    row.machine.comune,
    row.forecast.cyc.phasePct ?? "",
    row.forecast.cyc.leftEur ?? "",
    row.etaDate ? fmtItDate(row.etaDate) : "",
    row.projectedPayment ?? "",
    row.forecast.confidence
  ]);
  const quote = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = "\ufeff" + [headers, ...rows].map(line => line.map(quote).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `fine-ciclo-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

async function boot() {
  if (state.running) return;
  state.running = true;
  $("reloadBtn").disabled = true;
  $("exportBtn").disabled = true;
  $("progressBar").style.width = "2%";
  $("loadStatus").textContent = "Lettura configurazione";
  $("loadDetail").textContent = "Dati/manifest.json e Dati/cicloslot.json";

  try {
    S.machinesById.clear();
    S.historyById.clear();
    S.loadedFiles.length = 0;
    S.loadErrors.length = 0;
    S.cicloMap = await loadCicloSlot();
    const manifest = await loadManifest();
    const files = [...new Set(manifest)]
      .map(file => ({ file, date: parseDateFromFilename(file) }))
      .filter(item => item.date)
      .sort((a, b) => a.date - b.date);
    state.latest = pickLatestFromManifest(files.map(item => item.file));
    if (!state.latest) throw new Error("Nessun sinottico valido nel manifest");
    $("latestSnapshot").textContent = fmtItDate(state.latest.dt);
    $("latestFilename").textContent = state.latest.file;
    state.latest = { file: state.latest.file, date: state.latest.dt };

    await loadHistory(files);
    $("loadStatus").textContent = "Calcolo previsioni";
    $("loadDetail").textContent = "Elaborazione di cicli, ETA, OUT e indice 0–100";
    await new Promise(resolve => requestAnimationFrame(resolve));
    buildRows();
    updateKpis();
    render();

    $("progressBar").style.width = "100%";
    $("loadStatus").textContent = "Analisi completata";
    $("loadDetail").textContent = `${S.loadedFiles.length} sinottici letti${state.loadErrors.length ? ` · ${state.loadErrors.length} non leggibili` : ""}`;
    $("exportBtn").disabled = false;
  } catch (error) {
    console.error(error);
    $("loadStatus").textContent = "Analisi non completata";
    $("loadDetail").textContent = String(error?.message || error);
    $("resultsBody").innerHTML = `<tr><td class="empty" colspan="9">Errore durante il caricamento. Controlla la console del browser e i percorsi nella cartella Dati.</td></tr>`;
  } finally {
    state.running = false;
    $("reloadBtn").disabled = false;
  }
}

[$("searchInput"), $("periodFilter"), $("scoreFilter"), $("sortSelect")].forEach(element => {
  element.addEventListener(element.tagName === "INPUT" ? "input" : "change", render);
});
$("reloadBtn").addEventListener("click", boot);
$("exportBtn").addEventListener("click", exportCsv);
$("closeModal").addEventListener("click", closeDetail);
$("modalBackdrop").addEventListener("click", closeDetail);
document.addEventListener("keydown", event => { if (event.key === "Escape") closeDetail(); });

boot();

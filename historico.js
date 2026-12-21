"use strict";

const AREQUIPA_REFERENCE = {
  name: "Aeropuerto Rodríguez Ballón (SPQU)",
  latitude: -16.341,
  longitude: -71.583,
};
const LOCATIONS = {
  "cerro-colorado": { name: "Cerro Colorado" },
  yanahuara: { name: "Yanahuara" },
  cayma: { name: "Cayma" },
  periferia: { name: "Arequipa periferia" },
};

const STORAGE_KEYS = {
  readings: "climasur.historical.readings.v1",
  events: "climasur.historical.events.v1",
};
const EVENT_TYPES = {
  flood: "Aniego / lluvia excesiva",
  storm: "Tormenta eléctrica",
  huayco: "Huaico",
  tornado: "Tornado",
  tropical: "Tormenta tropical",
  seismic: "Evento geosísmico",
  volcano: "Actividad volcánica",
  tide: "Marea anómala",
  other: "Otro evento",
};
const SEVERITIES = {
  info: "Informativa",
  warning: "Atención",
  critical: "Crítica",
};
const LOCAL_STORAGE_MODE = ["localhost", "127.0.0.1"].includes(location.hostname);
const elements = Object.fromEntries(
  [
    "local-clock",
    "refresh-button",
    "data-notice",
    "last-updated",
    "senamhi-current-status",
    "current-temperature",
    "temperature-min",
    "temperature-max",
    "current-humidity",
    "rain-total",
    "open-meteo-updated",
    "open-meteo-status",
    "open-meteo-temperature",
    "open-meteo-temperature-min",
    "open-meteo-temperature-max",
    "open-meteo-humidity",
    "open-meteo-rain",
    "open-meteo-surface-pressure",
    "open-meteo-msl-pressure",
    "current-event-filter",
    "active-alerts",
    "official-status",
    "station-observation-updated",
    "station-observation-status",
    "station-temperature",
    "station-dewpoint",
    "station-pressure",
    "station-wind",
    "station-visibility",
    "station-observation-rows",
    "station-raw-report",
    "refresh-station",
    "seismic-count",
    "volcano-count",
    "tide-count",
    "history-from",
    "history-to",
    "history-location",
    "history-max",
    "history-min",
    "reset-history-filters",
    "reading-count",
    "reading-rows",
    "archive-date",
    "archive-status",
    "archive-department-rows",
    "archive-observation-rows",
    "senamhi-observation-rows",
    "event-form",
    "event-type",
    "event-location",
    "event-severity",
    "event-description",
    "history-event-filter",
    "event-status-filter",
    "event-log",
    "event-write-status",
    "history-status",
    "storage-mode-title",
    "storage-mode-description",
    "storage-mode-badge",
    "generate-report",
    "message-text",
    "message-count",
    "share-status",
    "copy-message",
    "share-telegram",
    "share-x",
  ].map((id) => [id, document.getElementById(id)]),
);

let storageAvailable = true;
let readings = LOCAL_STORAGE_MODE ? loadStoredArray(STORAGE_KEYS.readings) : [];
let events = LOCAL_STORAGE_MODE ? loadStoredArray(STORAGE_KEYS.events) : [];
let activeEvents = LOCAL_STORAGE_MODE ? events.filter((event) => event.status === "active") : [];
let currentWeather = null;
let openMeteoWeather = null;
let latestStationObservation = null;
let officialAlerts = [];
let messageCustomized = false;
let weatherRequestId = 0;
let openMeteoRequestId = 0;
let historyRequestId = 0;
let historyRefreshTimer;

if (LOCAL_STORAGE_MODE) {
  setText(elements["storage-mode-title"], "Almacenamiento local");
  setText(elements["storage-mode-description"], "Datos en este navegador");
  setText(elements["storage-mode-badge"], "MODO LOCAL");
}

function loadStoredArray(key) {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return [];
    const value = JSON.parse(stored);
    if (!Array.isArray(value)) throw new TypeError(`El dato ${key} no es una lista`);
    return value;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      storageAvailable = false;
      showNotice(
        "No se pudo leer el historial local. Revisa los datos guardados de este sitio antes de continuar.",
        true,
      );
      console.error(`Invalid local history in ${key}`, error);
      return [];
    }
    storageAvailable = false;
    showNotice("El navegador no permitió acceder al almacenamiento local.", true);
    console.error(`Unable to access local history ${key}`, error);
    return [];
  }
}

function persistLocalData() {
  if (!LOCAL_STORAGE_MODE) return false;
  if (!storageAvailable) {
    showNotice("El historial no se puede guardar porque el almacenamiento local no está disponible.", true);
    return false;
  }
  try {
    localStorage.setItem(STORAGE_KEYS.readings, JSON.stringify(readings));
    localStorage.setItem(STORAGE_KEYS.events, JSON.stringify(events));
    return true;
  } catch (error) {
    showNotice("No se pudieron guardar los cambios en el navegador. Revisa el espacio disponible.", true);
    console.error("Unable to persist local weather history", error);
    return false;
  }
}

function showNotice(message, isError = false) {
  elements["data-notice"].textContent = message;
  elements["data-notice"].classList.toggle("error", isError);
  elements["data-notice"].hidden = !message;
}

async function writeSharedHistory(payload) {
  const response = await fetch("/api/history/write", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const contentType = response.headers.get("content-type") || "";
  if (response.redirected || !contentType.includes("application/json")) {
    throw new Error("Inicia sesión con una cuenta autorizada de Cloudflare Access para escribir en el historial.");
  }
  const result = await response.json();
  if (!response.ok) {
    const message = response.status === 401 || response.status === 403
      ? "No tienes permiso para modificar el historial. Comprueba tu sesión de Cloudflare Access."
      : result.error || `El servicio respondió HTTP ${response.status}.`;
    throw new Error(message);
  }
  return result;
}

function setText(element, value) {
  element.textContent = value;
}

function numberOrNull(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatNumber(value, digits = 1) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("es-PE", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(value)
    : "--";
}

function formatTimestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Fecha no disponible";
  return date.toLocaleString("es-PE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Lima",
  });
}

function updateClock() {
  setText(
    elements["local-clock"],
    new Intl.DateTimeFormat("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "America/Lima",
    }).format(new Date()),
  );
}

function setRangeValue(elementId, value, suffix) {
  setText(elements[elementId], `${formatNumber(value, 1)} ${suffix}`);
}

function setMetricValue(elementId, value, digits = 1) {
  setText(elements[elementId], formatNumber(value, digits));
}

async function loadWeather() {
  const requestId = ++weatherRequestId;
  elements["refresh-button"].disabled = true;
  elements["refresh-button"].classList.add("is-loading");
  setText(elements["senamhi-current-status"], "Consultando la estación SENAMHI más cercana a Arequipa…");
  try {
    if (!LOCAL_STORAGE_MODE) {
      throw new Error("el archivo de observaciones aún está disponible solo en el servicio local");
    }
    const date = dateInputValue(new Date());
    const response = await fetch(`/api/weather/archive?date=${encodeURIComponent(date)}`, {
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `El servicio respondió HTTP ${response.status}.`);
    if (
      !Array.isArray(result.departments) ||
      !Array.isArray(result.snapshots) ||
      !Array.isArray(result.senamhiSnapshots)
    ) {
      throw new TypeError("El archivo local devolvió datos meteorológicos no válidos.");
    }
    if (requestId !== weatherRequestId) return;
    const arequipa = result.departments.find((department) => department.id === "arequipa");
    const latestByStation = new Map();
    result.snapshots
      .filter((snapshot) => snapshot.departmentId === "arequipa")
      .forEach((snapshot) => {
        if (!latestByStation.has(snapshot.stationId)) {
          latestByStation.set(snapshot.stationId, snapshot);
        }
      });
    const latestReadings = [...latestByStation.values()];
    const latestSenamhi = result.senamhiSnapshots.find(
      (snapshot) => snapshot.departmentId === "arequipa" && snapshot.available,
    );
    currentWeather = latestSenamhi
      ? {
          temperature: {
            current: latestSenamhi.temperatureC,
            min: latestSenamhi.temperatureMinC,
            max: latestSenamhi.temperatureMaxC,
          },
          humidity: latestSenamhi.humidityPct,
          precipitation: latestSenamhi.precipitationMmH,
          pressure: {
            current: latestReadings[0]?.pressureHpa ?? null,
            min: arequipa?.pressure.minimum ?? null,
            max: arequipa?.pressure.maximum ?? null,
          },
          capturedAt: latestSenamhi.snapshotAt,
          stationName: latestSenamhi.stationName,
          stationDistanceKm: latestSenamhi.stationDistanceKm,
          observationDate: latestSenamhi.observationDate,
          observationTime: latestSenamhi.observationTime,
        }
      : null;
    renderWeather();
    setText(
      elements["last-updated"],
      currentWeather?.capturedAt ? `Captura ${formatTimestamp(currentWeather.capturedAt)}` : "Sin lectura hoy",
    );
    const distantStation = currentWeather?.stationDistanceKm > 50;
    setText(elements["senamhi-current-status"], currentWeather
      ? `Estación ${currentWeather.stationName || "sin nombre"}${currentWeather.stationDistanceKm === null ? "" : ` · ${formatNumber(currentWeather.stationDistanceKm, 1)} km del punto de referencia`} · observación ${currentWeather.observationDate || ""} ${currentWeather.observationTime || ""}.${distantStation ? " La estación está lejos y puede no representar la localidad." : ""}`
      : "Sin lectura SENAMHI archivada hoy para Arequipa.");
    elements["senamhi-current-status"].classList.toggle("error", !currentWeather);
    showNotice("Cada conjunto identifica su fuente y diferencia estimaciones de modelo de observaciones de estación.");
    generateReport();
  } catch (error) {
    if (requestId !== weatherRequestId) return;
    currentWeather = null;
    renderWeather();
    setText(elements["senamhi-current-status"], `No se pudieron consultar las observaciones archivadas: ${error.message}`);
    elements["senamhi-current-status"].classList.add("error");
    showNotice(
      "No se pudo consultar la fuente SENAMHI. Revisa el estado del servicio local.",
      true,
    );
    setText(elements["last-updated"], "Datos no disponibles");
    console.error("Unable to load archived METAR conditions", error);
    generateReport();
  } finally {
    if (requestId === weatherRequestId) {
      elements["refresh-button"].disabled = false;
      elements["refresh-button"].classList.remove("is-loading");
    }
  }
}

function renderWeather() {
  setMetricValue("current-temperature", currentWeather?.temperature.current);
  setRangeValue("temperature-min", currentWeather?.temperature.min ?? null, "°C");
  setRangeValue("temperature-max", currentWeather?.temperature.max ?? null, "°C");
  setMetricValue("current-humidity", currentWeather?.humidity, 0);
  setMetricValue("rain-total", currentWeather?.precipitation);
}

function parseOpenMeteoResponse(data) {
  const current = data?.current;
  const daily = data?.daily;
  if (!current || !daily || !Array.isArray(daily.time) || !daily.time[0]) {
    throw new TypeError("La respuesta de Open-Meteo no contiene las variables requeridas.");
  }
  const numericFields = [
    "temperature_2m",
    "relative_humidity_2m",
    "precipitation",
    "surface_pressure",
    "pressure_msl",
  ];
  if (numericFields.some((field) => numberOrNull(current[field]) === null)) {
    throw new TypeError("Open-Meteo no devolvió todas las variables actuales.");
  }
  return {
    timestamp: current.time,
    temperature: Number(current.temperature_2m),
    humidity: Number(current.relative_humidity_2m),
    precipitation: Number(current.precipitation),
    surfacePressure: Number(current.surface_pressure),
    mslPressure: Number(current.pressure_msl),
    temperatureMin: numberOrNull(daily.temperature_2m_min?.[0]),
    temperatureMax: numberOrNull(daily.temperature_2m_max?.[0]),
    dailyPrecipitation: numberOrNull(daily.precipitation_sum?.[0]),
  };
}

async function loadOpenMeteo() {
  const requestId = ++openMeteoRequestId;
  const query = new URLSearchParams({
    latitude: String(AREQUIPA_REFERENCE.latitude),
    longitude: String(AREQUIPA_REFERENCE.longitude),
    current: "temperature_2m,relative_humidity_2m,precipitation,surface_pressure,pressure_msl",
    daily: "temperature_2m_min,temperature_2m_max,precipitation_sum",
    forecast_days: "1",
    timezone: "America/Lima",
  });
  setText(elements["open-meteo-status"], "Consultando el modelo para la referencia del aeropuerto SPQU…");
  try {
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Open-Meteo respondió HTTP ${response.status}`);
    const result = parseOpenMeteoResponse(await response.json());
    if (requestId !== openMeteoRequestId) return;
    openMeteoWeather = result;
    setMetricValue("open-meteo-temperature", result.temperature);
    setRangeValue("open-meteo-temperature-min", result.temperatureMin, "°C");
    setRangeValue("open-meteo-temperature-max", result.temperatureMax, "°C");
    setMetricValue("open-meteo-humidity", result.humidity, 0);
    setMetricValue("open-meteo-rain", result.dailyPrecipitation);
    setMetricValue("open-meteo-surface-pressure", result.surfacePressure);
    setMetricValue("open-meteo-msl-pressure", result.mslPressure);
    setText(elements["open-meteo-updated"], `Modelo ${formatTimestamp(result.timestamp)}`);
    setText(elements["open-meteo-status"], `Estimaciones de modelo para ${AREQUIPA_REFERENCE.name}; no son lecturas de estación.`);
    elements["open-meteo-status"].classList.remove("error");
    generateReport();
  } catch (error) {
    if (requestId !== openMeteoRequestId) return;
    openMeteoWeather = null;
    for (const id of [
      "open-meteo-temperature",
      "open-meteo-temperature-min",
      "open-meteo-temperature-max",
      "open-meteo-humidity",
      "open-meteo-rain",
      "open-meteo-surface-pressure",
      "open-meteo-msl-pressure",
    ]) {
      setText(elements[id], "--");
    }
    setText(elements["open-meteo-updated"], "No disponible");
    setText(elements["open-meteo-status"], `No se pudieron consultar las estimaciones: ${error.message}`);
    elements["open-meteo-status"].classList.add("error");
    console.error("Unable to load Open-Meteo estimates", error);
    generateReport();
  }
}

function createEventElement(event, { official = false } = {}) {
  const article = document.createElement("article");
  article.className = `event-card severity-${event.severity || "info"}`;
  const content = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = event.title || EVENT_TYPES[event.type] || "Evento";
  const description = document.createElement("p");
  description.textContent = event.description || "";
  const details = document.createElement("small");
  details.textContent = `${event.location || "Localidad no indicada"} · ${formatTimestamp(event.createdAt)}`;
  content.append(title, description, details);
  article.append(content);
  if (official && event.url) {
    const link = document.createElement("a");
    link.href = event.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Aviso ↗";
    link.setAttribute("aria-label", `Abrir aviso oficial ${title.textContent}`);
    article.append(link);
  }
  return article;
}

function getActiveLocalEvents() {
  return activeEvents;
}

function getCurrentEventItems() {
  return [
    ...officialAlerts.map((alert) => ({
      id: `senamhi-${alert.number}`,
      type: inferAlertType(alert.title),
      severity: alert.severity === "ROJO" ? "critical" : alert.severity === "NARANJA" ? "warning" : "info",
      title: `Aviso SENAMHI N.° ${alert.number}`,
      description: alert.title,
      location: "Arequipa",
      createdAt: alert.start_date,
      url: alert.url,
      official: true,
    })),
    ...getActiveLocalEvents(),
  ];
}

function inferAlertType(title = "") {
  const text = title.toLocaleLowerCase("es-PE");
  if (text.includes("torment")) return "storm";
  if (text.includes("lluvia") || text.includes("precipitación") || text.includes("aniego")) return "flood";
  return "weather";
}

function renderActiveEvents() {
  const filter = elements["current-event-filter"].value;
  const items = getCurrentEventItems().filter((event) => {
    if (filter === "all") return true;
    if (filter === "weather") return event.official || ["flood", "storm", "huayco", "tornado", "tropical"].includes(event.type);
    return event.type === filter;
  });
  elements["active-alerts"].replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const symbol = document.createElement("span");
    symbol.textContent = "✓";
    const message = document.createElement("p");
    message.textContent = "No hay eventos activos en esta categoría.";
    empty.append(symbol, message);
    elements["active-alerts"].append(empty);
    return;
  }
  items
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .forEach((event) => elements["active-alerts"].append(createEventElement(event, { official: event.official })));
}

async function loadOfficialAlerts() {
  try {
    const response = await fetch("/api/senamhi/alerts?department=arequipa", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`SENAMHI respondió HTTP ${response.status}`);
    const result = await response.json();
    if (result.error || !Array.isArray(result.alerts)) {
      throw new TypeError(result.error || "Respuesta de avisos no válida.");
    }
    officialAlerts = result.alerts.map((alert) => ({
      ...alert,
      createdAt: alert.start_date,
    }));
    const verification = result.verification === "partial" ? " (verificación parcial)" : "";
    setText(
      elements["official-status"],
      `${officialAlerts.length} aviso${officialAlerts.length === 1 ? "" : "s"} vigente${officialAlerts.length === 1 ? "" : "s"} de SENAMHI para Arequipa${verification}.`,
    );
    elements["official-status"].classList.remove("error");
  } catch (error) {
    officialAlerts = [];
    setText(
      elements["official-status"],
      `No se pudo verificar SENAMHI (${error.message}); esto no significa que no haya avisos.`,
    );
    elements["official-status"].classList.add("error");
    console.error("Unable to load official SENAMHI alerts", error);
  }
  renderActiveEvents();
  generateReport();
}

function formatWind(observation) {
  if (observation.windSpeedKt === null) return "--";
  const direction = observation.windDirectionDeg === null
    ? "VRB"
    : `${Math.round(observation.windDirectionDeg)}°`;
  return `${direction} ${formatNumber(observation.windSpeedKt, 0)} kt`;
}

function renderStationObservations(result) {
  const [latest, ...recent] = result.observations;
  latestStationObservation = latest ?? null;
  if (!latest) {
    setText(elements["station-observation-status"], "La estación no ha publicado informes METAR en las últimas 24 horas.");
    setText(elements["station-observation-updated"], `Consultado ${formatTimestamp(result.updatedAt)}`);
    clearStationValues("No hay observaciones disponibles.");
    return;
  }
  const ageMinutes = Math.max(0, (Date.now() - Date.parse(latest.reportTime)) / 60_000);
  const staleMessage = ageMinutes > 180
    ? " El informe más reciente tiene más de 3 horas; confirma su vigencia en la fuente."
    : "";
  setText(elements["station-observation-status"], `Último informe observado: ${formatTimestamp(latest.reportTime)}${staleMessage}`);
  setText(elements["station-observation-updated"], `Consulta ${formatTimestamp(result.updatedAt)}`);
  setText(elements["station-temperature"], `${formatNumber(latest.temperatureC)} °C`);
  setText(elements["station-dewpoint"], `${formatNumber(latest.dewpointC)} °C`);
  setText(elements["station-pressure"], `${formatNumber(latest.qnhHpa, 0)} hPa`);
  setText(elements["station-wind"], formatWind(latest));
  setText(elements["station-visibility"], latest.visibility === null ? "--" : `${latest.visibility} mi`);
  setText(elements["station-raw-report"], `Informe METAR: ${latest.raw}`);
  elements["station-observation-rows"].replaceChildren();
  [latest, ...recent].forEach((observation) => {
    const row = document.createElement("tr");
    const values = [
      formatTimestamp(observation.reportTime),
      `${formatNumber(observation.temperatureC)} °C`,
      `${formatNumber(observation.dewpointC)} °C`,
      `${formatNumber(observation.qnhHpa, 0)} hPa`,
      formatWind(observation),
    ];
    values.forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    });
    elements["station-observation-rows"].append(row);
  });
}

function clearStationValues(message) {
  for (const [id, value] of [
    ["station-temperature", "-- °C"],
    ["station-dewpoint", "-- °C"],
    ["station-pressure", "-- hPa"],
    ["station-wind", "--"],
    ["station-visibility", "--"],
    ["station-raw-report", "Informe METAR: --"],
  ]) {
    setText(elements[id], value);
  }
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = 5;
  cell.className = "table-empty";
  cell.textContent = message;
  row.append(cell);
  elements["station-observation-rows"].replaceChildren(row);
}

async function loadStationObservations() {
  elements["refresh-station"].disabled = true;
  try {
    const response = await fetch("/api/weather/stations", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `El servicio respondió HTTP ${response.status}.`);
    if (!result.station?.id || !Array.isArray(result.observations)) {
      throw new TypeError("La respuesta de observaciones de estación no es válida.");
    }
    renderStationObservations(result);
    generateReport();
  } catch (error) {
    latestStationObservation = null;
    setText(elements["station-observation-status"], `No se pudieron consultar las observaciones de SPQU (${error.message}).`);
    setText(elements["station-observation-updated"], "Datos no disponibles");
    clearStationValues("No se pudo consultar la estación.");
    console.error("Unable to load airport METAR observations", error);
    generateReport();
  } finally {
    elements["refresh-station"].disabled = false;
  }
}

function updateRiskCounts() {
  const active = getActiveLocalEvents();
  for (const [type, elementId] of [
    ["seismic", "seismic-count"],
    ["volcano", "volcano-count"],
    ["tide", "tide-count"],
  ]) {
    setText(elements[elementId], String(active.filter((event) => event.type === type).length));
  }
}

function dateInputValue(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function initializeHistoryDates() {
  const today = new Date();
  const thirtyDaysAgo = new Date(today);
  thirtyDaysAgo.setDate(today.getDate() - 30);
  elements["history-from"].value = dateInputValue(thirtyDaysAgo);
  elements["history-to"].value = dateInputValue(today);
  elements["archive-date"].value = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function displayArchiveValue(value, digits = 1, suffix = "") {
  return value === null || !Number.isFinite(Number(value))
    ? "Sin datos"
    : `${formatNumber(Number(value), digits)}${suffix}`;
}

function displayArchiveExtreme(value, timestamp, suffix) {
  if (value === null || !Number.isFinite(Number(value))) return "Sin datos";
  return `${formatNumber(Number(value), 1)}${suffix} · ${timestamp ? formatTimestamp(timestamp) : "hora no disponible"}`;
}

function renderArchiveRows(result) {
  elements["senamhi-observation-rows"].replaceChildren();
  if (!result.senamhiSnapshots.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 10;
    cell.className = "table-empty";
    cell.textContent = "No hay consultas SENAMHI archivadas para esta fecha.";
    row.append(cell);
    elements["senamhi-observation-rows"].append(row);
  } else {
    result.senamhiSnapshots.forEach((snapshot) => {
      const row = document.createElement("tr");
      const cells = [
        formatTimestamp(snapshot.snapshotAt),
        snapshot.departmentName,
        snapshot.available
          ? `${snapshot.stationName || snapshot.stationId} (${snapshot.stationId || "sin código"})`
          : snapshot.error || "Sin lectura disponible",
        snapshot.stationDistanceKm === null
          ? "—"
          : `${formatNumber(snapshot.stationDistanceKm, 1)} km`,
        snapshot.observationDate && snapshot.observationTime
          ? `${snapshot.observationDate} ${snapshot.observationTime}`
          : "—",
        displayArchiveValue(snapshot.temperatureC, 1, " °C"),
        displayArchiveValue(snapshot.temperatureMinC, 1, " °C"),
        displayArchiveValue(snapshot.temperatureMaxC, 1, " °C"),
        displayArchiveValue(snapshot.humidityPct, 0, " %"),
        displayArchiveValue(snapshot.precipitationMmH, 1, " mm/h"),
      ];
      cells.forEach((value) => {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      });
      elements["senamhi-observation-rows"].append(row);
    });
  }

  elements["archive-department-rows"].replaceChildren();
  result.departments.forEach((department) => {
    const row = document.createElement("tr");
    const cells = [
      department.name,
      `${department.temperature.stationCount} temp. / ${department.pressure.stationCount} QNH`,
      displayArchiveValue(department.temperature.average, 1, " °C"),
      displayArchiveExtreme(department.temperature.minimum, department.temperature.minimumAt, " °C"),
      displayArchiveExtreme(department.temperature.maximum, department.temperature.maximumAt, " °C"),
      displayArchiveValue(department.pressure.average, 1, " hPa"),
      displayArchiveExtreme(department.pressure.minimum, department.pressure.minimumAt, " hPa"),
      displayArchiveExtreme(department.pressure.maximum, department.pressure.maximumAt, " hPa"),
    ];
    cells.forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    });
    elements["archive-department-rows"].append(row);
  });
  if (!result.departments.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 8;
    cell.className = "table-empty";
    cell.textContent = "No hay departamentos para mostrar.";
    row.append(cell);
    elements["archive-department-rows"].append(row);
  }

  elements["archive-observation-rows"].replaceChildren();
  if (!result.snapshots.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 7;
    cell.className = "table-empty";
    cell.textContent = "Sin observaciones METAR archivadas para esta fecha.";
    row.append(cell);
    elements["archive-observation-rows"].append(row);
    return;
  }
  result.snapshots.forEach((observation) => {
    const row = document.createElement("tr");
    const cells = [
      formatTimestamp(observation.snapshotAt),
      observation.stationId,
      observation.departmentName,
      displayArchiveValue(observation.temperatureC, 1, " °C"),
      displayArchiveValue(observation.dewpointC, 1, " °C"),
      displayArchiveValue(observation.pressureHpa, 1, " hPa"),
      observation.raw,
    ];
    cells.forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    });
    elements["archive-observation-rows"].append(row);
  });
}

async function loadMetarArchive() {
  if (!LOCAL_STORAGE_MODE) {
    setText(
      elements["archive-status"],
      "El archivo horario está habilitado únicamente en el servicio local; todavía no está publicado.",
    );
    return;
  }
  try {
    const date = elements["archive-date"].value;
    const response = await fetch(
      `/api/weather/archive?date=${encodeURIComponent(date)}`,
      { cache: "no-store" },
    );
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `El servicio respondió HTTP ${response.status}.`);
    }
    if (
      !Array.isArray(result.departments) ||
      !Array.isArray(result.snapshots) ||
      !Array.isArray(result.senamhiSnapshots)
    ) {
      throw new TypeError("El archivo METAR devolvió un formato no válido.");
    }
    renderArchiveRows(result);
    elements["archive-status"].classList.remove("error");
    const senamhiLatest = new Map();
    result.senamhiSnapshots.forEach((snapshot) => {
      if (!senamhiLatest.has(snapshot.departmentId)) {
        senamhiLatest.set(snapshot.departmentId, snapshot);
      }
    });
    const senamhiCovered = [...senamhiLatest.values()].filter((snapshot) => snapshot.available).length;
    const metarCovered = result.departments.filter((department) => department.stationCount > 0).length;
    setText(
      elements["archive-status"],
      `${result.senamhiSnapshots.length} consultas SENAMHI archivadas · cobertura actual en ${senamhiCovered} de 25 departamentos; METAR en ${metarCovered} · última captura: ${result.senamhiSnapshots[0] ? formatTimestamp(result.senamhiSnapshots[0].snapshotAt) : "ninguna"}.`,
    );
  } catch (error) {
    elements["archive-status"].classList.add("error");
    setText(elements["archive-status"], `No se pudo consultar el archivo METAR local: ${error.message}`);
    console.error("Unable to load local METAR archive", error);
  }
}

async function loadHistory() {
  if (LOCAL_STORAGE_MODE) {
    activeEvents = events.filter((event) => event.status === "active");
    renderReadings();
    renderAllEvents();
    setText(elements["history-status"], "Historial guardado solo en este navegador; no se comparte con metquake.pages.dev.");
    return;
  }
  const requestId = ++historyRequestId;
  const params = new URLSearchParams();
  for (const [key, value] of [
    ["from", elements["history-from"].value],
    ["to", elements["history-to"].value],
    ["location", elements["history-location"].value],
    ["maxTemp", elements["history-max"].value],
    ["minTemp", elements["history-min"].value],
    ["eventType", elements["history-event-filter"].value],
    ["status", elements["event-status-filter"].value],
  ]) {
    if (value && value !== "all") params.set(key, value);
  }
  if (elements["history-location"].value !== "all") {
    params.set(
      "eventLocation",
      LOCATIONS[elements["history-location"].value].name,
    );
  }
  setText(elements["history-status"], "Consultando historial compartido…");
  try {
    const response = await fetch(`/api/history?${params}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `El servicio respondió HTTP ${response.status}.`);
    }
    if (
      !Array.isArray(result.readings) ||
      !Array.isArray(result.events) ||
      !Array.isArray(result.activeEvents)
    ) {
      throw new TypeError("El servicio devolvió un historial con formato no válido.");
    }
    if (requestId !== historyRequestId) return;
    readings = result.readings;
    events = result.events;
    activeEvents = result.activeEvents;
    elements["history-status"].classList.remove("error");
    renderReadings();
    renderAllEvents();
    const capped = [result.readings.length, result.events.length].some(
      (count) => count >= result.limit,
    );
    setText(
      elements["history-status"],
      capped
        ? `Se muestran hasta ${result.limit} registros por categoría. Acota el periodo o los filtros para consultar el resto.`
        : "Historial compartido sincronizado desde D1.",
    );
  } catch (error) {
    if (requestId !== historyRequestId) return;
    readings = [];
    events = [];
    activeEvents = [];
    renderReadings();
    renderAllEvents();
    setText(
      elements["history-status"],
      `No se pudo consultar la base compartida: ${error.message}`,
    );
    elements["history-status"].classList.add("error");
    console.error("Unable to load shared weather history", error);
  }
}

function renderReadings() {
  const start = elements["history-from"].value;
  const end = elements["history-to"].value;
  const location = elements["history-location"].value;
  const minMax = numberOrNull(elements["history-max"].value);
  const maxMin = numberOrNull(elements["history-min"].value);
  const matches = readings
    .filter((reading) => {
      if (start && reading.date < start) return false;
      if (end && reading.date > end) return false;
      if (location !== "all" && reading.locationId !== location) return false;
      if (minMax !== null && numberOrNull(reading.temperatureMax) < minMax) return false;
      if (maxMin !== null && numberOrNull(reading.temperatureMin) > maxMin) return false;
      return true;
    })
    .sort((a, b) => new Date(b.recordedAt) - new Date(a.recordedAt));
  setText(elements["reading-count"], `${matches.length} ${matches.length === 1 ? "resumen" : "resúmenes"}`);
  elements["reading-rows"].replaceChildren();
  if (!matches.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 6;
    cell.className = "table-empty";
    cell.textContent = "No hay registros históricos legados que coincidan. Las nuevas capturas reales están en el archivo METAR de esta página.";
    row.append(cell);
    elements["reading-rows"].append(row);
    return;
  }
  matches.forEach((reading) => {
    const row = document.createElement("tr");
    const cells = [
      formatTimestamp(reading.recordedAt),
      reading.location,
      `${formatNumber(reading.temperatureMax)}° / ${formatNumber(reading.temperatureMin)}°`,
      `${formatNumber(reading.humidityMax, 0)}% / ${formatNumber(reading.humidityMin, 0)}%`,
      `${formatNumber(reading.pressureMax, 0)} / ${formatNumber(reading.pressureMin, 0)} hPa`,
      `${formatNumber(reading.rain)} mm`,
    ];
    cells.forEach((value) => {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    });
    elements["reading-rows"].append(row);
  });
}

function eventDateWithinRange(event) {
  const start = elements["history-from"].value;
  const end = elements["history-to"].value;
  const date = dateInputValue(new Date(event.createdAt));
  if (start && date < start) return false;
  if (end && date > end) return false;
  const locationFilter = elements["history-location"].value;
  if (locationFilter !== "all") {
    const locationName = LOCATIONS[locationFilter].name.toLocaleLowerCase("es-PE");
    if (!String(event.location).toLocaleLowerCase("es-PE").includes(locationName)) return false;
  }
  return true;
}

function renderEventLog() {
  const type = elements["history-event-filter"].value;
  const status = elements["event-status-filter"].value;
  const matches = events
    .filter((event) => eventDateWithinRange(event))
    .filter((event) => type === "all" || event.type === type)
    .filter((event) => status === "all" || event.status === status)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  elements["event-log"].replaceChildren();
  if (!matches.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const symbol = document.createElement("span");
    symbol.textContent = "◌";
    const message = document.createElement("p");
    message.textContent = "No hay eventos guardados que coincidan con los filtros.";
    empty.append(symbol, message);
    elements["event-log"].append(empty);
    return;
  }
  matches.forEach((event) => {
    const row = document.createElement("article");
    row.className = "event-log-row";
    const values = [
      { text: formatTimestamp(event.createdAt), className: "event-time" },
      { text: event.location, className: "" },
      { text: EVENT_TYPES[event.type] || EVENT_TYPES.other, className: "event-kind" },
      { text: event.description, className: "event-details" },
      { text: SEVERITIES[event.severity] || SEVERITIES.info, className: `severity-label severity-${event.severity}` },
    ];
    values.forEach(({ text, className }) => {
      const item = document.createElement("span");
      item.className = className;
      item.textContent = text;
      row.append(item);
    });
    if (event.status === "active") {
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "Cerrar";
      close.setAttribute("aria-label", `Cerrar evento: ${EVENT_TYPES[event.type] || "evento"} en ${event.location}`);
      close.addEventListener("click", () => closeEvent(event.id));
      row.append(close);
    } else {
      const state = document.createElement("span");
      state.textContent = "Cerrado";
      state.className = "event-time";
      row.append(state);
    }
    elements["event-log"].append(row);
  });
}

async function closeEvent(id) {
  const event = events.find((item) => item.id === id);
  if (!event && LOCAL_STORAGE_MODE) return;
  if (LOCAL_STORAGE_MODE) {
    event.status = "closed";
    event.closedAt = new Date().toISOString();
    if (!persistLocalData()) {
      event.status = "active";
      delete event.closedAt;
      return;
    }
    activeEvents = events.filter((item) => item.status === "active");
    renderAllEvents();
    return;
  }
  try {
    await writeSharedHistory({ action: "close-event", id });
    await loadHistory();
  } catch (error) {
    setText(elements["event-write-status"], error.message);
    elements["event-write-status"].classList.add("error");
    console.error("Unable to close shared history event", error);
  }
}

function renderAllEvents() {
  renderActiveEvents();
  renderEventLog();
  updateRiskCounts();
  generateReport();
}

async function saveEvent(formEvent) {
  formEvent.preventDefault();
  const location = elements["event-location"].value.trim();
  const description = elements["event-description"].value.trim();
  if (!location || !description) return;
  const event = {
    type: elements["event-type"].value,
    location,
    severity: elements["event-severity"].value,
    description,
  };
  const submitButton = elements["event-form"].querySelector('button[type="submit"]');
  submitButton.disabled = true;
  elements["event-write-status"].classList.remove("error");
  setText(elements["event-write-status"], "Guardando evento…");
  try {
    let newEvent;
    if (LOCAL_STORAGE_MODE) {
      newEvent = {
        ...event,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        status: "active",
      };
      events.unshift(newEvent);
      if (!persistLocalData()) {
        events.shift();
        return;
      }
      activeEvents = events.filter((item) => item.status === "active");
    } else {
      const result = await writeSharedHistory({ action: "event", event });
      newEvent = result.event;
      await loadHistory();
    }
    elements["event-form"].reset();
    renderAllEvents();
    showNotice(`Evento ${EVENT_TYPES[newEvent.type]} registrado en ${LOCAL_STORAGE_MODE ? "el almacenamiento local" : "D1"}.`);
    setText(elements["event-write-status"], "");
  } catch (error) {
    setText(elements["event-write-status"], error.message);
    elements["event-write-status"].classList.add("error");
    showNotice(error.message, true);
    console.error("Unable to save history event", error);
  } finally {
    submitButton.disabled = false;
  }
}

function generateReport(force = false) {
  if (messageCustomized && !force) return;
  const time = new Intl.DateTimeFormat("es-PE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Lima",
  }).format(new Date());
  const lines = ["REPORTE METQUAKE · Fuentes diferenciadas", `Actualizado: ${time}`];
  if (openMeteoWeather) {
    lines.push(
      `OPEN-METEO (estimación, referencia ${AREQUIPA_REFERENCE.name}): temperatura ${formatNumber(openMeteoWeather.temperature)} °C (mín. ${formatNumber(openMeteoWeather.temperatureMin)} / máx. ${formatNumber(openMeteoWeather.temperatureMax)} °C), humedad ${formatNumber(openMeteoWeather.humidity, 0)} %, lluvia diaria ${formatNumber(openMeteoWeather.dailyPrecipitation)} mm, presión de superficie ${formatNumber(openMeteoWeather.surfacePressure)} hPa y presión a nivel del mar ${formatNumber(openMeteoWeather.mslPressure)} hPa.`,
    );
  }
  if (currentWeather) {
    lines.push(`SENAMHI (observación de estación): ${currentWeather.stationName || "estación"}${currentWeather.stationDistanceKm === null ? "" : `, a ${formatNumber(currentWeather.stationDistanceKm, 1)} km`}: temperatura ${formatNumber(currentWeather.temperature.current)} °C (mín. ${formatNumber(currentWeather.temperature.min)} / máx. ${formatNumber(currentWeather.temperature.max)} °C), humedad ${formatNumber(currentWeather.humidity, 0)} %, precipitación ${formatNumber(currentWeather.precipitation)} mm/h; presión atmosférica no reportada por esta consulta.`);
    lines.push(`Consulta archivada: ${currentWeather.capturedAt ? formatTimestamp(currentWeather.capturedAt) : "sin datos"}.`);
  } else {
    lines.push("SENAMHI: sin observaciones archivadas disponibles.");
  }
  if (latestStationObservation) {
    lines.push(
      `NOAA METAR SPQU (observación ${formatTimestamp(latestStationObservation.reportTime)}): temperatura ${formatNumber(latestStationObservation.temperatureC)} °C, punto de rocío ${formatNumber(latestStationObservation.dewpointC)} °C, QNH ${formatNumber(latestStationObservation.qnhHpa, 0)} hPa, viento ${formatWind(latestStationObservation)}.`,
      "Lectura del aeropuerto Rodríguez Ballón; no representa toda la ciudad. El METAR no reporta directamente humedad relativa ni precipitación acumulada.",
    );
  }
  if (elements["official-status"].classList.contains("error")) {
    lines.push("Avisos SENAMHI: no fue posible verificar los avisos vigentes.");
  } else if (officialAlerts.length) {
    lines.push(`Avisos SENAMHI vigentes: ${officialAlerts.map((alert) => `N.° ${alert.number} ${alert.title}`).join("; ")}.`);
  } else {
    lines.push("Avisos SENAMHI Arequipa: ninguno vigente a la hora de consulta.");
  }
  const localEvents = getActiveLocalEvents();
  lines.push(localEvents.length
    ? `Eventos locales activos: ${localEvents.map((event) => `${event.title || EVENT_TYPES[event.type] || EVENT_TYPES.other} (${event.location})`).join("; ")}.`
    : "Eventos locales activos: ninguno registrado.");
  elements["message-text"].value = lines.join("\n");
  messageCustomized = false;
  updateMessageCount();
  setShareLinks();
  setShareStatus("Reporte actualizado.", false);
}

function updateMessageCount() {
  setText(elements["message-count"], `${elements["message-text"].value.length} / 1000`);
  setShareLinks();
}

function setShareStatus(message, isError = false) {
  setText(elements["share-status"], message);
  elements["share-status"].classList.toggle("error", isError);
}

function setShareLinks() {
  if (!elements["message-text"]) return;
  const message = elements["message-text"].value;
  elements["share-telegram"].href = `https://t.me/share/url?text=${encodeURIComponent(message)}`;
  elements["share-x"].href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(message)}`;
}

async function copyMessage() {
  const message = elements["message-text"].value;
  if (!message) {
    setShareStatus("Escribe un mensaje antes de copiarlo.", true);
    return;
  }
  try {
    await navigator.clipboard.writeText(message);
    setShareStatus("Mensaje copiado.");
  } catch (error) {
    setShareStatus("No se pudo copiar automáticamente. Selecciona el texto y cópialo manualmente.", true);
    console.error("Unable to copy notification message", error);
  }
}

function setActiveTab(tabName, focus = false) {
  document.querySelectorAll("[data-tab]").forEach((tab) => {
    const isActive = tab.dataset.tab === tabName;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
    if (isActive && focus) tab.focus();
  });
  document.querySelectorAll("[data-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== tabName;
  });
}

function bindEvents() {
  document.querySelectorAll("[data-tab]").forEach((tab) => {
    tab.addEventListener("click", () => setActiveTab(tab.dataset.tab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...document.querySelectorAll("[data-tab]")];
      const index = tabs.indexOf(tab);
      const next = event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
      setActiveTab(tabs[next].dataset.tab, true);
    });
  });
  elements["refresh-button"].addEventListener("click", () => {
    loadWeather();
    loadOpenMeteo();
    loadOfficialAlerts();
    loadStationObservations();
  });
  elements["refresh-station"].addEventListener("click", loadStationObservations);
  elements["archive-date"].addEventListener("change", loadMetarArchive);
  elements["current-event-filter"].addEventListener("change", renderActiveEvents);
  [
    "history-from",
    "history-to",
    "history-location",
    "history-max",
    "history-min",
  ].forEach((id) => elements[id].addEventListener("input", () => {
    clearTimeout(historyRefreshTimer);
    historyRefreshTimer = setTimeout(loadHistory, 180);
  }));
  elements["reset-history-filters"].addEventListener("click", () => {
    initializeHistoryDates();
    elements["history-location"].value = "all";
    elements["history-max"].value = "";
    elements["history-min"].value = "";
    loadHistory();
  });
  elements["event-form"].addEventListener("submit", saveEvent);
  ["history-event-filter", "event-status-filter"].forEach((id) =>
    elements[id].addEventListener("change", loadHistory),
  );
  elements["generate-report"].addEventListener("click", () => generateReport(true));
  elements["message-text"].addEventListener("input", () => {
    messageCustomized = true;
    updateMessageCount();
  });
  elements["copy-message"].addEventListener("click", copyMessage);
}

initializeHistoryDates();
bindEvents();
updateClock();
setInterval(updateClock, 1000);
renderReadings();
renderAllEvents();
updateMessageCount();
generateReport();
loadHistory();
loadWeather();
loadOpenMeteo();
loadOfficialAlerts();
loadStationObservations();
setInterval(loadOpenMeteo, 15 * 60 * 1000);
setInterval(loadStationObservations, 15 * 60 * 1000);
setInterval(loadWeather, 5 * 60 * 1000);
loadMetarArchive();
setInterval(loadMetarArchive, 5 * 60 * 1000);

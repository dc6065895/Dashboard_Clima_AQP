"use strict";

const LOCATIONS = {
  "cerro-colorado": {
    name: "Cerro Colorado",
    latitude: -16.379898,
    longitude: -71.557855,
  },
  yanahuara: { name: "Yanahuara", latitude: -16.389, longitude: -71.537 },
  cayma: { name: "Cayma", latitude: -16.35, longitude: -71.548 },
  periferia: {
    name: "Arequipa periferia",
    latitude: -16.48,
    longitude: -71.52,
  },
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
    "location-select",
    "refresh-button",
    "data-notice",
    "last-updated",
    "extreme-filter",
    "current-temperature",
    "temperature-min",
    "temperature-max",
    "current-humidity",
    "humidity-min",
    "humidity-max",
    "rain-total",
    "rain-chance",
    "current-pressure",
    "pressure-min",
    "pressure-max",
    "save-reading",
    "save-reading-history",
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
let latestStationObservation = null;
let officialAlerts = [];
let currentLocationId = elements["location-select"].value;
let messageCustomized = false;
let weatherRequestId = 0;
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

function getDailyRange(data, field, minimumField, maximumField) {
  const min = numberOrNull(data.daily[minimumField]?.[0]);
  const max = numberOrNull(data.daily[maximumField]?.[0]);
  if (min !== null && max !== null) return { min, max };
  const values = data.hourly[field]
    .map(numberOrNull)
    .filter((value) => value !== null);
  return values.length
    ? { min: Math.min(...values), max: Math.max(...values) }
    : { min: null, max: null };
}

function getHourlyRange(data, field) {
  const values = data.hourly.time
    .map((time, index) =>
      time.startsWith(data.daily.time[0])
        ? numberOrNull(data.hourly[field][index])
        : null,
    )
    .filter((value) => value !== null);
  return values.length
    ? { min: Math.min(...values), max: Math.max(...values) }
    : { min: null, max: null };
}

function parseWeatherResponse(data) {
  const current = data.current;
  const daily = data.daily;
  if (!current || !daily || !Array.isArray(data.hourly?.time) || !daily.time?.[0]) {
    throw new TypeError("La respuesta de Open-Meteo no contiene las variables requeridas.");
  }
  const requiredCurrent = [
    current.temperature_2m,
    current.relative_humidity_2m,
    current.pressure_msl,
  ];
  if (requiredCurrent.some((value) => numberOrNull(value) === null)) {
    throw new TypeError("La respuesta meteorológica no contiene una lectura actual completa.");
  }
  const temp = getDailyRange(data, "temperature_2m", "temperature_2m_min", "temperature_2m_max");
  const pressure = getHourlyRange(data, "pressure_msl");
  return {
    date: daily.time[0],
    current: {
      temperature: Number(current.temperature_2m),
      humidity: Number(current.relative_humidity_2m),
      pressure: Number(current.pressure_msl),
      rain: numberOrNull(current.precipitation) ?? 0,
    },
    temperature: temp,
    humidity: getHourlyRange(data, "relative_humidity_2m"),
    pressure,
    rain: numberOrNull(daily.precipitation_sum?.[0]),
    rainChance: numberOrNull(daily.precipitation_probability_max?.[0]),
  };
}

async function loadWeather() {
  const requestId = ++weatherRequestId;
  const locationId = currentLocationId;
  const location = LOCATIONS[locationId];
  const query = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: "temperature_2m,relative_humidity_2m,precipitation,pressure_msl",
    hourly: "temperature_2m,relative_humidity_2m,pressure_msl",
    daily: "temperature_2m_min,temperature_2m_max,precipitation_sum,precipitation_probability_max",
    forecast_days: "1",
    timezone: "America/Lima",
  });
  elements["refresh-button"].disabled = true;
  elements["refresh-button"].classList.add("is-loading");
  showNotice(`Consultando estimaciones meteorológicas para ${location.name}…`);
  try {
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, {
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Open-Meteo respondió HTTP ${response.status}`);
    const result = parseWeatherResponse(await response.json());
    if (requestId !== weatherRequestId) return;
    currentWeather = { ...result, locationId };
    renderWeather();
    const updatedAt = new Date().toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Lima",
    });
    setText(elements["last-updated"], `Actualizado ${updatedAt}`);
    showNotice(
      `Estimaciones de modelo para ${location.name}. Los extremos son pronósticos diarios, no mediciones de una estación oficial.`,
    );
    generateReport();
  } catch (error) {
    if (requestId !== weatherRequestId) return;
    showNotice(
      `No se pudieron consultar las estimaciones meteorológicas: ${error.message}. Comprueba la conexión e intenta actualizar.`,
      true,
    );
    setText(elements["last-updated"], "Datos no disponibles");
    console.error("Unable to load Open-Meteo current conditions", error);
    generateReport();
  } finally {
    if (requestId === weatherRequestId) {
      elements["refresh-button"].disabled = false;
      elements["refresh-button"].classList.remove("is-loading");
    }
  }
}

function renderWeather() {
  if (!currentWeather) return;
  setMetricValue("current-temperature", currentWeather.current.temperature);
  setRangeValue("temperature-min", currentWeather.temperature.min, "°C");
  setRangeValue("temperature-max", currentWeather.temperature.max, "°C");
  setMetricValue("current-humidity", currentWeather.current.humidity, 0);
  setRangeValue("humidity-min", currentWeather.humidity.min, "%");
  setRangeValue("humidity-max", currentWeather.humidity.max, "%");
  setMetricValue("rain-total", currentWeather.rain);
  setText(
    elements["rain-chance"],
    currentWeather.rainChance === null ? "— prob." : `${Math.round(currentWeather.rainChance)}% prob.`,
  );
  setMetricValue("current-pressure", currentWeather.current.pressure, 0);
  setRangeValue("pressure-min", currentWeather.pressure.min, "hPa");
  setRangeValue("pressure-max", currentWeather.pressure.max, "hPa");
}

function applyExtremeFilter() {
  const filter = elements["extreme-filter"].value;
  document.querySelectorAll("[data-extreme]").forEach((value) => {
    value.hidden = filter !== "all" && value.dataset.extreme !== filter;
  });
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

async function saveReading() {
  if (!currentWeather) {
    showNotice("No hay una estimación meteorológica disponible para guardar.", true);
    return;
  }
  const reading = {
    date: currentWeather.date,
    locationId: currentWeather.locationId,
    temperature: currentWeather.current.temperature,
    temperatureMin: currentWeather.temperature.min,
    temperatureMax: currentWeather.temperature.max,
    humidity: currentWeather.current.humidity,
    humidityMin: currentWeather.humidity.min,
    humidityMax: currentWeather.humidity.max,
    pressure: currentWeather.current.pressure,
    pressureMin: currentWeather.pressure.min,
    pressureMax: currentWeather.pressure.max,
    rain: currentWeather.rain,
  };
  if (LOCAL_STORAGE_MODE) {
    readings.unshift({
      ...reading,
      id: crypto.randomUUID(),
      recordedAt: new Date().toISOString(),
      location: LOCATIONS[currentWeather.locationId].name,
    });
    if (!persistLocalData()) {
      readings.shift();
      return;
    }
    renderReadings();
    showNotice("Estimación de modelo guardada en el almacenamiento local de este navegador.");
    return;
  }
  elements["save-reading"].disabled = true;
  elements["save-reading-history"].disabled = true;
  try {
    const result = await writeSharedHistory({ action: "reading", reading });
    readings.unshift(result.reading);
    renderReadings();
    showNotice(`Estimación de modelo de ${result.reading.location} guardada en el historial compartido.`);
  } catch (error) {
    showNotice(error.message, true);
    console.error("Unable to save shared weather reading", error);
  } finally {
    elements["save-reading"].disabled = false;
    elements["save-reading-history"].disabled = false;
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
    cell.textContent = "No hay resúmenes que coincidan. Guarda una estimación de modelo desde Estado actual o cambia los filtros.";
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
  const location = LOCATIONS[currentLocationId].name;
  const time = new Intl.DateTimeFormat("es-PE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Lima",
  }).format(new Date());
  const lines = [`REPORTE CLIMA SUR · ${location}`, `Actualizado: ${time}`];
  if (currentWeather) {
    lines.push(
      `Temperatura: ${formatNumber(currentWeather.current.temperature)} °C (mín. ${formatNumber(currentWeather.temperature.min)} / máx. ${formatNumber(currentWeather.temperature.max)} °C)`,
      `Humedad: ${formatNumber(currentWeather.current.humidity, 0)} % (mín. ${formatNumber(currentWeather.humidity.min, 0)} / máx. ${formatNumber(currentWeather.humidity.max, 0)} %)`,
      `Presión: ${formatNumber(currentWeather.current.pressure, 0)} hPa (mín. ${formatNumber(currentWeather.pressure.min, 0)} / máx. ${formatNumber(currentWeather.pressure.max, 0)} hPa)`,
      `Lluvia estimada hoy: ${formatNumber(currentWeather.rain)} mm`,
      "Rangos basados en estimaciones de modelo, no en estación oficial.",
    );
  } else {
    lines.push("Datos meteorológicos actuales no disponibles.");
  }
  if (latestStationObservation) {
    lines.push(
      `Observación METAR SPQU (${formatTimestamp(latestStationObservation.reportTime)}): ${formatNumber(latestStationObservation.temperatureC)} °C, punto de rocío ${formatNumber(latestStationObservation.dewpointC)} °C, QNH ${formatNumber(latestStationObservation.qnhHpa, 0)} hPa, viento ${formatWind(latestStationObservation)}.`,
      "Lectura del aeropuerto Rodríguez Ballón; no representa toda la ciudad.",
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
  elements["location-select"].addEventListener("change", () => {
    currentLocationId = elements["location-select"].value;
    loadWeather();
  });
  elements["extreme-filter"].addEventListener("change", applyExtremeFilter);
  elements["refresh-button"].addEventListener("click", () => {
    loadWeather();
    loadOfficialAlerts();
    loadStationObservations();
  });
  elements["refresh-station"].addEventListener("click", loadStationObservations);
  elements["save-reading"].addEventListener("click", saveReading);
  elements["save-reading-history"].addEventListener("click", saveReading);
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
applyExtremeFilter();
renderReadings();
renderAllEvents();
updateMessageCount();
generateReport();
loadHistory();
loadWeather();
loadOfficialAlerts();
loadStationObservations();
setInterval(loadStationObservations, 15 * 60 * 1000);

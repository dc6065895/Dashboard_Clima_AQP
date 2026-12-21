const MAX_RESULTS = 500;
const LOCATION_IDS = new Set([
  "cerro-colorado",
  "yanahuara",
  "cayma",
  "periferia",
]);
const EVENT_TYPES = new Set([
  "flood",
  "storm",
  "huayco",
  "tornado",
  "tropical",
  "seismic",
  "volcano",
  "tide",
  "other",
]);
const EVENT_STATUSES = new Set(["active", "closed"]);

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseFilters(url) {
  const params = url.searchParams;
  const filters = {
    from: params.get("from"),
    to: params.get("to"),
    location: params.get("location"),
    maxTemp: params.get("maxTemp"),
    minTemp: params.get("minTemp"),
    eventType: params.get("eventType"),
    status: params.get("status"),
    eventLocation: params.get("eventLocation"),
  };
  if (
    (filters.from && !validDate(filters.from)) ||
    (filters.to && !validDate(filters.to)) ||
    (filters.from && filters.to && filters.from > filters.to)
  ) {
    return { error: "El rango de fechas no es válido." };
  }
  if (filters.location && !LOCATION_IDS.has(filters.location)) {
    return { error: "La localidad seleccionada no está disponible." };
  }
  for (const [key, value] of [
    ["maxTemp", filters.maxTemp],
    ["minTemp", filters.minTemp],
  ]) {
    if (
      value !== null &&
      (value.trim() === "" ||
        !Number.isFinite(Number(value)) ||
        Number(value) < -100 ||
        Number(value) > 70)
    ) {
      return { error: `El filtro ${key} no es válido.` };
    }
  }
  if (filters.eventType && !EVENT_TYPES.has(filters.eventType)) {
    return { error: "El tipo de evento solicitado no está disponible." };
  }
  if (filters.status && filters.status !== "all" && !EVENT_STATUSES.has(filters.status)) {
    return { error: "El estado del evento solicitado no está disponible." };
  }
  if (filters.eventLocation && filters.eventLocation.length > 80) {
    return { error: "La localidad del evento es demasiado larga." };
  }
  return { filters };
}

function queryReadings(database, filters) {
  const conditions = [];
  const values = [];
  if (filters.from) {
    conditions.push("observation_date >= ?");
    values.push(filters.from);
  }
  if (filters.to) {
    conditions.push("observation_date <= ?");
    values.push(filters.to);
  }
  if (filters.location) {
    conditions.push("location_id = ?");
    values.push(filters.location);
  }
  if (filters.maxTemp !== null) {
    conditions.push("temperature_max >= ?");
    values.push(Number(filters.maxTemp));
  }
  if (filters.minTemp !== null) {
    conditions.push("temperature_min <= ?");
    values.push(Number(filters.minTemp));
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return database
    .prepare(
      `SELECT id, recorded_at AS recordedAt, observation_date AS date,
        location_id AS locationId, location,
        temperature_current AS temperature,
        temperature_min AS temperatureMin, temperature_max AS temperatureMax,
        humidity_current AS humidity,
        humidity_min AS humidityMin, humidity_max AS humidityMax,
        pressure_current AS pressure,
        pressure_min AS pressureMin, pressure_max AS pressureMax,
        rain_mm AS rain
      FROM weather_readings ${where}
      ORDER BY recorded_at DESC LIMIT ${MAX_RESULTS}`,
    )
    .bind(...values)
    .all();
}

function queryEvents(database, filters, activeOnly = false) {
  const conditions = [];
  const values = [];
  if (activeOnly) {
    conditions.push("status = 'active'");
  } else {
    if (filters.from) {
      conditions.push("substr(created_at, 1, 10) >= ?");
      values.push(filters.from);
    }
    if (filters.to) {
      conditions.push("substr(created_at, 1, 10) <= ?");
      values.push(filters.to);
    }
    if (filters.eventType) {
      conditions.push("event_type = ?");
      values.push(filters.eventType);
    }
    if (filters.status && filters.status !== "all") {
      conditions.push("status = ?");
      values.push(filters.status);
    }
    if (filters.eventLocation) {
      conditions.push("instr(lower(location), lower(?)) > 0");
      values.push(filters.eventLocation);
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return database
    .prepare(
      `SELECT id, event_type AS type, location, severity,
        description, created_at AS createdAt, status, closed_at AS closedAt
      FROM hazard_events ${where}
      ORDER BY created_at DESC LIMIT ${MAX_RESULTS}`,
    )
    .bind(...values)
    .all();
}

export async function onRequestGet({ request, env }) {
  if (!env.HISTORY_DB) {
    return jsonResponse({ error: "El almacenamiento compartido no está configurado." }, 503);
  }
  const parsed = parseFilters(new URL(request.url));
  if (parsed.error) return jsonResponse({ error: parsed.error }, 400);
  try {
    const [readingResult, eventResult, activeEventResult] = await Promise.all([
      queryReadings(env.HISTORY_DB, parsed.filters),
      queryEvents(env.HISTORY_DB, parsed.filters),
      queryEvents(env.HISTORY_DB, parsed.filters, true),
    ]);
    return jsonResponse({
      readings: readingResult.results,
      events: eventResult.results,
      activeEvents: activeEventResult.results,
      limit: MAX_RESULTS,
    });
  } catch (error) {
    console.error("History query failed:", error);
    return jsonResponse({ error: "No fue posible consultar el historial compartido." }, 503);
  }
}

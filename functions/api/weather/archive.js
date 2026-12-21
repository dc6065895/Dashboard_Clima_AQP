const DEPARTMENTS = [
  ["amazonas", "Amazonas"],
  ["ancash", "Áncash"],
  ["apurimac", "Apurímac"],
  ["arequipa", "Arequipa"],
  ["ayacucho", "Ayacucho"],
  ["cajamarca", "Cajamarca"],
  ["callao", "Callao"],
  ["cusco", "Cusco"],
  ["huancavelica", "Huancavelica"],
  ["huanuco", "Huánuco"],
  ["ica", "Ica"],
  ["junin", "Junín"],
  ["la-libertad", "La Libertad"],
  ["lambayeque", "Lambayeque"],
  ["lima", "Lima"],
  ["loreto", "Loreto"],
  ["madre-de-dios", "Madre de Dios"],
  ["moquegua", "Moquegua"],
  ["pasco", "Pasco"],
  ["piura", "Piura"],
  ["puno", "Puno"],
  ["san-martin", "San Martín"],
  ["tacna", "Tacna"],
  ["tumbes", "Tumbes"],
  ["ucayali", "Ucayali"],
];
const DEPARTMENT_NAMES = new Map(DEPARTMENTS);
const MAX_ROWS = 2000;

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function peruDate(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function metricSummary(samples, key) {
  const byStation = new Map();
  const allSamples = [];
  for (const sample of samples) {
    const value = sample[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (!byStation.has(sample.station_id)) byStation.set(sample.station_id, []);
    byStation.get(sample.station_id).push(value);
    allSamples.push({ value, timestamp: sample.snapshot_at });
  }
  if (!allSamples.length) {
    return {
      average: null,
      minimum: null,
      minimumAt: null,
      maximum: null,
      maximumAt: null,
      stationCount: 0,
      sampleCount: 0,
    };
  }
  const minimum = Math.min(...allSamples.map((sample) => sample.value));
  const maximum = Math.max(...allSamples.map((sample) => sample.value));
  const averageByStation = [...byStation.values()].map(
    (values) => values.reduce((total, value) => total + value, 0) / values.length,
  );
  return {
    average: averageByStation.reduce((total, value) => total + value, 0) / averageByStation.length,
    minimum,
    minimumAt: allSamples
      .filter((sample) => sample.value === minimum)
      .map((sample) => sample.timestamp)
      .sort()[0],
    maximum,
    maximumAt: allSamples
      .filter((sample) => sample.value === maximum)
      .map((sample) => sample.timestamp)
      .sort()[0],
    stationCount: byStation.size,
    sampleCount: allSamples.length,
  };
}

async function queryArchive(database, date) {
  const [metarResult, observationResult, senamhiResult] = await Promise.all([
    database
      .prepare(
        `SELECT station_id, snapshot_at, department_id, station_name,
          temperature_c, dewpoint_c, pressure_hpa, raw
        FROM metar_station_snapshots
        WHERE observation_date = ?
        ORDER BY snapshot_at DESC, station_id
        LIMIT ${MAX_ROWS}`,
      )
      .bind(date)
      .all(),
    database
      .prepare(
        `SELECT station_id AS stationId, report_time AS reportTime,
          department_id AS departmentId, station_name AS stationName,
          temperature_c AS temperatureC, dewpoint_c AS dewpointC,
          pressure_hpa AS pressureHpa, raw
        FROM metar_observations
        WHERE observation_date = ?
        ORDER BY report_time DESC, station_id
        LIMIT 500`,
      )
      .bind(date)
      .all(),
    database
      .prepare(
        `SELECT snapshot_at AS snapshotAt, department_id AS departmentId,
          query_latitude AS queryLatitude, query_longitude AS queryLongitude,
          available, station_id AS stationId, station_name AS stationName,
          station_distance_km AS stationDistanceKm, observation_date AS observationDate,
          observation_time AS observationTime, temperature_c AS temperatureC,
          temperature_min_c AS temperatureMinC, temperature_max_c AS temperatureMaxC,
          precipitation_mm_h AS precipitationMmH, humidity_pct AS humidityPct,
          wind_speed_kmh AS windSpeedKmh, wind_direction_deg AS windDirectionDeg, error
        FROM senamhi_station_snapshots
        WHERE capture_date = ?
        ORDER BY snapshot_at DESC, department_id
        LIMIT ${MAX_ROWS}`,
      )
      .bind(date)
      .all(),
  ]);
  const metarRows = metarResult.results || [];
  const senamhiRows = senamhiResult.results || [];
  const grouped = new Map(DEPARTMENTS.map(([id]) => [id, []]));
  for (const row of metarRows) {
    if (grouped.has(row.department_id)) grouped.get(row.department_id).push(row);
  }
  const departments = DEPARTMENTS.map(([id, name]) => {
    const samples = grouped.get(id);
    return {
      id,
      name,
      stationCount: new Set(samples.map((sample) => sample.station_id)).size,
      sampleCount: samples.length,
      temperature: metricSummary(samples, "temperature_c"),
      pressure: metricSummary(samples, "pressure_hpa"),
    };
  });

  return {
    date,
    departments,
    observations: observationResult.results || [],
    senamhiSnapshots: senamhiRows.map((row) => ({
      ...row,
      departmentName: DEPARTMENT_NAMES.get(row.departmentId) || "Sin asignar",
      available: Boolean(row.available),
    })),
    snapshots: metarRows.map((row) => ({
      stationId: row.station_id,
      snapshotAt: row.snapshot_at,
      departmentId: row.department_id,
      departmentName: DEPARTMENT_NAMES.get(row.department_id) || "Sin asignar",
      stationName: row.station_name,
      temperatureC: row.temperature_c,
      dewpointC: row.dewpoint_c,
      pressureHpa: row.pressure_hpa,
      raw: row.raw,
    })),
    sourceUrl: "https://aviationweather.gov/data/api/",
    updatedAt: metarRows[0]?.snapshot_at || null,
  };
}

export async function onRequestGet({ request, env }) {
  if (!env.HISTORY_DB) {
    return jsonResponse({ error: "El archivo compartido no está configurado." }, 503);
  }
  const requestedDate = new URL(request.url).searchParams.get("date");
  const date = requestedDate || peruDate(new Date());
  if (!isValidDate(date)) {
    return jsonResponse({ error: "La fecha solicitada no es válida." }, 400);
  }
  try {
    return jsonResponse(await queryArchive(env.HISTORY_DB, date));
  } catch (error) {
    console.error("Weather archive query failed:", error);
    return jsonResponse({ error: "No fue posible consultar el archivo horario compartido." }, 503);
  }
}

const SENAMHI_API =
  "https://servicios.senamhi.gob.pe/api/station/stations/current-weather";
const METAR_API = "https://aviationweather.gov/api/data/metar";
const METAR_BOUNDS = { latitudeMin: -19, longitudeMin: -81, latitudeMax: 0, longitudeMax: -68 };
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_SENAMHI_CONCURRENCY = 5;

const DEPARTMENTS = [
  ["amazonas", "Amazonas", -6.2317, -77.869],
  ["ancash", "Áncash", -9.5278, -77.5278],
  ["apurimac", "Apurímac", -13.6339, -72.8814],
  ["arequipa", "Arequipa", -16.409, -71.537],
  ["ayacucho", "Ayacucho", -13.1631, -74.2236],
  ["cajamarca", "Cajamarca", -7.1617, -78.5128],
  ["callao", "Callao", -12.0566, -77.1181],
  ["cusco", "Cusco", -13.5319, -71.9675],
  ["huancavelica", "Huancavelica", -12.7866, -74.9769],
  ["huanuco", "Huánuco", -9.9306, -76.2422],
  ["ica", "Ica", -14.0678, -75.7286],
  ["junin", "Junín", -12.0651, -75.2049],
  ["la-libertad", "La Libertad", -8.1116, -79.0288],
  ["lambayeque", "Lambayeque", -6.7714, -79.8409],
  ["lima", "Lima", -12.0464, -77.0428],
  ["loreto", "Loreto", -3.7491, -73.2538],
  ["madre-de-dios", "Madre de Dios", -12.5933, -69.1891],
  ["moquegua", "Moquegua", -17.1939, -70.9333],
  ["pasco", "Pasco", -10.6833, -76.2667],
  ["piura", "Piura", -5.1945, -80.6328],
  ["puno", "Puno", -15.8402, -70.0219],
  ["san-martin", "San Martín", -6.0342, -76.9717],
  ["tacna", "Tacna", -18.0066, -70.2463],
  ["tumbes", "Tumbes", -3.5669, -80.4515],
  ["ucayali", "Ucayali", -8.3791, -74.5539],
];

const DEPARTMENT_NAMES = new Map(DEPARTMENTS.map(([id, name]) => [id, name]));
const STATION_DEPARTMENTS = new Map([
  ["SPCL", "ucayali"],
  ["SPHI", "lambayeque"],
  ["SPHO", "ayacucho"],
  ["SPJC", "callao"],
  ["SPJJ", "junin"],
  ["SPJL", "puno"],
  ["SPJR", "cajamarca"],
  ["SPME", "tumbes"],
  ["SPQT", "loreto"],
  ["SPQU", "arequipa"],
  ["SPRU", "la-libertad"],
  ["SPSO", "ica"],
  ["SPST", "san-martin"],
  ["SPTU", "madre-de-dios"],
  ["SPZO", "cusco"],
]);

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isoSeconds(value) {
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function peruDate(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function metricValue(data, key) {
  const metric = data?.[key];
  return metric && typeof metric === "object" ? finiteNumber(metric.value) : null;
}

async function fetchJson(fetchImpl, url, label) {
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Metquake/1.0 (hourly weather observations)",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${label} respondió HTTP ${response.status}`);
  return response.json();
}

function senamhiErrorRecord(department, snapshotAt, captureDate, error) {
  const [departmentId, , queryLatitude, queryLongitude] = department;
  return {
    snapshotAt,
    captureDate,
    departmentId,
    queryLatitude,
    queryLongitude,
    available: false,
    stationId: null,
    stationName: null,
    stationDistanceKm: null,
    observationDate: null,
    observationTime: null,
    temperatureC: null,
    temperatureMinC: null,
    temperatureMaxC: null,
    precipitationMmH: null,
    humidityPct: null,
    windSpeedKmh: null,
    windDirectionDeg: null,
    error: String(error?.message || error).slice(0, 300),
  };
}

function normalizeSenamhi(department, response, snapshotAt, captureDate) {
  const [departmentId, , queryLatitude, queryLongitude] = department;
  if (!response || response.status !== true || !response.data || typeof response.data !== "object") {
    throw new TypeError(`SENAMHI devolvió una respuesta inválida para ${departmentId}`);
  }
  const { data } = response;
  const station = data.station && typeof data.station === "object" ? data.station : {};
  const windDirection =
    data.windDirection && typeof data.windDirection === "object"
      ? finiteNumber(data.windDirection.degrees)
      : null;
  return {
    snapshotAt,
    captureDate,
    departmentId,
    queryLatitude,
    queryLongitude,
    available: data.available === true,
    stationId: station.stationId == null ? null : String(station.stationId),
    stationName: typeof station.name === "string" ? station.name : null,
    stationDistanceKm: finiteNumber(station.distanceKm),
    observationDate: typeof data.date === "string" ? data.date : null,
    observationTime: typeof data.time === "string" ? data.time : null,
    temperatureC: metricValue(data, "temperature"),
    temperatureMinC: metricValue(data, "minTemperature"),
    temperatureMaxC: metricValue(data, "maxTemperature"),
    precipitationMmH: metricValue(data, "precipitation"),
    humidityPct: metricValue(data, "humidity"),
    windSpeedKmh: metricValue(data, "windSpeed"),
    windDirectionDeg: windDirection,
    error: null,
  };
}

async function collectSenamhi(fetchImpl, snapshotAt, captureDate) {
  const records = [];
  for (let index = 0; index < DEPARTMENTS.length; index += MAX_SENAMHI_CONCURRENCY) {
    const batch = DEPARTMENTS.slice(index, index + MAX_SENAMHI_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (department) => {
        const [departmentId, , latitude, longitude] = department;
        const url = new URL(SENAMHI_API);
        url.searchParams.set("latitude", latitude);
        url.searchParams.set("longitude", longitude);
        try {
          const response = await fetchJson(fetchImpl, url, "SENAMHI");
          return normalizeSenamhi(department, response, snapshotAt, captureDate);
        } catch (error) {
          console.warn(`SENAMHI query failed for ${departmentId}:`, error);
          return senamhiErrorRecord(department, snapshotAt, captureDate, error);
        }
      }),
    );
    records.push(...results);
  }
  return records;
}

function normalizeMetar(report) {
  if (!report || typeof report !== "object") return null;
  const stationId = report.icaoId;
  const stationName = report.name;
  const raw = report.rawOb;
  const latitude = finiteNumber(report.lat);
  const longitude = finiteNumber(report.lon);
  const reportTimestamp = Date.parse(report.reportTime);
  if (
    typeof stationId !== "string" ||
    !stationId.startsWith("SP") ||
    typeof stationName !== "string" ||
    !stationName.endsWith(", PE") ||
    typeof raw !== "string" ||
    latitude === null ||
    longitude === null ||
    latitude < METAR_BOUNDS.latitudeMin ||
    latitude > METAR_BOUNDS.latitudeMax ||
    longitude < METAR_BOUNDS.longitudeMin ||
    longitude > METAR_BOUNDS.longitudeMax ||
    !Number.isFinite(reportTimestamp)
  ) {
    return null;
  }
  const visibility =
    typeof report.visib === "number" && Number.isFinite(report.visib)
      ? String(report.visib)
      : typeof report.visib === "string"
        ? report.visib
        : null;
  return {
    stationId,
    departmentId: STATION_DEPARTMENTS.get(stationId) || null,
    stationName,
    latitude,
    longitude,
    reportTime: isoSeconds(reportTimestamp),
    observationDate: peruDate(new Date(reportTimestamp)),
    temperatureC: finiteNumber(report.temp),
    dewpointC: finiteNumber(report.dewp),
    pressureHpa: finiteNumber(report.altim),
    windDirectionDeg: finiteNumber(report.wdir),
    windSpeedKt: finiteNumber(report.wspd),
    visibility,
    sky: typeof report.cover === "string" ? report.cover : null,
    raw,
  };
}

async function collectMetar(fetchImpl, snapshotAt, captureDate) {
  const url = new URL(METAR_API);
  url.searchParams.set(
    "bbox",
    `${METAR_BOUNDS.latitudeMin},${METAR_BOUNDS.longitudeMin},${METAR_BOUNDS.latitudeMax},${METAR_BOUNDS.longitudeMax}`,
  );
  url.searchParams.set("format", "json");
  url.searchParams.set("hours", "3");
  const payload = await fetchJson(fetchImpl, url, "Aviation Weather Center");
  if (!Array.isArray(payload)) {
    throw new TypeError("Aviation Weather Center devolvió una respuesta METAR no válida");
  }
  const normalized = payload.map(normalizeMetar).filter(Boolean);
  const latestByStation = new Map();
  for (const observation of normalized) {
    const previous = latestByStation.get(observation.stationId);
    if (!previous || observation.reportTime > previous.reportTime) {
      latestByStation.set(observation.stationId, observation);
    }
  }
  return {
    observations: normalized,
    snapshots: [...latestByStation.values()].map((observation) => ({
      ...observation,
      snapshotAt,
      observationDate: captureDate,
    })),
  };
}

function senamhiInsert(database, record) {
  return database
    .prepare(
      `INSERT OR REPLACE INTO senamhi_station_snapshots (
        snapshot_at, capture_date, department_id, query_latitude, query_longitude,
        available, station_id, station_name, station_distance_km, observation_date,
        observation_time, temperature_c, temperature_min_c, temperature_max_c,
        precipitation_mm_h, humidity_pct, wind_speed_kmh, wind_direction_deg, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      record.snapshotAt,
      record.captureDate,
      record.departmentId,
      record.queryLatitude,
      record.queryLongitude,
      record.available ? 1 : 0,
      record.stationId,
      record.stationName,
      record.stationDistanceKm,
      record.observationDate,
      record.observationTime,
      record.temperatureC,
      record.temperatureMinC,
      record.temperatureMaxC,
      record.precipitationMmH,
      record.humidityPct,
      record.windSpeedKmh,
      record.windDirectionDeg,
      record.error,
    );
}

function metarObservationInsert(database, observation, capturedAt) {
  return database
    .prepare(
      `INSERT OR IGNORE INTO metar_observations (
        station_id, report_time, department_id, station_name, latitude, longitude,
        temperature_c, dewpoint_c, pressure_hpa, wind_direction_deg, wind_speed_kt,
        visibility, sky, raw, captured_at, observation_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      observation.stationId,
      observation.reportTime,
      observation.departmentId,
      observation.stationName,
      observation.latitude,
      observation.longitude,
      observation.temperatureC,
      observation.dewpointC,
      observation.pressureHpa,
      observation.windDirectionDeg,
      observation.windSpeedKt,
      observation.visibility,
      observation.sky,
      observation.raw,
      capturedAt,
      observation.observationDate,
    );
}

function metarSnapshotInsert(database, observation) {
  return database
    .prepare(
      `INSERT OR IGNORE INTO metar_station_snapshots (
        station_id, snapshot_at, report_time, observation_date, department_id,
        station_name, temperature_c, dewpoint_c, pressure_hpa, raw
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      observation.stationId,
      observation.snapshotAt,
      observation.reportTime,
      observation.observationDate,
      observation.departmentId,
      observation.stationName,
      observation.temperatureC,
      observation.dewpointC,
      observation.pressureHpa,
      observation.raw,
    );
}

export async function collectSnapshot(env, { now = new Date(), fetchImpl = fetch } = {}) {
  if (!env.HISTORY_DB) throw new Error("HISTORY_DB binding is not configured");
  const capturedAt = isoSeconds(now);
  const captureDate = peruDate(new Date(capturedAt));
  const [senamhiRecords, metarResult] = await Promise.all([
    collectSenamhi(fetchImpl, capturedAt, captureDate),
    collectMetar(fetchImpl, capturedAt, captureDate).catch((error) => {
      console.error("NOAA METAR collection failed:", error);
      return null;
    }),
  ]);
  const statements = senamhiRecords.map((record) => senamhiInsert(env.HISTORY_DB, record));
  if (metarResult) {
    statements.push(
      ...metarResult.observations.map((observation) =>
        metarObservationInsert(env.HISTORY_DB, observation, capturedAt),
      ),
      ...metarResult.snapshots.map((observation) =>
        metarSnapshotInsert(env.HISTORY_DB, observation),
      ),
    );
  }
  await env.HISTORY_DB.batch(statements);
  const summary = {
    capturedAt,
    senamhi: {
      queries: senamhiRecords.length,
      available: senamhiRecords.filter((record) => record.available).length,
      failed: senamhiRecords.filter((record) => record.error !== null).length,
    },
    metar: metarResult
      ? {
          reportsSeen: metarResult.observations.length,
          stationsCaptured: metarResult.snapshots.length,
        }
      : { error: "Consulta fallida; ver logs del Worker." },
  };
  console.log("Hourly weather snapshot completed:", summary);
  return summary;
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      collectSnapshot(env, { now: new Date(controller.scheduledTime) }).catch((error) => {
        console.error("Hourly weather snapshot failed:", error);
      }),
    );
  },
  async fetch(request) {
    if (new URL(request.url).pathname === "/health") {
      return Response.json({ status: "ok", schedule: "hourly" });
    }
    return new Response("Not found", { status: 404 });
  },
};

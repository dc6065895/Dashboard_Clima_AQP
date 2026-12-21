import { createRemoteJWKSet, jwtVerify } from "jose";

const MAX_BODY_BYTES = 8192;
const ACCESS_KEYS = new Map();
const LOCATIONS = {
  "cerro-colorado": "Cerro Colorado",
  yanahuara: "Yanahuara",
  cayma: "Cayma",
  periferia: "Arequipa periferia",
};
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
const SEVERITIES = new Set(["info", "warning", "critical"]);
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
};

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: RESPONSE_HEADERS,
  });
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isFiniteInRange(value, minimum, maximum) {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function accessConfiguration(env) {
  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) return null;
  try {
    const domain = new URL(env.ACCESS_TEAM_DOMAIN);
    if (
      domain.protocol !== "https:" ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(domain.hostname) ||
      !["", "/"].includes(domain.pathname) ||
      domain.search ||
      domain.hash
    ) {
      return null;
    }
    return { issuer: domain.origin, audience: env.ACCESS_AUD };
  } catch {
    return null;
  }
}

async function hasAccessAuthorization(request, env) {
  const config = accessConfiguration(env);
  if (!config) return { status: 503, error: "La protección Cloudflare Access no está configurada." };
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { status: 401, error: "Se requiere una sesión autorizada de Cloudflare Access." };
  try {
    let remoteKeys = ACCESS_KEYS.get(config.issuer);
    if (!remoteKeys) {
      remoteKeys = createRemoteJWKSet(
        new URL(`${config.issuer}/cdn-cgi/access/certs`),
      );
      ACCESS_KEYS.set(config.issuer, remoteKeys);
    }
    await jwtVerify(token, remoteKeys, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ["RS256"],
    });
    return { status: 200 };
  } catch (error) {
    console.warn("Cloudflare Access token validation failed:", error.message);
    return { status: 401, error: "La sesión de Cloudflare Access no es válida o expiró." };
  }
}

async function readJsonBody(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return { error: "El contenido debe enviarse como JSON.", status: 415 };
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return { error: "El reporte excede el tamaño permitido.", status: 413 };
  }
  if (!request.body) return { error: "El contenido del reporte está vacío.", status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return { error: "El reporte excede el tamaño permitido.", status: 413 };
    }
    chunks.push(value);
  }
  try {
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { error: "El contenido JSON no es válido.", status: 400 };
  }
}

function validateReading(reading) {
  if (!reading || typeof reading !== "object" || Array.isArray(reading)) {
    return { error: "La lectura meteorológica no es válida." };
  }
  const location = LOCATIONS[reading.locationId];
  if (!location || !validDate(reading.date)) {
    return { error: "La fecha o localidad de la lectura no es válida." };
  }
  const ranges = [
    ["temperature", -100, 70],
    ["temperatureMin", -100, 70],
    ["temperatureMax", -100, 70],
    ["humidity", 0, 100],
    ["humidityMin", 0, 100],
    ["humidityMax", 0, 100],
    ["pressure", 500, 1100],
    ["pressureMin", 500, 1100],
    ["pressureMax", 500, 1100],
    ["rain", 0, 10000],
  ];
  if (ranges.some(([key, min, max]) => !isFiniteInRange(reading[key], min, max))) {
    return { error: "Una o más mediciones están fuera del rango permitido." };
  }
  if (
    reading.temperatureMin > reading.temperatureMax ||
    reading.humidityMin > reading.humidityMax ||
    reading.pressureMin > reading.pressureMax
  ) {
    return { error: "Los mínimos no pueden superar a los máximos." };
  }
  return {
    value: {
      date: reading.date,
      locationId: reading.locationId,
      location,
      temperature: reading.temperature,
      temperatureMin: reading.temperatureMin,
      temperatureMax: reading.temperatureMax,
      humidity: reading.humidity,
      humidityMin: reading.humidityMin,
      humidityMax: reading.humidityMax,
      pressure: reading.pressure,
      pressureMin: reading.pressureMin,
      pressureMax: reading.pressureMax,
      rain: reading.rain,
    },
  };
}

function validateEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return { error: "El evento no es válido." };
  }
  const location = typeof event.location === "string" ? event.location.trim() : "";
  const description =
    typeof event.description === "string" ? event.description.trim() : "";
  if (!EVENT_TYPES.has(event.type)) return { error: "El tipo de evento no está disponible." };
  if (location.length < 1 || location.length > 80) {
    return { error: "La localidad debe tener entre 1 y 80 caracteres." };
  }
  if (!SEVERITIES.has(event.severity)) return { error: "La severidad no está disponible." };
  if (description.length < 1 || description.length > 500) {
    return { error: "La descripción debe tener entre 1 y 500 caracteres." };
  }
  return { value: { type: event.type, location, severity: event.severity, description } };
}

async function writeReading(database, reading) {
  const id = crypto.randomUUID();
  const recordedAt = new Date().toISOString();
  await database
    .prepare(
      `INSERT INTO weather_readings (
        id, recorded_at, observation_date, location_id, location,
        temperature_current, temperature_min, temperature_max,
        humidity_current, humidity_min, humidity_max,
        pressure_current, pressure_min, pressure_max, rain_mm
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      recordedAt,
      reading.date,
      reading.locationId,
      reading.location,
      reading.temperature,
      reading.temperatureMin,
      reading.temperatureMax,
      reading.humidity,
      reading.humidityMin,
      reading.humidityMax,
      reading.pressure,
      reading.pressureMin,
      reading.pressureMax,
      reading.rain,
    )
    .run();
  return {
    id,
    recordedAt,
    ...reading,
  };
}

async function writeEvent(database, event) {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  await database
    .prepare(
      `INSERT INTO hazard_events (
        id, event_type, location, severity, description, created_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'active')`,
    )
    .bind(id, event.type, event.location, event.severity, event.description, createdAt)
    .run();
  return {
    id,
    ...event,
    createdAt,
    status: "active",
  };
}

export async function onRequestPost({ request, env }) {
  if (!env.HISTORY_DB) {
    return jsonResponse({ error: "El almacenamiento compartido no está configurado." }, 503);
  }
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return jsonResponse({ error: "El origen de la solicitud no está permitido." }, 403);
  }
  const authorization = await hasAccessAuthorization(request, env);
  if (authorization.status !== 200) {
    return jsonResponse({ error: authorization.error }, authorization.status);
  }
  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, body.status);
  if (!body.value || typeof body.value.action !== "string") {
    return jsonResponse({ error: "La acción solicitada no es válida." }, 400);
  }
  try {
    if (body.value.action === "reading") {
      const validated = validateReading(body.value.reading);
      if (validated.error) return jsonResponse({ error: validated.error }, 400);
      return jsonResponse(
        { reading: await writeReading(env.HISTORY_DB, validated.value) },
        201,
      );
    }
    if (body.value.action === "event") {
      const validated = validateEvent(body.value.event);
      if (validated.error) return jsonResponse({ error: validated.error }, 400);
      return jsonResponse(
        { event: await writeEvent(env.HISTORY_DB, validated.value) },
        201,
      );
    }
    if (body.value.action === "close-event") {
      const id = body.value.id;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) {
        return jsonResponse({ error: "El identificador del evento no es válido." }, 400);
      }
      const closedAt = new Date().toISOString();
      const result = await env.HISTORY_DB
        .prepare(
          "UPDATE hazard_events SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'active'",
        )
        .bind(closedAt, id)
        .run();
      if (!result.meta?.changes) {
        return jsonResponse({ error: "El evento no existe o ya fue cerrado." }, 404);
      }
      return jsonResponse({ id, status: "closed", closedAt });
    }
    return jsonResponse({ error: "La acción solicitada no está disponible." }, 400);
  } catch (error) {
    console.error("History write failed:", error);
    return jsonResponse({ error: "No fue posible guardar el cambio en el historial." }, 503);
  }
}

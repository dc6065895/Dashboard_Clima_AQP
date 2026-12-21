const METAR_URL =
  "https://aviationweather.gov/api/data/metar?ids=SPQU&format=json&hours=24";
const STATION = {
  id: "SPQU",
  name: "Aeropuerto Internacional Rodríguez Ballón",
  latitude: -16.341,
  longitude: -71.583,
  elevationMeters: 2527,
};

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "public, max-age=300" },
  });
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeObservation(observation) {
  if (
    observation?.icaoId !== STATION.id ||
    typeof observation.reportTime !== "string" ||
    !Number.isFinite(Date.parse(observation.reportTime)) ||
    typeof observation.rawOb !== "string"
  ) {
    throw new TypeError("Aviation Weather Center returned an invalid METAR observation.");
  }
  return {
    reportTime: new Date(observation.reportTime).toISOString(),
    temperatureC: finiteOrNull(observation.temp),
    dewpointC: finiteOrNull(observation.dewp),
    qnhHpa: finiteOrNull(observation.altim),
    windDirectionDeg: finiteOrNull(observation.wdir),
    windSpeedKt: finiteOrNull(observation.wspd),
    visibility: typeof observation.visib === "string"
      ? observation.visib
      : finiteOrNull(observation.visib) === null
        ? null
        : String(observation.visib),
    sky: typeof observation.cover === "string" ? observation.cover : null,
    raw: observation.rawOb,
  };
}

export async function onRequestGet() {
  try {
    const response = await fetch(METAR_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      throw new Error(`Aviation Weather Center responded HTTP ${response.status}`);
    }
    const reports = await response.json();
    if (!Array.isArray(reports)) {
      throw new TypeError("Aviation Weather Center returned an invalid METAR response.");
    }
    const observations = reports
      .map(normalizeObservation)
      .sort((left, right) => right.reportTime.localeCompare(left.reportTime))
      .slice(0, 12);
    return jsonResponse({
      station: STATION,
      observations,
      updatedAt: new Date().toISOString(),
      sourceUrl: "https://aviationweather.gov/data/api/",
    });
  } catch (error) {
    console.error("Airport METAR request failed:", error);
    return jsonResponse(
      { error: "No fue posible consultar las observaciones METAR del aeropuerto de Arequipa." },
      502,
    );
  }
}

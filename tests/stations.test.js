import assert from "node:assert/strict";
import test from "node:test";

import { onRequestGet } from "../functions/api/weather/stations.js";

test("airport station endpoint returns normalized recent SPQU METAR observations", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async (url, options) => {
    requestedUrl = String(url);
    assert.equal(options.headers.Accept, "application/json");
    return Response.json([
      {
        icaoId: "SPQU",
        reportTime: "2026-12-21T04:00:00Z",
        temp: 16,
        dewp: 6,
        wdir: 270,
        wspd: 4,
        visib: "6+",
        altim: 1028,
        cover: "CAVOK",
        rawOb: "METAR SPQU 210400Z 27004KT CAVOK 16/06 Q1028",
      },
      {
        icaoId: "SPQU",
        reportTime: "2026-12-21T03:00:00Z",
        temp: 15,
        dewp: 5,
        altim: 1027,
        visib: 10,
        rawOb: "METAR SPQU 210300Z 10SM 15/05 Q1027",
      },
    ]);
  };
  try {
    const response = await onRequestGet();
    assert.equal(response.status, 200);
    assert.match(requestedUrl, /ids=SPQU/);
    assert.match(requestedUrl, /hours=24/);
    const result = await response.json();
    assert.deepEqual(result.station, {
      id: "SPQU",
      name: "Aeropuerto Internacional Rodríguez Ballón",
      latitude: -16.341,
      longitude: -71.583,
      elevationMeters: 2527,
    });
    assert.deepEqual(result.observations, [
      {
        reportTime: "2026-12-21T04:00:00.000Z",
        temperatureC: 16,
        dewpointC: 6,
        qnhHpa: 1028,
        windDirectionDeg: 270,
        windSpeedKt: 4,
        visibility: "6+",
        sky: "CAVOK",
        raw: "METAR SPQU 210400Z 27004KT CAVOK 16/06 Q1028",
      },
      {
        reportTime: "2026-12-21T03:00:00.000Z",
        temperatureC: 15,
        dewpointC: 5,
        qnhHpa: 1027,
        windDirectionDeg: null,
        windSpeedKt: null,
        visibility: "10",
        sky: null,
        raw: "METAR SPQU 210300Z 10SM 15/05 Q1027",
      },
    ]);
    assert.equal(Number.isNaN(Date.parse(result.updatedAt)), false);
    assert.equal(result.sourceUrl, "https://aviationweather.gov/data/api/");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("airport station endpoint returns an empty list when no SPQU observations are available", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json([]);
  try {
    const response = await onRequestGet();
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).observations, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("airport station endpoint surfaces invalid upstream responses", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [] });
  try {
    const response = await onRequestGet();
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /METAR/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { onRequestGet } from "../functions/api/weather/archive.js";
import collector, { collectSnapshot } from "../workers/weather-collector.js";

function createArchiveDatabase() {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      const statement = { sql, values: [] };
      statements.push(statement);
      return {
        bind(...values) {
          statement.values = values;
          return {
            all: async () => {
              if (sql.includes("FROM metar_station_snapshots")) {
                return {
                  results: [
                    {
                      station_id: "SPQU",
                      snapshot_at: "2026-12-21T12:00:00Z",
                      department_id: "arequipa",
                      station_name: "Aeropuerto Rodríguez Ballón, PE",
                      temperature_c: 20,
                      dewpoint_c: 8,
                      pressure_hpa: 1020,
                      raw: "METAR SPQU",
                    },
                    {
                      station_id: "SPQU",
                      snapshot_at: "2026-12-21T11:00:00Z",
                      department_id: "arequipa",
                      station_name: "Aeropuerto Rodríguez Ballón, PE",
                      temperature_c: 10,
                      dewpoint_c: 5,
                      pressure_hpa: 1000,
                      raw: "METAR SPQU",
                    },
                  ],
                };
              }
              if (sql.includes("FROM metar_observations")) {
                return { results: [{ stationId: "SPQU", reportTime: "2026-12-21T12:00:00Z" }] };
              }
              return {
                results: [
                  {
                    snapshotAt: "2026-12-21T12:00:00Z",
                    departmentId: "arequipa",
                    stationId: "SP0001",
                    stationName: "La Pampilla",
                    available: 1,
                    temperatureC: 16,
                    temperatureMinC: 12,
                    temperatureMaxC: 20,
                  },
                ],
              };
            },
          };
        },
      };
    },
    async batch() {},
  };
}

test("archive GET rejects invalid dates and missing D1 binding", async () => {
  const missingDatabase = await onRequestGet({
    request: new Request("https://metquake.pages.dev/api/weather/archive"),
    env: {},
  });
  assert.equal(missingDatabase.status, 503);

  const invalidDate = await onRequestGet({
    request: new Request("https://metquake.pages.dev/api/weather/archive?date=2026-02-30"),
    env: { HISTORY_DB: createArchiveDatabase() },
  });
  assert.equal(invalidDate.status, 400);
});

test("archive GET returns source snapshots and daily METAR summaries", async () => {
  const response = await onRequestGet({
    request: new Request(
      "https://metquake.pages.dev/api/weather/archive?date=2026-12-21",
    ),
    env: { HISTORY_DB: createArchiveDatabase() },
  });

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.date, "2026-12-21");
  assert.equal(result.departments.length, 25);
  assert.deepEqual(result.departments.find(({ id }) => id === "arequipa").temperature, {
    average: 15,
    minimum: 10,
    minimumAt: "2026-12-21T11:00:00Z",
    maximum: 20,
    maximumAt: "2026-12-21T12:00:00Z",
    stationCount: 1,
    sampleCount: 2,
  });
  assert.equal(result.departments.find(({ id }) => id === "arequipa").pressure.average, 1010);
  assert.equal(result.senamhiSnapshots[0].departmentName, "Arequipa");
  assert.equal(result.senamhiSnapshots[0].available, true);
  assert.equal(result.snapshots[0].stationId, "SPQU");
  assert.equal(result.observations[0].stationId, "SPQU");
});

test("hourly collector queries all departments with bounded concurrency and batches data into D1", async () => {
  const database = createArchiveDatabase();
  let activeSenamhiRequests = 0;
  let maxSenamhiRequests = 0;
  let requests = 0;
  const fetchImpl = async (input) => {
    requests += 1;
    const url = new URL(input);
    if (url.hostname === "servicios.senamhi.gob.pe") {
      activeSenamhiRequests += 1;
      maxSenamhiRequests = Math.max(maxSenamhiRequests, activeSenamhiRequests);
      await new Promise((resolve) => setTimeout(resolve, 1));
      activeSenamhiRequests -= 1;
      return Response.json({
        status: true,
        data: {
          available: true,
          station: { stationId: "SP0001", name: "La Pampilla", distanceKm: 0.6 },
          date: "2026-12-21",
          time: "00:00",
          temperature: { value: 16 },
          minTemperature: { value: 12 },
          maxTemperature: { value: 20 },
          precipitation: { value: 0 },
          humidity: { value: 52 },
          windSpeed: { value: 3 },
          windDirection: { degrees: 90 },
        },
      });
    }
    assert.equal(url.hostname, "aviationweather.gov");
    assert.equal(url.searchParams.get("bbox"), "-19,-81,0,-68");
    return Response.json([
      {
        icaoId: "SPQU",
        name: "Aeropuerto Rodríguez Ballón, PE",
        rawOb: "METAR SPQU 210450Z 32002KT 15/06 Q1028",
        lat: -16.341,
        lon: -71.583,
        reportTime: "2026-12-21T04:50:00Z",
        temp: 15,
        dewp: 6,
        altim: 1028,
      },
      {
        icaoId: "SPQU",
        name: "Aeropuerto Rodríguez Ballón, PE",
        rawOb: "METAR SPQU 210350Z 32002KT 14/06 Q1027",
        lat: -16.341,
        lon: -71.583,
        reportTime: "2026-12-21T03:50:00Z",
        temp: 14,
        dewp: 6,
        altim: 1027,
      },
      {
        icaoId: "OTHER",
        name: "Unassigned station",
        rawOb: "METAR OTHER",
        lat: -16,
        lon: -71,
        reportTime: "2026-12-21T04:50:00Z",
      },
    ]);
  };
  const summary = await collectSnapshot(
    { HISTORY_DB: database },
    { now: new Date("2026-12-21T05:00:00Z"), fetchImpl },
  );

  assert.equal(summary.senamhi.queries, 25);
  assert.equal(summary.senamhi.available, 25);
  assert.equal(summary.senamhi.failed, 0);
  assert.deepEqual(summary.metar, { reportsSeen: 2, stationsCaptured: 1 });
  assert.equal(requests, 26);
  assert.equal(maxSenamhiRequests, 5);
  assert.equal(database.statements.length, 28);
  assert.equal(
    database.statements.filter((statement) =>
      statement.sql.includes("INSERT OR REPLACE INTO senamhi_station_snapshots"),
    ).length,
    25,
  );
  assert.equal(
    database.statements.filter((statement) =>
      statement.sql.includes("INSERT OR IGNORE INTO metar_station_snapshots"),
    ).length,
    1,
  );
  assert.equal(typeof collector.scheduled, "function");
});

test("collector archives failed regional lookups instead of dropping them", async () => {
  const database = createArchiveDatabase();
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.hostname === "servicios.senamhi.gob.pe") {
      if (url.searchParams.get("latitude") === "-6.2317") {
        return new Response("Unavailable", { status: 503 });
      }
      return Response.json({ status: true, data: { available: false } });
    }
    return Response.json([]);
  };

  const summary = await collectSnapshot(
    { HISTORY_DB: database },
    { now: new Date("2026-12-21T05:00:00Z"), fetchImpl },
  );
  const failedRegion = database.statements.find(
    (statement) =>
      statement.sql.includes("INSERT OR REPLACE INTO senamhi_station_snapshots") &&
      statement.values[2] === "amazonas",
  );

  assert.equal(summary.senamhi.queries, 25);
  assert.equal(summary.senamhi.failed, 1);
  assert.equal(failedRegion.values[5], 0);
  assert.match(failedRegion.values[18], /HTTP 503/);
});

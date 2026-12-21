import assert from "node:assert/strict";
import test from "node:test";

import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { onRequestGet } from "../functions/api/history.js";
import { onRequestPost } from "../functions/api/history/write.js";

function createDatabase() {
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
            all: async () => ({
              results: sql.includes("weather_readings")
                ? [{ id: "reading-1", temperatureMax: 20 }]
                : [],
            }),
            run: async () => ({ meta: { changes: 1 } }),
          };
        },
      };
    },
  };
}

async function createAccessCredentials() {
  const issuer = `https://test-${crypto.randomUUID()}.cloudflareaccess.com`;
  const audience = "metquake-test-audience";
  const kid = "metquake-test-key";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid,
    alg: "RS256",
    use: "sig",
  };
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  return {
    audience,
    issuer,
    token,
    withJwkResponse: async (callback) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (input) => {
        assert.equal(String(input), `${issuer}/cdn-cgi/access/certs`);
        return Response.json({ keys: [jwk] });
      };
      try {
        return await callback();
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  };
}

test("history GET rejects invalid filters and missing D1 binding", async () => {
  const missingDatabase = await onRequestGet({
    request: new Request("https://metquake.pages.dev/api/history"),
    env: {},
  });
  assert.equal(missingDatabase.status, 503);

  const invalidDate = await onRequestGet({
    request: new Request("https://metquake.pages.dev/api/history?from=2026-02-30"),
    env: { HISTORY_DB: createDatabase() },
  });
  assert.equal(invalidDate.status, 400);
});

test("history GET applies filters and returns the three history collections", async () => {
  const database = createDatabase();
  const response = await onRequestGet({
    request: new Request(
      "https://metquake.pages.dev/api/history?from=2026-01-01&to=2026-01-31&location=cayma&maxTemp=18&minTemp=4&eventType=storm&status=active&eventLocation=Cayma",
    ),
    env: { HISTORY_DB: database },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    readings: [{ id: "reading-1", temperatureMax: 20 }],
    events: [],
    activeEvents: [],
    limit: 500,
  });
  assert.equal(database.statements.length, 3);
  assert.deepEqual(database.statements[0].values, [
    "2026-01-01",
    "2026-01-31",
    "cayma",
    18,
    4,
  ]);
  assert.deepEqual(database.statements[1].values, [
    "2026-01-01",
    "2026-01-31",
    "storm",
    "active",
    "Cayma",
  ]);
});

test("history POST requires same-origin Cloudflare Access authentication", async () => {
  const database = createDatabase();
  const unauthenticated = await onRequestPost({
    request: new Request("https://metquake.pages.dev/api/history/write", {
      method: "POST",
      headers: {
        Origin: "https://metquake.pages.dev",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "event" }),
    }),
    env: {
      HISTORY_DB: database,
      ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
      ACCESS_AUD: "metquake-test-audience",
    },
  });
  assert.equal(unauthenticated.status, 401);

  const wrongOrigin = await onRequestPost({
    request: new Request("https://metquake.pages.dev/api/history/write", {
      method: "POST",
      headers: { Origin: "https://example.com" },
      body: "{}",
    }),
    env: { HISTORY_DB: database },
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(database.statements.length, 0);
});

test("history POST validates readings and stores a JWT-authorized event", async () => {
  const credentials = await createAccessCredentials();
  const database = createDatabase();
  const env = {
    HISTORY_DB: database,
    ACCESS_TEAM_DOMAIN: credentials.issuer,
    ACCESS_AUD: credentials.audience,
  };
  const makeRequest = (body) =>
    new Request("https://metquake.pages.dev/api/history/write", {
      method: "POST",
      headers: {
        Origin: "https://metquake.pages.dev",
        "Content-Type": "application/json",
        "cf-access-jwt-assertion": credentials.token,
      },
      body: JSON.stringify(body),
    });

  await credentials.withJwkResponse(async () => {
    const invalidReading = await onRequestPost({
      request: makeRequest({
        action: "reading",
        reading: {
          date: "2026-01-01",
          locationId: "cayma",
          temperature: 20,
          temperatureMin: 10,
          temperatureMax: 25,
          humidity: 150,
          humidityMin: 30,
          humidityMax: 80,
          pressure: 800,
          pressureMin: 790,
          pressureMax: 810,
          rain: 0,
        },
      }),
      env,
    });
    assert.equal(invalidReading.status, 400);

    const savedEvent = await onRequestPost({
      request: makeRequest({
        action: "event",
        event: {
          type: "storm",
          location: "Cayma",
          severity: "warning",
          description: "Tormenta reportada por el equipo.",
        },
      }),
      env,
    });
    assert.equal(savedEvent.status, 201);
    assert.deepEqual(database.statements[0].values.slice(1, 5), [
      "storm",
      "Cayma",
      "warning",
      "Tormenta reportada por el equipo.",
    ]);
  });
});

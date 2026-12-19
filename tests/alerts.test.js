import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchActiveAlerts,
  getSenamhiUrl,
  SENAMHI_DEPARTMENTS,
} from "../src/alerts.js";

test("supports only known SENAMHI department identifiers", () => {
  assert.equal(SENAMHI_DEPARTMENTS.has("lima"), true);
  assert.equal(
    getSenamhiUrl("arequipa"),
    "https://servicios.senamhi.gob.pe/api/risks/weather-warnings?departmentId=04",
  );
  assert.throws(() => getSenamhiUrl("unknown"), /Unsupported SENAMHI department/);
});

test("loads current SENAMHI alerts from the official API and filters them by active dates", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async (url, init) => {
    requestedUrl = String(url);
    assert.equal(init.headers.Accept, "application/json");
    return Response.json({
      status: true,
      data: [
        {
          id: 29469,
          number: 526,
          title: "INCREMENTO DE TEMPERATURA NOCTURNA EN LA COSTA Y SIERRA",
          status: "Vigente",
          cancelled: false,
          startDate: "19/12/2026 00:00 horas",
          endDate: "22/12/2026 23:59 horas",
          level: { code: 4, name: "Extrema" },
        },
        {
          id: 29460,
          number: 517,
          title: "Aviso ya finalizado",
          status: "Vigente",
          cancelled: false,
          startDate: "15/12/2026 00:00 horas",
          endDate: "18/12/2026 23:59 horas",
          level: { code: 2, name: "Moderada" },
        },
        {
          id: 29461,
          number: 518,
          title: "Aviso cancelado",
          status: "Vigente",
          cancelled: true,
          startDate: "19/12/2026 00:00 horas",
          endDate: "22/12/2026 23:59 horas",
          level: { code: 3, name: "Fuerte" },
        },
      ],
    });
  };
  try {
    const result = await fetchActiveAlerts(
      "arequipa",
      new Date("2026-12-19T13:00:00.000Z"),
    );
    assert.equal(requestedUrl, getSenamhiUrl("arequipa"));
    assert.equal(result.verification, "complete");
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.alerts, [{
      number: "526",
      title: "INCREMENTO DE TEMPERATURA NOCTURNA EN LA COSTA Y SIERRA",
      severity: "ROJO",
      start_date: "2026-12-19",
      end_date: "2026-12-22",
      url: "https://observatorio.senamhi.gob.pe/gestion-riesgo-desastres/avisos-meteorologicos/29469",
      status: "Vigente",
      cancelled: false,
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reports invalid SENAMHI API responses instead of treating them as no alerts", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ status: true, data: null });
  try {
    await assert.rejects(fetchActiveAlerts("arequipa"), /invalid weather-warning response/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

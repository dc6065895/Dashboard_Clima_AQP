export const SENAMHI_API_URL = "https://servicios.senamhi.gob.pe/api/risks/weather-warnings";
export const SENAMHI_WARNING_URL =
  "https://observatorio.senamhi.gob.pe/gestion-riesgo-desastres/avisos-meteorologicos";

const SENAMHI_DEPARTMENT_IDS = {
  amazonas: "01",
  ancash: "02",
  apurimac: "03",
  arequipa: "04",
  ayacucho: "05",
  cajamarca: "06",
  callao: "07",
  cusco: "08",
  huancavelica: "09",
  huanuco: "10",
  ica: "11",
  junin: "12",
  "la-libertad": "13",
  lambayeque: "14",
  lima: "15",
  loreto: "16",
  "madre-de-dios": "17",
  moquegua: "18",
  pasco: "19",
  piura: "20",
  puno: "21",
  "san-martin": "22",
  tacna: "23",
  tumbes: "24",
  ucayali: "25",
};

export const SENAMHI_DEPARTMENTS = new Set(Object.keys(SENAMHI_DEPARTMENT_IDS));

export function getSenamhiUrl(department = "arequipa") {
  if (!SENAMHI_DEPARTMENTS.has(department)) {
    throw new Error(`Unsupported SENAMHI department: ${department}`);
  }
  const url = new URL(SENAMHI_API_URL);
  url.searchParams.set("departmentId", SENAMHI_DEPARTMENT_IDS[department]);
  return url.toString();
}

function limaDate(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "ClimaSur/1.0 (public weather dashboard)",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`SENAMHI responded HTTP ${response.status}`);
  return response.json();
}

function parseSENAMHIDate(value) {
  const match = String(value).match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (!match) throw new Error(`SENAMHI returned an invalid warning date: ${value}`);
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) {
    throw new Error(`SENAMHI returned an invalid warning date: ${value}`);
  }
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function normalizeWarning(warning) {
  if (
    !warning ||
    warning.id === null ||
    warning.id === undefined ||
    !warning.number ||
    !warning.title ||
    !warning.level?.code
  ) {
    throw new Error("SENAMHI returned an incomplete weather warning.");
  }
  const severityByCode = {
    1: "AMARILLO",
    2: "AMARILLO",
    3: "NARANJA",
    4: "ROJO",
  };
  const severity = severityByCode[warning.level.code];
  if (!severity) {
    throw new Error(`SENAMHI returned an unsupported warning level: ${warning.level.code}`);
  }
  return {
    number: String(warning.number),
    title: warning.title,
    severity,
    start_date: parseSENAMHIDate(warning.startDate),
    end_date: parseSENAMHIDate(warning.endDate),
    url: `${SENAMHI_WARNING_URL}/${encodeURIComponent(warning.id)}`,
    status: warning.status,
    cancelled: warning.cancelled === true,
  };
}

export async function fetchActiveAlerts(department = "arequipa", now = new Date()) {
  const sourceUrl = getSenamhiUrl(department);
  const response = await fetchJson(sourceUrl);
  if (response?.status !== true || !Array.isArray(response.data)) {
    throw new Error("SENAMHI returned an invalid weather-warning response.");
  }
  const today = limaDate(now);
  const alerts = response.data
    .map(normalizeWarning)
    .filter((bulletin) =>
      bulletin.status?.toLocaleLowerCase("es") === "vigente" &&
      !bulletin.cancelled &&
      bulletin.start_date <= today &&
      bulletin.end_date >= today
    );
  alerts.sort(
    (left, right) =>
      left.end_date.localeCompare(right.end_date) ||
      Number(left.number) - Number(right.number),
  );
  return {
    alerts,
    updated_at: now.toISOString(),
    source_url: sourceUrl,
    verification: "complete",
    warnings: [],
  };
}

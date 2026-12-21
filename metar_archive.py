"""Local hourly archive of available Peruvian METAR observations."""

from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
from threading import Event, Thread
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo
import json
import logging
import math
import sqlite3


ROOT = Path(__file__).resolve().parent
DATABASE_PATH = ROOT / "data" / "metquake_history.sqlite3"
PERU_TIME = ZoneInfo("America/Lima")
METAR_API = "https://aviationweather.gov/api/data/metar"
METAR_BOUNDS = (-19, -81, 0, -68)
SENAMHI_CURRENT_WEATHER_API = (
    "https://servicios.senamhi.gob.pe/api/station/stations/current-weather"
)

DEPARTMENTS = (
    ("amazonas", "Amazonas"),
    ("ancash", "Áncash"),
    ("apurimac", "Apurímac"),
    ("arequipa", "Arequipa"),
    ("ayacucho", "Ayacucho"),
    ("cajamarca", "Cajamarca"),
    ("callao", "Callao"),
    ("cusco", "Cusco"),
    ("huancavelica", "Huancavelica"),
    ("huanuco", "Huánuco"),
    ("ica", "Ica"),
    ("junin", "Junín"),
    ("la-libertad", "La Libertad"),
    ("lambayeque", "Lambayeque"),
    ("lima", "Lima"),
    ("loreto", "Loreto"),
    ("madre-de-dios", "Madre de Dios"),
    ("moquegua", "Moquegua"),
    ("pasco", "Pasco"),
    ("piura", "Piura"),
    ("puno", "Puno"),
    ("san-martin", "San Martín"),
    ("tacna", "Tacna"),
    ("tumbes", "Tumbes"),
    ("ucayali", "Ucayali"),
)
DEPARTMENT_NAMES = dict(DEPARTMENTS)
# The public current-weather endpoint resolves each point to the nearest
# reporting station; the returned station and distance are always archived.
SENAMHI_REGIONAL_POINTS = {
    "amazonas": (-6.2317, -77.8690),
    "ancash": (-9.5278, -77.5278),
    "apurimac": (-13.6339, -72.8814),
    "arequipa": (-16.4090, -71.5370),
    "ayacucho": (-13.1631, -74.2236),
    "cajamarca": (-7.1617, -78.5128),
    "callao": (-12.0566, -77.1181),
    "cusco": (-13.5319, -71.9675),
    "huancavelica": (-12.7866, -74.9769),
    "huanuco": (-9.9306, -76.2422),
    "ica": (-14.0678, -75.7286),
    "junin": (-12.0651, -75.2049),
    "la-libertad": (-8.1116, -79.0288),
    "lambayeque": (-6.7714, -79.8409),
    "lima": (-12.0464, -77.0428),
    "loreto": (-3.7491, -73.2538),
    "madre-de-dios": (-12.5933, -69.1891),
    "moquegua": (-17.1939, -70.9333),
    "pasco": (-10.6833, -76.2667),
    "piura": (-5.1945, -80.6328),
    "puno": (-15.8402, -70.0219),
    "san-martin": (-6.0342, -76.9717),
    "tacna": (-18.0066, -70.2463),
    "tumbes": (-3.5669, -80.4515),
    "ucayali": (-8.3791, -74.5539),
}

# Station-to-department assignments are limited to airports verified in NOAA's
# current Peru METAR response. New stations are archived as unassigned.
STATION_DEPARTMENTS = {
    "SPCL": "ucayali",
    "SPHI": "lambayeque",
    "SPHO": "ayacucho",
    "SPJC": "callao",
    "SPJJ": "junin",
    "SPJL": "puno",
    "SPJR": "cajamarca",
    "SPME": "tumbes",
    "SPQT": "loreto",
    "SPQU": "arequipa",
    "SPRU": "la-libertad",
    "SPSO": "ica",
    "SPST": "san-martin",
    "SPTU": "madre-de-dios",
    "SPZO": "cusco",
}

LOGGER = logging.getLogger("metquake.metar_archive")
_stop_scheduler = Event()


def _finite_number(value):
    return (
        float(value)
        if isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        else None
    )


def _parse_utc(value):
    if not isinstance(value, str):
        raise ValueError("METAR report is missing its report time")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("METAR report time must include a timezone")
    return parsed.astimezone(timezone.utc)


def _utc_iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _local_date(value):
    return value.astimezone(PERU_TIME).date().isoformat()


def initialize_database(database_path=DATABASE_PATH):
    database_path = Path(database_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(database_path, timeout=30)) as database:
        database.executescript(
            """
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS metar_observations (
              station_id TEXT NOT NULL,
              report_time TEXT NOT NULL,
              department_id TEXT,
              station_name TEXT NOT NULL,
              latitude REAL NOT NULL,
              longitude REAL NOT NULL,
              temperature_c REAL,
              dewpoint_c REAL,
              pressure_hpa REAL,
              wind_direction_deg REAL,
              wind_speed_kt REAL,
              visibility TEXT,
              sky TEXT,
              raw TEXT NOT NULL,
              captured_at TEXT NOT NULL,
              observation_date TEXT NOT NULL,
              PRIMARY KEY (station_id, report_time)
            );
            CREATE INDEX IF NOT EXISTS metar_observations_date
              ON metar_observations (observation_date, report_time);
            CREATE TABLE IF NOT EXISTS metar_station_snapshots (
              station_id TEXT NOT NULL,
              snapshot_at TEXT NOT NULL,
              report_time TEXT NOT NULL,
              observation_date TEXT NOT NULL,
              department_id TEXT,
              station_name TEXT NOT NULL,
              temperature_c REAL,
              dewpoint_c REAL,
              pressure_hpa REAL,
              raw TEXT NOT NULL,
              PRIMARY KEY (station_id, snapshot_at)
            );
            CREATE INDEX IF NOT EXISTS metar_snapshots_date_department
              ON metar_station_snapshots (observation_date, department_id);
            CREATE TABLE IF NOT EXISTS senamhi_station_snapshots (
              snapshot_at TEXT NOT NULL,
              capture_date TEXT NOT NULL,
              department_id TEXT NOT NULL,
              query_latitude REAL NOT NULL,
              query_longitude REAL NOT NULL,
              available INTEGER NOT NULL,
              station_id TEXT,
              station_name TEXT,
              station_distance_km REAL,
              observation_date TEXT,
              observation_time TEXT,
              temperature_c REAL,
              temperature_min_c REAL,
              temperature_max_c REAL,
              precipitation_mm_h REAL,
              humidity_pct REAL,
              wind_speed_kmh REAL,
              wind_direction_deg REAL,
              error TEXT,
              raw TEXT NOT NULL,
              PRIMARY KEY (snapshot_at, department_id)
            );
            CREATE INDEX IF NOT EXISTS senamhi_snapshots_date_department
              ON senamhi_station_snapshots (capture_date, department_id, snapshot_at);
            """
        )
        database.commit()


def fetch_metar_payload():
    query = urlencode(
        {
            "bbox": ",".join(str(value) for value in METAR_BOUNDS),
            "format": "json",
            "hours": 3,
        }
    )
    request = Request(
        f"{METAR_API}?{query}",
        headers={
            "Accept": "application/json",
            "User-Agent": "Metquake/1.0 (local weather observation archive)",
        },
    )
    with urlopen(request, timeout=20) as response:
        if response.status != 200:
            raise URLError(f"Aviation Weather Center respondió HTTP {response.status}")
        payload = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload, list):
        raise ValueError("Aviation Weather Center devolvió una respuesta METAR no válida")
    return payload


def fetch_senamhi_current_weather(department_id):
    latitude, longitude = SENAMHI_REGIONAL_POINTS[department_id]
    query = urlencode({"latitude": latitude, "longitude": longitude})
    request = Request(
        f"{SENAMHI_CURRENT_WEATHER_API}?{query}",
        headers={
            "Accept": "application/json",
            "User-Agent": "Metquake/1.0 (local SENAMHI observation archive)",
        },
    )
    with urlopen(request, timeout=20) as response:
        if response.status != 200:
            raise URLError(f"SENAMHI respondió HTTP {response.status}")
        payload = json.loads(response.read().decode("utf-8"))
    if not isinstance(payload, dict) or payload.get("status") is not True:
        raise ValueError(f"SENAMHI devolvió una respuesta inválida para {department_id}")
    return payload


def _senamhi_value(data, key):
    metric = data.get(key)
    if not isinstance(metric, dict):
        return None
    return _finite_number(metric.get("value"))


def _senamhi_error_record(department_id, snapshot_at, capture_date, error):
    latitude, longitude = SENAMHI_REGIONAL_POINTS[department_id]
    error_message = str(error).strip()[:300] or type(error).__name__
    return {
        "snapshotAt": snapshot_at,
        "captureDate": capture_date,
        "departmentId": department_id,
        "departmentName": DEPARTMENT_NAMES[department_id],
        "queryLatitude": latitude,
        "queryLongitude": longitude,
        "available": False,
        "stationId": None,
        "stationName": None,
        "stationDistanceKm": None,
        "observationDate": None,
        "observationTime": None,
        "temperatureC": None,
        "temperatureMinC": None,
        "temperatureMaxC": None,
        "precipitationMmH": None,
        "humidityPct": None,
        "windSpeedKmh": None,
        "windDirectionDeg": None,
        "error": error_message,
        "raw": json.dumps({"error": error_message}, ensure_ascii=False),
    }


def _normalize_senamhi_response(department_id, response, snapshot_at, capture_date):
    if not isinstance(response, dict) or response.get("status") is not True:
        raise ValueError(f"SENAMHI devolvió una respuesta inválida para {department_id}")
    data = response.get("data")
    if not isinstance(data, dict):
        raise ValueError(f"SENAMHI no devolvió datos para {department_id}")
    station = data.get("station")
    if station is not None and not isinstance(station, dict):
        raise ValueError(f"SENAMHI devolvió una estación inválida para {department_id}")
    station = station or {}
    location = data.get("location")
    if location is not None and not isinstance(location, dict):
        raise ValueError(f"SENAMHI devolvió una ubicación inválida para {department_id}")
    latitude, longitude = SENAMHI_REGIONAL_POINTS[department_id]
    available = data.get("available") is True
    return {
        "snapshotAt": snapshot_at,
        "captureDate": capture_date,
        "departmentId": department_id,
        "departmentName": DEPARTMENT_NAMES[department_id],
        "queryLatitude": latitude,
        "queryLongitude": longitude,
        "available": available,
        "stationId": str(station["stationId"]) if station.get("stationId") is not None else None,
        "stationName": station.get("name") if isinstance(station.get("name"), str) else None,
        "stationDistanceKm": _finite_number(station.get("distanceKm")),
        "observationDate": data.get("date") if isinstance(data.get("date"), str) else None,
        "observationTime": data.get("time") if isinstance(data.get("time"), str) else None,
        "temperatureC": _senamhi_value(data, "temperature"),
        "temperatureMinC": _senamhi_value(data, "minTemperature"),
        "temperatureMaxC": _senamhi_value(data, "maxTemperature"),
        "precipitationMmH": _senamhi_value(data, "precipitation"),
        "humidityPct": _senamhi_value(data, "humidity"),
        "windSpeedKmh": _senamhi_value(data, "windSpeed"),
        "windDirectionDeg": _finite_number((data.get("windDirection") or {}).get("degrees"))
        if isinstance(data.get("windDirection"), dict)
        else None,
        "error": None,
        "raw": json.dumps(response, ensure_ascii=False, separators=(",", ":")),
    }


def collect_senamhi_snapshot(
    database_path=DATABASE_PATH,
    fetcher=fetch_senamhi_current_weather,
    now=None,
):
    captured_at = now or datetime.now(timezone.utc)
    if captured_at.tzinfo is None:
        raise ValueError("Capture time must include a timezone")
    captured_at = captured_at.astimezone(timezone.utc)
    snapshot_at = _utc_iso(captured_at)
    capture_date = _local_date(captured_at)
    records = {}

    with ThreadPoolExecutor(max_workers=5) as executor:
        requests = {
            executor.submit(fetcher, department_id): department_id
            for department_id, _ in DEPARTMENTS
        }
        for future in as_completed(requests):
            department_id = requests[future]
            try:
                response = future.result()
                records[department_id] = _normalize_senamhi_response(
                    department_id, response, snapshot_at, capture_date
                )
            except (OSError, TimeoutError, ValueError, TypeError, UnicodeError) as error:
                LOGGER.warning("SENAMHI query failed for %s: %s", department_id, error)
                records[department_id] = _senamhi_error_record(
                    department_id, snapshot_at, capture_date, error
                )

    initialize_database(database_path)
    with closing(sqlite3.connect(database_path, timeout=30)) as database:
        database.executemany(
            """
            INSERT OR REPLACE INTO senamhi_station_snapshots (
              snapshot_at, capture_date, department_id, query_latitude,
              query_longitude, available, station_id, station_name,
              station_distance_km, observation_date, observation_time,
              temperature_c, temperature_min_c, temperature_max_c,
              precipitation_mm_h, humidity_pct, wind_speed_kmh,
              wind_direction_deg, error, raw
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    record["snapshotAt"],
                    record["captureDate"],
                    record["departmentId"],
                    record["queryLatitude"],
                    record["queryLongitude"],
                    int(record["available"]),
                    record["stationId"],
                    record["stationName"],
                    record["stationDistanceKm"],
                    record["observationDate"],
                    record["observationTime"],
                    record["temperatureC"],
                    record["temperatureMinC"],
                    record["temperatureMaxC"],
                    record["precipitationMmH"],
                    record["humidityPct"],
                    record["windSpeedKmh"],
                    record["windDirectionDeg"],
                    record["error"],
                    record["raw"],
                )
                for record in records.values()
            ],
        )
        database.commit()
    available = sum(record["available"] for record in records.values())
    return {
        "queries": len(records),
        "available": available,
        "failed": len(records) - available,
        "capturedAt": snapshot_at,
    }


def _normalize_report(report):
    if not isinstance(report, dict):
        raise ValueError("Aviation Weather Center devolvió un informe METAR no válido")
    station_id = report.get("icaoId")
    name = report.get("name")
    raw = report.get("rawOb")
    latitude = _finite_number(report.get("lat"))
    longitude = _finite_number(report.get("lon"))
    report_time = _parse_utc(report.get("reportTime"))
    if (
        not isinstance(station_id, str)
        or not station_id.startswith("SP")
        or not isinstance(name, str)
        or not name.endswith(", PE")
        or not isinstance(raw, str)
        or latitude is None
        or longitude is None
        or not (METAR_BOUNDS[0] <= latitude <= METAR_BOUNDS[2])
        or not (METAR_BOUNDS[1] <= longitude <= METAR_BOUNDS[3])
    ):
        return None
    visibility = report.get("visib")
    if isinstance(visibility, (int, float)) and not isinstance(visibility, bool):
        visibility = str(visibility) if math.isfinite(visibility) else None
    elif not isinstance(visibility, str):
        visibility = None
    sky = report.get("cover")
    return {
        "stationId": station_id,
        "departmentId": STATION_DEPARTMENTS.get(station_id),
        "stationName": name,
        "latitude": latitude,
        "longitude": longitude,
        "reportTime": _utc_iso(report_time),
        "observationDate": _local_date(report_time),
        "temperatureC": _finite_number(report.get("temp")),
        "dewpointC": _finite_number(report.get("dewp")),
        "pressureHpa": _finite_number(report.get("altim")),
        "windDirectionDeg": _finite_number(report.get("wdir")),
        "windSpeedKt": _finite_number(report.get("wspd")),
        "visibility": visibility,
        "sky": sky if isinstance(sky, str) else None,
        "raw": raw,
    }


def collect_metar_snapshot(database_path=DATABASE_PATH, fetcher=fetch_metar_payload, now=None):
    captured_at = now or datetime.now(timezone.utc)
    if captured_at.tzinfo is None:
        raise ValueError("Capture time must include a timezone")
    captured_at = captured_at.astimezone(timezone.utc)
    normalized = [
        item
        for item in (_normalize_report(report) for report in fetcher())
        if item is not None
    ]
    latest_by_station = {}
    for observation in normalized:
        current = latest_by_station.get(observation["stationId"])
        if current is None or observation["reportTime"] > current["reportTime"]:
            latest_by_station[observation["stationId"]] = observation

    initialize_database(database_path)
    captured_iso = _utc_iso(captured_at)
    observation_date = _local_date(captured_at)
    with closing(sqlite3.connect(database_path, timeout=30)) as database:
        database.executemany(
            """
            INSERT OR IGNORE INTO metar_observations (
              station_id, report_time, department_id, station_name, latitude,
              longitude, temperature_c, dewpoint_c, pressure_hpa,
              wind_direction_deg, wind_speed_kt, visibility, sky, raw,
              captured_at, observation_date
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    item["stationId"],
                    item["reportTime"],
                    item["departmentId"],
                    item["stationName"],
                    item["latitude"],
                    item["longitude"],
                    item["temperatureC"],
                    item["dewpointC"],
                    item["pressureHpa"],
                    item["windDirectionDeg"],
                    item["windSpeedKt"],
                    item["visibility"],
                    item["sky"],
                    item["raw"],
                    captured_iso,
                    item["observationDate"],
                )
                for item in normalized
            ],
        )
        database.executemany(
            """
            INSERT OR IGNORE INTO metar_station_snapshots (
              station_id, snapshot_at, report_time, observation_date,
              department_id, station_name, temperature_c, dewpoint_c,
              pressure_hpa, raw
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    item["stationId"],
                    captured_iso,
                    item["reportTime"],
                    observation_date,
                    item["departmentId"],
                    item["stationName"],
                    item["temperatureC"],
                    item["dewpointC"],
                    item["pressureHpa"],
                    item["raw"],
                )
                for item in latest_by_station.values()
            ],
        )
        database.commit()
    return {
        "reportsSeen": len(normalized),
        "stationsCaptured": len(latest_by_station),
        "capturedAt": captured_iso,
    }


def _metric_summary(samples):
    by_station = {}
    all_samples = []
    for station_id, value, timestamp in samples:
        if value is None:
            continue
        by_station.setdefault(station_id, []).append(value)
        all_samples.append((value, timestamp))
    if not all_samples:
        return {
            "average": None,
            "minimum": None,
            "minimumAt": None,
            "maximum": None,
            "maximumAt": None,
            "stationCount": 0,
            "sampleCount": 0,
        }
    minimum_value = min(value for value, _ in all_samples)
    maximum_value = max(value for value, _ in all_samples)
    minimum_at = min(timestamp for value, timestamp in all_samples if value == minimum_value)
    maximum_at = min(timestamp for value, timestamp in all_samples if value == maximum_value)
    station_averages = [sum(values) / len(values) for values in by_station.values()]
    return {
        "average": sum(station_averages) / len(station_averages),
        "minimum": minimum_value,
        "minimumAt": minimum_at,
        "maximum": maximum_value,
        "maximumAt": maximum_at,
        "stationCount": len(by_station),
        "sampleCount": len(all_samples),
    }


def get_daily_archive(day, database_path=DATABASE_PATH):
    try:
        parsed_date = date.fromisoformat(day)
    except (TypeError, ValueError) as error:
        raise ValueError("La fecha solicitada no es válida.") from error
    if parsed_date.isoformat() != day:
        raise ValueError("La fecha solicitada no es válida.")
    initialize_database(database_path)

    with closing(sqlite3.connect(database_path, timeout=30)) as database:
        database.row_factory = sqlite3.Row
        rows = database.execute(
            """
            SELECT station_id, snapshot_at, department_id, station_name,
              temperature_c, dewpoint_c, pressure_hpa, raw
            FROM metar_station_snapshots
            WHERE observation_date = ?
            ORDER BY snapshot_at DESC, station_id
            LIMIT 2000
            """,
            (day,),
        ).fetchall()
        observations = database.execute(
            """
            SELECT station_id AS stationId, report_time AS reportTime,
              department_id AS departmentId, station_name AS stationName,
              temperature_c AS temperatureC, dewpoint_c AS dewpointC,
              pressure_hpa AS pressureHpa, raw
            FROM metar_observations
            WHERE observation_date = ?
            ORDER BY report_time DESC, station_id
            LIMIT 500
            """,
            (day,),
        ).fetchall()
        senamhi_rows = database.execute(
            """
            SELECT snapshot_at AS snapshotAt, department_id AS departmentId,
              query_latitude AS queryLatitude, query_longitude AS queryLongitude,
              available, station_id AS stationId, station_name AS stationName,
              station_distance_km AS stationDistanceKm,
              observation_date AS observationDate, observation_time AS observationTime,
              temperature_c AS temperatureC, temperature_min_c AS temperatureMinC,
              temperature_max_c AS temperatureMaxC,
              precipitation_mm_h AS precipitationMmH,
              humidity_pct AS humidityPct, wind_speed_kmh AS windSpeedKmh,
              wind_direction_deg AS windDirectionDeg, error
            FROM senamhi_station_snapshots
            WHERE capture_date = ?
            ORDER BY snapshot_at DESC, department_id
            LIMIT 2000
            """,
            (day,),
        ).fetchall()

    grouped = {department_id: [] for department_id, _ in DEPARTMENTS}
    for row in rows:
        if row["department_id"] in grouped:
            grouped[row["department_id"]].append(row)

    departments = []
    for department_id, name in DEPARTMENTS:
        samples = grouped[department_id]
        temperature = _metric_summary(
            [(row["station_id"], row["temperature_c"], row["snapshot_at"]) for row in samples]
        )
        pressure = _metric_summary(
            [(row["station_id"], row["pressure_hpa"], row["snapshot_at"]) for row in samples]
        )
        departments.append(
            {
                "id": department_id,
                "name": name,
                "stationCount": len({row["station_id"] for row in samples}),
                "sampleCount": len(samples),
                "temperature": temperature,
                "pressure": pressure,
            }
        )

    return {
        "date": day,
        "departments": departments,
        "observations": [dict(row) for row in observations],
        "senamhiSnapshots": [
            {
                **dict(row),
                "departmentName": DEPARTMENT_NAMES[row["departmentId"]],
                "available": bool(row["available"]),
            }
            for row in senamhi_rows
        ],
        "snapshots": [
            {
                "stationId": row["station_id"],
                "snapshotAt": row["snapshot_at"],
                "departmentId": row["department_id"],
                "departmentName": DEPARTMENT_NAMES.get(row["department_id"], "Sin asignar"),
                "stationName": row["station_name"],
                "temperatureC": row["temperature_c"],
                "dewpointC": row["dewpoint_c"],
                "pressureHpa": row["pressure_hpa"],
                "raw": row["raw"],
            }
            for row in rows
        ],
        "sourceUrl": "https://aviationweather.gov/data/api/",
        "updatedAt": rows[0]["snapshot_at"] if rows else None,
    }


def run_hourly_archiver():
    LOGGER.info("Iniciando captura horaria local de observaciones METAR y SENAMHI")
    while not _stop_scheduler.is_set():
        captured_at = datetime.now(timezone.utc)
        try:
            senamhi_result = collect_senamhi_snapshot(now=captured_at)
            LOGGER.info(
                "Captura SENAMHI completada: %s consultas, %s regiones disponibles, %s con error (%s)",
                senamhi_result["queries"],
                senamhi_result["available"],
                senamhi_result["failed"],
                senamhi_result["capturedAt"],
            )
        except (OSError, TimeoutError, ValueError, TypeError, UnicodeError, sqlite3.Error):
            LOGGER.exception("Falló la captura SENAMHI; se reintentará en el siguiente ciclo")
        try:
            metar_result = collect_metar_snapshot(now=captured_at)
            LOGGER.info(
                "Captura METAR completada: %s estaciones, %s informes observados (%s)",
                metar_result["stationsCaptured"],
                metar_result["reportsSeen"],
                metar_result["capturedAt"],
            )
        except (OSError, TimeoutError, ValueError, TypeError, UnicodeError, sqlite3.Error):
            LOGGER.exception("Falló la captura METAR; se reintentará en el siguiente ciclo")
        now = datetime.now(timezone.utc)
        next_hour = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        wait_seconds = max(1, (next_hour - now).total_seconds())
        if _stop_scheduler.wait(wait_seconds):
            return


def start_hourly_archiver():
    thread = Thread(target=run_hourly_archiver, name="metquake-metar-archiver", daemon=True)
    thread.start()
    return thread

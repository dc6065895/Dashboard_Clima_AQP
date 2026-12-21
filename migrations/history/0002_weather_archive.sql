CREATE TABLE IF NOT EXISTS senamhi_station_snapshots (
  snapshot_at TEXT NOT NULL,
  capture_date TEXT NOT NULL,
  department_id TEXT NOT NULL,
  query_latitude REAL NOT NULL,
  query_longitude REAL NOT NULL,
  available INTEGER NOT NULL CHECK (available IN (0, 1)),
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
  PRIMARY KEY (snapshot_at, department_id)
);

CREATE INDEX IF NOT EXISTS senamhi_snapshots_date_department
  ON senamhi_station_snapshots (capture_date, department_id, snapshot_at);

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

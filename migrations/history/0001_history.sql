CREATE TABLE IF NOT EXISTS weather_readings (
  id TEXT PRIMARY KEY NOT NULL,
  recorded_at TEXT NOT NULL,
  observation_date TEXT NOT NULL,
  location_id TEXT NOT NULL CHECK (location_id IN ('cerro-colorado', 'yanahuara', 'cayma', 'periferia')),
  location TEXT NOT NULL,
  temperature_current REAL NOT NULL CHECK (temperature_current BETWEEN -100 AND 70),
  temperature_min REAL NOT NULL CHECK (temperature_min BETWEEN -100 AND 70),
  temperature_max REAL NOT NULL CHECK (temperature_max BETWEEN -100 AND 70),
  humidity_current REAL NOT NULL CHECK (humidity_current BETWEEN 0 AND 100),
  humidity_min REAL NOT NULL CHECK (humidity_min BETWEEN 0 AND 100),
  humidity_max REAL NOT NULL CHECK (humidity_max BETWEEN 0 AND 100),
  pressure_current REAL NOT NULL CHECK (pressure_current BETWEEN 500 AND 1100),
  pressure_min REAL NOT NULL CHECK (pressure_min BETWEEN 500 AND 1100),
  pressure_max REAL NOT NULL CHECK (pressure_max BETWEEN 500 AND 1100),
  rain_mm REAL NOT NULL CHECK (rain_mm BETWEEN 0 AND 10000)
);

CREATE INDEX IF NOT EXISTS weather_readings_date_location
  ON weather_readings (observation_date, location_id);

CREATE TABLE IF NOT EXISTS hazard_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('flood', 'storm', 'huayco', 'tornado', 'tropical', 'seismic', 'volcano', 'tide', 'other')),
  location TEXT NOT NULL CHECK (length(location) BETWEEN 1 AND 80),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'closed')),
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS hazard_events_status_created
  ON hazard_events (status, created_at);

CREATE INDEX IF NOT EXISTS hazard_events_type_created
  ON hazard_events (event_type, created_at);

import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from metar_archive import (
    DEPARTMENTS,
    collect_metar_snapshot,
    collect_senamhi_snapshot,
    get_daily_archive,
)


class MetarArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database_path = Path(self.temp_dir.name) / "archive.sqlite3"

    def tearDown(self):
        self.temp_dir.cleanup()

    def make_report(self, station_id, name, report_time, temperature, pressure):
        return {
            "icaoId": station_id,
            "name": name,
            "reportTime": report_time,
            "lat": -16.341 if station_id == "SPQU" else -12.024,
            "lon": -71.583 if station_id == "SPQU" else -77.113,
            "temp": temperature,
            "dewp": 5,
            "altim": pressure,
            "rawOb": f"METAR {station_id} 041200Z 10KT 16/05 Q{pressure}",
        }

    def test_collection_archives_reports_and_hourly_station_snapshots(self):
        reports = [
            self.make_report("SPQU", "Arequipa/Ballon Intl, AR, PE", "2026-04-04T12:00:00Z", 16, 1028),
            self.make_report("SPQU", "Arequipa/Ballon Intl, AR, PE", "2026-04-04T13:00:00Z", 18, 1027),
            self.make_report("SPJC", "Lima/Chávez Intl, LI, PE", "2026-04-04T13:00:00Z", 24, 1015),
            self.make_report("SPZO", "Cusco/Astete Arpt, CU, PE", "2026-04-04T13:00:00Z", 12, 1035),
        ]
        result = collect_metar_snapshot(
            self.database_path,
            fetcher=lambda: reports,
            now=datetime(2026, 4, 4, 13, 5, tzinfo=timezone.utc),
        )

        self.assertEqual(result["reportsSeen"], 4)
        self.assertEqual(result["stationsCaptured"], 3)
        archive = get_daily_archive("2026-04-04", self.database_path)
        self.assertEqual(len(archive["departments"]), 25)
        self.assertEqual(len(archive["observations"]), 4)
        self.assertEqual(len(archive["snapshots"]), 3)

        regions = {item["id"]: item for item in archive["departments"]}
        self.assertEqual(regions["arequipa"]["temperature"]["average"], 18)
        self.assertEqual(regions["arequipa"]["temperature"]["minimum"], 18)
        self.assertEqual(regions["arequipa"]["temperature"]["stationCount"], 1)
        self.assertEqual(regions["callao"]["temperature"]["maximum"], 24)
        self.assertEqual(regions["cusco"]["pressure"]["maximum"], 1035)
        self.assertIsNone(regions["amazonas"]["temperature"]["average"])
        self.assertEqual(regions["amazonas"]["stationCount"], 0)

    def test_daily_extremes_use_actual_capture_times(self):
        first = self.make_report(
            "SPQU",
            "Arequipa/Ballon Intl, AR, PE",
            "2026-04-04T12:00:00Z",
            16,
            1028,
        )
        second = self.make_report(
            "SPQU",
            "Arequipa/Ballon Intl, AR, PE",
            "2026-04-04T13:00:00Z",
            18,
            1027,
        )
        collect_metar_snapshot(
            self.database_path,
            fetcher=lambda: [first],
            now=datetime(2026, 4, 4, 12, 5, tzinfo=timezone.utc),
        )
        collect_metar_snapshot(
            self.database_path,
            fetcher=lambda: [second],
            now=datetime(2026, 4, 4, 13, 5, tzinfo=timezone.utc),
        )
        archive = get_daily_archive("2026-04-04", self.database_path)
        arequipa = next(item for item in archive["departments"] if item["id"] == "arequipa")
        self.assertEqual(arequipa["temperature"]["minimum"], 16)
        self.assertEqual(arequipa["temperature"]["maximum"], 18)
        self.assertEqual(arequipa["temperature"]["minimumAt"], "2026-04-04T12:05:00Z")
        self.assertEqual(arequipa["temperature"]["maximumAt"], "2026-04-04T13:05:00Z")

    def test_unmapped_station_is_archived_without_assigning_a_department(self):
        report = self.make_report(
            "SPQX",
            "Unknown Peruvian Airport, XX, PE",
            "2026-04-04T13:00:00Z",
            20,
            1010,
        )
        collect_metar_snapshot(
            self.database_path,
            fetcher=lambda: [report],
            now=datetime(2026, 4, 4, 13, 5, tzinfo=timezone.utc),
        )
        archive = get_daily_archive("2026-04-04", self.database_path)
        self.assertEqual(len(archive["observations"]), 1)
        self.assertIsNone(archive["observations"][0]["departmentId"])
        self.assertEqual(archive["snapshots"][0]["departmentName"], "Sin asignar")

    def test_invalid_archive_date_is_rejected(self):
        with self.assertRaises(ValueError):
            get_daily_archive("2026-02-30", self.database_path)

    def test_senamhi_collection_archives_a_response_for_each_department(self):
        def fetcher(department_id):
            if department_id == "amazonas":
                raise TimeoutError("SENAMHI timeout")
            return {
                "status": True,
                "data": {
                    "available": True,
                    "date": "21/12/2026",
                    "time": "00:00",
                    "station": {
                        "stationId": "116065",
                        "name": "LA PAMPILLA",
                        "distanceKm": 3.99,
                    },
                    "temperature": {"value": 16.0},
                    "maxTemperature": {"value": 19.0},
                    "minTemperature": {"value": 12.0},
                    "precipitation": {"value": 0.2},
                    "humidity": {"value": 52},
                    "windSpeed": {"value": 3.2},
                    "windDirection": {"degrees": 243},
                },
            }

        result = collect_senamhi_snapshot(
            self.database_path,
            fetcher=fetcher,
            now=datetime(2026, 12, 21, 5, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(result["queries"], len(DEPARTMENTS))
        self.assertEqual(result["available"], len(DEPARTMENTS) - 1)
        self.assertEqual(result["failed"], 1)

        archive = get_daily_archive("2026-12-21", self.database_path)
        self.assertEqual(len(archive["senamhiSnapshots"]), len(DEPARTMENTS))
        amazonas = next(
            row for row in archive["senamhiSnapshots"]
            if row["departmentId"] == "amazonas"
        )
        arequipa = next(
            row for row in archive["senamhiSnapshots"]
            if row["departmentId"] == "arequipa"
        )
        self.assertFalse(amazonas["available"])
        self.assertIn("timeout", amazonas["error"])
        self.assertTrue(arequipa["available"])
        self.assertEqual(arequipa["stationName"], "LA PAMPILLA")
        self.assertEqual(arequipa["temperatureC"], 16)
        self.assertEqual(arequipa["precipitationMmH"], 0.2)
        self.assertEqual(arequipa["humidityPct"], 52)


if __name__ == "__main__":
    unittest.main()

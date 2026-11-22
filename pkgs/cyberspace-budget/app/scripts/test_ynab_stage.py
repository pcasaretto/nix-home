import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("ynab_stage", __file__.replace("test_ynab_stage.py", "ynab-stage.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class ParserTests(unittest.TestCase):
    def test_csv_escaped_fields_and_all_raw_columns(self):
        headers, rows = mod.read_csv(b'Account,Payee,Memo,Amount,Date,Extra\nCash,"Cafe, Inc.","said ""hello""",1.20,03/04/2020,x\n', "Register")
        self.assertEqual(headers, ["Account", "Payee", "Memo", "Amount", "Date", "Extra"])
        self.assertEqual(rows[0][1]["Payee"], "Cafe, Inc.")
        self.assertEqual(rows[0][1]["Memo"], 'said "hello"')
        self.assertEqual(rows[0][2], {"Amount": 120, "Date": "2020-04-03"})

    def test_decimal_failure(self):
        with self.assertRaises(ValueError):
            mod.parse_money("1.234")

    def test_date_failure(self):
        with self.assertRaises(ValueError):
            mod.parse_date("31/02/2020")

    def test_plan_rows_normalize_month_and_all_budget_amounts(self):
        headers, rows = mod.read_csv(b"Month,Category,Assigned,Activity,Available,Extra\nOct 2016,Food,12.34,-2.00,10.34,x\n", "Plan")
        self.assertEqual(headers, ["Month", "Category", "Assigned", "Activity", "Available", "Extra"])
        self.assertEqual(rows[0][1]["Month"], "Oct 2016")
        self.assertEqual(rows[0][2], {"Month": "2016-10", "Assigned": 1234, "Activity": -200, "Available": 1034})
        self.assertEqual(mod.parse_month("2026-11"), "2026-11")
        with self.assertRaisesRegex(ValueError, "invalid month"):
            mod.parse_month("not a month")

    def test_identical_rows_are_not_deduplicated(self):
        _, rows = mod.read_csv(b"Payee,Amount\nx,1.00\nx,1.00\n", "Register")
        self.assertEqual(len(rows), 2)
        self.assertEqual([r[0] for r in rows], [1, 2])

    def test_verified_mapping_preserves_historical_unknowns_and_blocks_finalization(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dbpath = root / "stage.sqlite"
            db = sqlite3.connect(dbpath)
            db.execute("CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY,account_type TEXT,on_budget INTEGER,closed INTEGER,resolution TEXT NOT NULL DEFAULT 'unresolved')")
            db.executemany("INSERT INTO account_mapping(account_name) VALUES(?)", [("cash",), ("tracking",), ("closed",)])
            db.commit()
            db.close()
            evidence = root / "groups.json"
            evidence.write_text(json.dumps({"cash": ["cash"], "credit": [], "tracking": ["tracking"]}))
            closed = root / "closed.json"
            closed.write_text(json.dumps({"closedAccounts": ["closed"]}))
            result = mod.apply_mapping(dbpath, evidence, closed)
            self.assertEqual(result, {"accounts": 3, "current_grouped": 2, "closed": 1, "historical_fields_unresolved": 1, "integrity": "ok"})
            self.assertEqual(mod.import_readiness(dbpath), {"accounts": 3, "unresolved_current_mappings": 0, "closed_history_classifications_unresolved": 1, "current_baseline_verified": False, "archive_integrated_into_activity": False, "final_import_allowed": False})
            db = sqlite3.connect(dbpath)
            self.assertEqual(db.execute("SELECT account_type,on_budget,closed,resolution FROM account_mapping WHERE account_name='cash'").fetchone(), ("cash", 1, 0, "verified-current-cash"))
            self.assertEqual(db.execute("SELECT account_type,on_budget,closed,resolution FROM account_mapping WHERE account_name='tracking'").fetchone(), ("tracking", 0, 0, "verified-current-tracking"))
            self.assertEqual(db.execute("SELECT account_type,on_budget,closed,resolution FROM account_mapping WHERE account_name='closed'").fetchone(), (None, None, 1, "closed-status-only"))
            db.close()

    def test_mapping_alone_never_enables_import_without_baseline_and_activity_integration(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "stage.sqlite"
            db = sqlite3.connect(path)
            db.execute("CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY,account_type TEXT,on_budget INTEGER,closed INTEGER,resolution TEXT NOT NULL)")
            db.execute("INSERT INTO account_mapping VALUES('account','cash',1,1,'verified-historical')")
            db.commit()
            db.close()
            self.assertEqual(mod.import_readiness(path), {"accounts": 1, "unresolved_current_mappings": 0, "closed_history_classifications_unresolved": 0, "current_baseline_verified": False, "archive_integrated_into_activity": False, "final_import_allowed": False})

    def test_mapping_rejects_missing_or_extra_accounts_without_partial_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dbpath = root / "stage.sqlite"
            db = sqlite3.connect(dbpath)
            db.execute("CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY,account_type TEXT,on_budget INTEGER,closed INTEGER,resolution TEXT NOT NULL DEFAULT 'unresolved')")
            db.execute("INSERT INTO account_mapping(account_name) VALUES('known')")
            db.commit()
            db.close()
            evidence = root / "groups.json"
            evidence.write_text(json.dumps({"cash": ["unknown"], "credit": [], "tracking": []}))
            closed = root / "closed.json"
            closed.write_text(json.dumps({"closedAccounts": []}))
            with self.assertRaisesRegex(ValueError, "do not exactly match"):
                mod.apply_mapping(dbpath, evidence, closed)
            db = sqlite3.connect(dbpath)
            self.assertEqual(db.execute("SELECT account_type,on_budget,closed,resolution FROM account_mapping").fetchone(), (None, None, None, "unresolved"))
            db.close()


if __name__ == "__main__":
    unittest.main()

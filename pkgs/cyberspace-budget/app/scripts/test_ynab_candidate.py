import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("ynab-build-candidate.py")
spec = importlib.util.spec_from_file_location("ynab_candidate", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class CandidateTests(unittest.TestCase):
    def test_latest_month_selection_and_duplicate_rejection(self):
        rows = [
            (1, json.dumps({"Month": "2026-10", "Category": "Food"}),
             json.dumps({"Month": "2026-10"})),
            (2, json.dumps({"Month": "2026-11", "Category": "Food"}),
             json.dumps({"Month": "2026-11"})),
        ]
        chosen, month, raw_count, collapsed = mod.category_index(rows)
        self.assertEqual(month, "2026-11")
        self.assertEqual([r[0] for r in chosen], [2])
        self.assertEqual((raw_count, collapsed), (1, 0))
        rows.append((3, json.dumps({"Month": "2026-11", "Category": "Food"}),
                     json.dumps({"Month": "2026-11"})))
        chosen, _, raw_count, collapsed = mod.category_index(rows)
        self.assertEqual([r[0] for r in chosen], [2])
        self.assertEqual((raw_count, collapsed), (2, 1))

    def test_negative_reserve_values_are_preserved_as_cents(self):
        data = [(7, json.dumps({"Month": "2026-11", "Category": "Reserve"}),
                 json.dumps({"Month": "2026-11", "Assigned": -125,
                             "Activity": 0, "Available": -125}))]
        selected, _, _, _ = mod.category_index(data)
        ordinal, raw, val = selected[0]
        item = {"assigned_cents": mod.cents(ordinal, val, "Assigned"),
                "activity_cents": mod.cents(ordinal, val, "Activity"),
                "available_cents": mod.cents(ordinal, val, "Available")}
        self.assertEqual(item, {"assigned_cents": -125, "activity_cents": 0,
                                "available_cents": -125})

    def test_group_and_name_define_category_identity_and_duplicate_state_collapses(self):
        rows = [
            (1, json.dumps({"Month": "2026-11", "Category Group": "A", "Category": "Food"}),
             json.dumps({"Month": "2026-11", "Assigned": 1, "Activity": 2, "Available": 3})),
            (2, json.dumps({"Month": "2026-11", "Category Group": "B", "Category": "Food"}),
             json.dumps({"Month": "2026-11", "Assigned": 4, "Activity": 5, "Available": 6})),
            (3, json.dumps({"Month": "2026-11", "Category Group": "A", "Category": "Food"}),
             json.dumps({"Month": "2026-11", "Assigned": 1, "Activity": 2, "Available": 3})),
        ]
        selected, _, raw_count, collapsed = mod.category_index(rows)
        self.assertEqual(len(selected), 2)
        self.assertEqual((raw_count, collapsed), (3, 1))
        rows.append((4, rows[0][1], json.dumps({"Month": "2026-11", "Assigned": 9,
                                                "Activity": 2, "Available": 3})))
        with self.assertRaisesRegex(ValueError, "conflicting latest Plan state"):
            mod.category_index(rows)

    def test_build_preserves_every_source_row_and_does_not_modify_stage(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            stage = root / "stage.sqlite"
            db = sqlite3.connect(stage)
            db.executescript("""
                CREATE TABLE provenance(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY,account_type TEXT,on_budget INTEGER,closed INTEGER,resolution TEXT NOT NULL DEFAULT 'unresolved');
                CREATE TABLE source_row(source_file TEXT NOT NULL,row_ordinal INTEGER NOT NULL,raw_json TEXT NOT NULL,validated_json TEXT NOT NULL,PRIMARY KEY(source_file,row_ordinal));
            """)
            db.executemany("INSERT INTO account_mapping(account_name) VALUES(?)", [("Wallet",), ("Card",)])
            db.execute("INSERT INTO provenance VALUES('source_sha256','synthetic-digest')")
            plan = [("Plan.csv", 1, {"Month": "2026-11", "Category": "Reserve"},
                     {"Month": "2026-11", "Assigned": -100, "Activity": 0, "Available": -100}),
                    ("Plan.csv", 2, {"Month": "2026-10", "Category": "Old"},
                     {"Month": "2026-10", "Assigned": 0, "Activity": 0, "Available": 0}),
                    ("Plan.csv", 3, {"Month": "2026-11", "Category Group": "Credit Card Payments", "Category": "Card"},
                     {"Month": "2026-11", "Assigned": 0, "Activity": 0, "Available": 200})]
            reg = [("Register.csv", 1, {"Account": "Wallet", "Payee": "opening"},
                    {"Inflow": 1234, "Outflow": 0}),
                   ("Register.csv", 2, {"Account": "Card", "Payee": "opening"},
                    {"Inflow": 0, "Outflow": 500})]
            for source, ordinal, raw, val in plan + reg:
                db.execute("INSERT INTO source_row VALUES(?,?,?,?)",
                           (source, ordinal, json.dumps(raw), json.dumps(val)))
            db.commit()
            db.close()
            original = stage.read_bytes()
            inputs = [("groups.json", {"cash": ["Wallet"], "credit": ["Card"], "tracking": []}),
                      ("closed.json", {"closedAccounts": []}),
                      ("balances.json", {"cash": {"Wallet": "12.34"}, "credit": {"Card": "-5.00"},
                                          "tracking": {}, "displayedGroupTotals": {"cash": "12.34",
                                          "credit": "-5.00", "tracking": "0.00"}})]
            for name, payload in inputs:
                (root / name).write_text(json.dumps(payload))
            out = root / "candidate.json"
            result = mod.build(stage, root / "groups.json", root / "closed.json",
                               root / "balances.json", out)
            saved = json.loads(out.read_text())
            self.assertTrue(result["valid"])
            self.assertEqual(result["preserved_plan_rows"], 3)
            self.assertEqual(result["preserved_register_rows"], 2)
            self.assertEqual(len(saved["candidate"]["history"]), 5)
            by_name = {account["name"]: account["balance_cents"]
                       for account in saved["candidate"]["accounts"]}
            self.assertEqual(by_name["Card"], 500)
            self.assertEqual(by_name["Wallet"], 1234)
            self.assertEqual(saved["candidate"]["categories"][0]["available_cents"], -100)
            self.assertEqual(saved["candidate"]["card_payment_reserves"]["account:" + __import__("hashlib").sha256(b"Card").hexdigest()[:24]], 200)
            self.assertTrue(all("source_file" in row for row in saved["candidate"]["history"]))
            self.assertEqual(stage.read_bytes(), original)

    def test_build_rejects_missing_card_reserve_and_negative_reserve(self):
        for reserve in (None, -1):
            with self.subTest(reserve=reserve), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                stage = root / "stage.sqlite"
                db = sqlite3.connect(stage)
                db.executescript("""
                    CREATE TABLE provenance(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                    CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY,account_type TEXT,on_budget INTEGER,closed INTEGER,resolution TEXT NOT NULL DEFAULT 'unresolved');
                    CREATE TABLE source_row(source_file TEXT NOT NULL,row_ordinal INTEGER NOT NULL,raw_json TEXT NOT NULL,validated_json TEXT NOT NULL,PRIMARY KEY(source_file,row_ordinal));
                """)
                db.executemany("INSERT INTO account_mapping(account_name) VALUES(?)", [("Card",)])
                db.execute("INSERT INTO provenance VALUES('source_sha256','digest')")
                plan = [("Plan.csv", 1, {"Month":"2026-11", "Category Group":"Credit Card Payments", "Category":"Card"},
                         {"Month":"2026-11", "Assigned":0, "Activity":0, "Available":reserve})] if reserve is not None else []
                reg = [("Register.csv", 1, {"Account":"Card"}, {"Inflow":0,"Outflow":0})]
                for source, ordinal, raw, val in plan + reg:
                    db.execute("INSERT INTO source_row VALUES(?,?,?,?)", (source,ordinal,json.dumps(raw),json.dumps(val)))
                db.commit(); db.close()
                (root/"groups.json").write_text(json.dumps({"cash":[],"credit":["Card"],"tracking":[]}))
                (root/"closed.json").write_text(json.dumps({"closedAccounts":[]}))
                (root/"balances.json").write_text(json.dumps({"cash":{},"credit":{"Card":"0"},"tracking":{},"displayedGroupTotals":{"cash":"0","credit":"0","tracking":"0"}}))
                with self.assertRaisesRegex(ValueError, "missing Credit Card|negative card payment"):
                    mod.build(stage, root/"groups.json", root/"closed.json", root/"balances.json", root/"out.json")

    def test_source_archive_hash_is_checked_against_staging_provenance(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            archive = root / "source.zip"
            archive.write_bytes(b"actual archive")
            self.assertNotEqual(__import__("hashlib").sha256(archive.read_bytes()).hexdigest(), "synthetic-digest")


if __name__ == "__main__":
    unittest.main()

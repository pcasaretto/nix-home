#!/usr/bin/env python3
"""Lossless private YNAB CSV staging; deliberately not an app importer."""
import argparse
import csv
import hashlib
import io
import json
import os
import re
import sqlite3
import zipfile
from datetime import datetime
from pathlib import Path


def parse_money(value):
    value = value.strip()
    if not re.fullmatch(r"-?(?:0|[1-9]\d*)(?:\.\d{1,2})?", value):
        raise ValueError(f"invalid decimal money: {value!r}")
    neg = value.startswith("-")
    whole, _, frac = value.lstrip("-").partition(".")
    cents = int(whole) * 100 + int((frac + "00")[:2])
    return -cents if neg else cents


def parse_date(value):
    try:
        return datetime.strptime(value.strip(), "%d/%m/%Y").date().isoformat()
    except ValueError as exc:
        raise ValueError(f"invalid dd/mm/yyyy date: {value!r}") from exc


def parse_month(value):
    value = value.strip()
    for fmt in ("%b %Y", "%B %Y", "%Y-%m"):
        try:
            parsed = datetime.strptime(value, fmt)
            return parsed.strftime("%Y-%m")
        except ValueError:
            pass
    raise ValueError(f"invalid month: {value!r}")


def read_csv(data, kind):
    text = data.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text, newline=""))
    if not reader.fieldnames:
        raise ValueError(f"{kind}: missing CSV header")
    rows = []
    for ordinal, raw in enumerate(reader, 1):
        raw = {k: (v if v is not None else "") for k, v in raw.items()}
        cooked = {}
        for key, value in raw.items():
            if key.lower() in ("amount", "outflow", "inflow", "budgeted", "assigned", "activity", "available") and value.strip():
                cooked[key] = parse_money(value)
            elif key.lower() in ("date", "transaction date") and value.strip():
                cooked[key] = parse_date(value)
            elif key.lower() == "month" and value.strip():
                cooked[key] = parse_month(value)
        rows.append((ordinal, raw, cooked))
    return reader.fieldnames, rows


def stage(source, target):
    source, target = Path(source), Path(target)
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(target.parent, 0o700)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    with zipfile.ZipFile(source) as zf:
        members = {("Register.csv" if Path(n).name.endswith("Register.csv") else "Plan.csv"): zf.read(n) for n in zf.namelist() if Path(n).name.endswith(("Register.csv", "Plan.csv"))}
    if set(members) != {"Register.csv", "Plan.csv"}:
        raise ValueError("archive must contain Register.csv and Plan.csv")
    parsed = {name: read_csv(data, name) for name, data in members.items()}
    required = {
        "Plan.csv": {"Month", "Category", "Assigned", "Activity", "Available"},
        "Register.csv": {"Account", "Date", "Payee", "Category", "Outflow", "Inflow"},
    }
    for name, columns in required.items():
        missing = columns - set(parsed[name][0])
        if missing:
            raise ValueError(f"{name}: missing required columns: {', '.join(sorted(missing))}")
    temp = target.with_name(target.name + ".tmp")
    if temp.exists():
        temp.unlink()
    db = sqlite3.connect(temp)
    try:
        db.executescript("""CREATE TABLE provenance(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE account_mapping(account_name TEXT PRIMARY KEY, account_type TEXT, on_budget INTEGER, closed INTEGER, resolution TEXT NOT NULL DEFAULT 'unresolved');
        CREATE TABLE source_column(source_file TEXT NOT NULL,column_ordinal INTEGER NOT NULL,column_name TEXT NOT NULL,PRIMARY KEY(source_file,column_ordinal));
        CREATE TABLE source_row(source_file TEXT NOT NULL,row_ordinal INTEGER NOT NULL,raw_json TEXT NOT NULL,validated_json TEXT NOT NULL,PRIMARY KEY(source_file,row_ordinal));""")
        accounts = set()
        counts = {}
        shapes = {"duplicates": {}, "splits": 0, "transfers": 0}
        for name, (headers, rows) in parsed.items():
            counts[name] = len(rows)
            db.executemany("INSERT INTO source_column VALUES(?,?,?)", [(name, i, h) for i, h in enumerate(headers, 1)])
            for ordinal, raw, cooked in rows:
                db.execute("INSERT INTO source_row VALUES(?,?,?,?)", (name, ordinal, json.dumps(raw, ensure_ascii=False), json.dumps(cooked, sort_keys=True)))
                acct = raw.get("Account", "").strip()
                if acct:
                    accounts.add(acct)
                vals = list(raw.values())
                if any("split" in str(v).lower() for v in vals): shapes["splits"] += 1
                if any(re.search(r"\btransfer\b", str(v), re.I) for v in vals): shapes["transfers"] += 1
            shapes["duplicates"][name] = len(rows) - len({json.dumps(r, sort_keys=True) for _, r, _ in rows})
        db.executemany("INSERT INTO account_mapping(account_name) VALUES(?)", [(a,) for a in sorted(accounts)])
        for key, val in {"source_sha256": digest, "source_path": str(source), "counts": json.dumps(counts), "headers": json.dumps({k:v[0] for k,v in parsed.items()}), "shape_summary": json.dumps(shapes), "staging_only": "true"}.items():
            db.execute("INSERT INTO provenance VALUES(?,?)", (key, val))
        db.commit()
        integrity = db.execute("PRAGMA integrity_check").fetchone()[0]
        actual = {r[0]: r[1] for r in db.execute("SELECT source_file,count(*) FROM source_row GROUP BY source_file")}
        if integrity != "ok" or actual != counts:
            raise RuntimeError(f"staging verification failed: {integrity}, {actual}")
    finally:
        db.close()
    os.replace(temp, target)
    os.chmod(target, 0o600)
    return digest, counts


def apply_mapping(target, evidence_path, closed_path):
    """Apply verified current grouping/closure evidence without guessing history."""
    target = Path(target)
    evidence = json.loads(Path(evidence_path).read_text())
    closure = json.loads(Path(closed_path).read_text())
    groups = {
        **{name: ("cash", 1, "verified-current-cash") for name in evidence.get("cash", [])},
        **{name: ("card", 1, "verified-current-credit") for name in evidence.get("credit", [])},
        **{name: ("tracking", 0, "verified-current-tracking") for name in evidence.get("tracking", [])},
    }
    closed = set(closure.get("closedAccounts", []))
    db = sqlite3.connect(target)
    try:
        names = {r[0] for r in db.execute("SELECT account_name FROM account_mapping")}
        if len(groups) != sum(len(evidence.get(k, [])) for k in ("cash", "credit", "tracking")):
            raise ValueError("duplicate account across current account groups")
        if groups.keys() & closed or groups.keys() | closed != names:
            raise ValueError("evidence account names do not exactly match staged accounts")
        db.execute("BEGIN IMMEDIATE")
        db.execute("UPDATE account_mapping SET account_type=NULL,on_budget=NULL,closed=NULL,resolution='unresolved'")
        for name, (kind, on_budget, resolution) in groups.items():
            db.execute("UPDATE account_mapping SET account_type=?,on_budget=?,closed=0,resolution=? WHERE account_name=?", (kind, on_budget, resolution, name))
        for name in closed:
            db.execute("UPDATE account_mapping SET closed=1,resolution='closed-status-only' WHERE account_name=?", (name,))
        db.commit()
        integrity = db.execute("PRAGMA integrity_check").fetchone()[0]
        resolved = db.execute("SELECT count(*) FROM account_mapping WHERE resolution!='unresolved'").fetchone()[0]
        if integrity != "ok" or resolved != len(names):
            raise RuntimeError("mapping verification failed")
        # Return only counts; account names and financial rows stay private.
        return {"accounts": len(names), "current_grouped": len(groups), "closed": len(closed),
                "historical_fields_unresolved": len(closed), "integrity": integrity}
    finally:
        db.close()


def import_readiness(target):
    """Closed-account details are provenance-only; no unverified cutover."""
    db = sqlite3.connect(target)
    try:
        total = db.execute("SELECT count(*) FROM account_mapping").fetchone()[0]
        current_unresolved = db.execute("SELECT count(*) FROM account_mapping WHERE closed=0 AND (resolution='unresolved' OR account_type IS NULL OR on_budget IS NULL)").fetchone()[0]
        closed_provenance_only = db.execute("SELECT count(*) FROM account_mapping WHERE closed=1 AND (account_type IS NULL OR on_budget IS NULL)").fetchone()[0]
        # This staging implementation has no integrated boundary/archive writer.
        return {"accounts": total, "unresolved_current_mappings": current_unresolved,
                "closed_history_classifications_unresolved": closed_provenance_only,
                "current_baseline_verified": False, "archive_integrated_into_activity": False,
                "final_import_allowed": False}
    finally:
        db.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", nargs="?")
    p.add_argument("target")
    p.add_argument("--apply-mapping", action="store_true")
    p.add_argument("--readiness", action="store_true")
    p.add_argument("--evidence")
    p.add_argument("--closed")
    args = p.parse_args()
    if args.readiness:
        print(json.dumps(import_readiness(args.target)))
        raise SystemExit(0)
    if args.apply_mapping:
        if not args.evidence or not args.closed:
            p.error("--apply-mapping requires --evidence and --closed")
        print(json.dumps(apply_mapping(args.target, args.evidence, args.closed)))
        raise SystemExit(0)
    if not args.source:
        p.error("source is required when staging")
    digest, counts = stage(args.source, args.target)
    print(json.dumps({"source_sha256": digest, "counts": counts, "staging_only": True}))
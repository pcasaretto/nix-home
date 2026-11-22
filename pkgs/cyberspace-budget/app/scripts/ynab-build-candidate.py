#!/usr/bin/env python3
"""Build a private, lossless YNAB baseline candidate from staging SQLite.

No writes are made to the staging database. Amounts are integer cents; source
rows are retained verbatim and never deduplicated. Evidence JSON is private.
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
from collections import Counter
from pathlib import Path


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def rows(db, source_file):
    return [(ordinal, json.loads(raw), json.loads(validated)) for ordinal, raw, validated in db.execute(
        "SELECT row_ordinal,raw_json,validated_json FROM source_row "
        "WHERE source_file=? ORDER BY row_ordinal", (source_file,)
    ).fetchall()]


def category_index(plan_rows):
    """Return deduplicated latest state by (group, category), retaining raw history elsewhere."""
    cooked = [(ordinal, raw if isinstance(raw, dict) else json.loads(raw),
               validated if isinstance(validated, dict) else json.loads(validated))
              for ordinal, raw, validated in plan_rows]
    if not cooked:
        return [], None, 0, 0
    month = max((v.get("Month") or r.get("Month", "")) for _, r, v in cooked)
    selected = [(o, r, v) for o, r, v in cooked
                if (v.get("Month") or r.get("Month", "")) == month]
    states = {}
    for ordinal, raw, val in selected:
        key = (raw.get("Category Group", "").strip(), raw.get("Category", "").strip())
        if not key[1]:
            raise ValueError(f"blank category identity at Plan row {ordinal}")
        signature = tuple(val.get(k) for k in ("Assigned", "Activity", "Available"))
        if key in states and states[key][0] != signature:
            raise ValueError(f"conflicting latest Plan state for category identity at row {ordinal}")
        if key not in states:
            states[key] = (signature, (ordinal, raw, val))
    return [v[1] for v in states.values()], month, len(selected), len(selected) - len(states)


def cents(row, validated, key):
    value = validated.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"source row {row}: validated {key} is not integer cents")
    return value


def parse_money(value):
    text = str(value).strip()
    if not re.fullmatch(r"-?(?:0|[1-9]\d*)(?:\.\d{1,2})?", text):
        raise ValueError(f"invalid decimal money in balance evidence: {text!r}")
    negative = text.startswith("-")
    whole, _, fraction = text.lstrip("-").partition(".")
    amount = int(whole) * 100 + int((fraction + "00")[:2])
    return -amount if negative else amount


def build(stage_path, groups_path, closed_path, balances_path, output_path, source_archive=None):
    groups, closure, evidence = map(read_json, (groups_path, closed_path, balances_path))
    db = sqlite3.connect(f"file:{Path(stage_path).resolve()}?mode=ro", uri=True)
    try:
        plan = rows(db, "Plan.csv")
        register = rows(db, "Register.csv")
        mappings = {name: (kind, on_budget) for kind, on_budget, key in
                    (("cash", True, "cash"), ("card", True, "credit"),
                     ("tracking", False, "tracking"))
                    for name in groups.get(key, [])}
        if len(mappings) != sum(len(groups.get(k, [])) for k in ("cash", "credit", "tracking")):
            raise ValueError("duplicate account across current account groups")
        staged_names = {r[0] for r in db.execute("SELECT account_name FROM account_mapping")}
        closed = set(closure.get("closedAccounts", []))
        if set(mappings) & closed or set(mappings) | closed != staged_names:
            raise ValueError("account evidence does not exactly match staged accounts")
        latest, month, latest_raw_count, duplicates_collapsed = category_index(plan)
        current_balances = {**evidence.get("cash", {}), **evidence.get("credit", {}),
                            **evidence.get("tracking", {})}
        if set(current_balances) != set(mappings):
            raise ValueError("current balance evidence must cover exactly current accounts")
        for key, names in (("cash", groups.get("cash", [])), ("credit", groups.get("credit", [])),
                           ("tracking", groups.get("tracking", []))):
            actual = sum(parse_money(evidence[key][name]) for name in names)
            if actual != parse_money(evidence.get("displayedGroupTotals", {}).get(key, "INVALID")):
                raise ValueError(f"displayed {key} group total mismatch")
        active_net = Counter()
        for ordinal, raw, val in register:
            account = raw.get("Account", "").strip()
            if account in mappings:
                active_net[account] += cents(ordinal, val, "Inflow") - cents(ordinal, val, "Outflow")
        register_mismatch_names = []
        for name, (kind, _) in mappings.items():
            expected = parse_money(current_balances[name])
            if active_net[name] != expected:
                register_mismatch_names.append(name)
        if register_mismatch_names:
            failure = {"schema": "ynab-candidate-validation-v1", "valid": False,
                       "failure": "active-account register net mismatch",
                       "source_sha256": dict(db.execute("SELECT key,value FROM provenance").fetchall()).get("source_sha256"),
                       "active_register_account_sum_count": len(active_net),
                       "active_register_net_mismatch_count": len(register_mismatch_names),
                       "mismatched_accounts": register_mismatch_names,
                       "final_import_allowed": False}
            report_path = Path(output_path).with_name("validation-report.json")
            report_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            report_path.write_text(json.dumps(failure, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.chmod(report_path.parent, 0o700)
            os.chmod(report_path, 0o600)
            raise ValueError(f"active-account register net mismatch count: {len(register_mismatch_names)} of {len(mappings)}; private report written")
        accounts = []
        for name in sorted(mappings):
            kind, on_budget = mappings[name]
            amount = parse_money(current_balances[name])
            if kind == "card":
                amount = -amount
            accounts.append({"name": name, "type": kind, "on_budget": on_budget,
                             "balance_cents": amount, "balance_as_of_month": month})
        categories = [{"id": "category:" + hashlib.sha256((raw.get("Category Group", "").strip() + "\0" + raw.get("Category", "").strip()).encode()).hexdigest()[:24],
                       "name": raw.get("Category", "").strip(), "group": raw.get("Category Group", "").strip(),
                       "assigned_cents": cents(ordinal, val, "Assigned"),
                       "activity_cents": cents(ordinal, val, "Activity"),
                       "available_cents": cents(ordinal, val, "Available"),
                       "source_row": ordinal}
                      for ordinal, raw, val in latest]
        history = []
        for ordinal, raw, validated in register:
            history.append({"source_file": "Register.csv", "source_row": ordinal,
                            "raw": raw, "validated": validated})
        for ordinal, raw, validated in plan:
            history.append({"source_file": "Plan.csv", "source_row": ordinal,
                            "raw": raw, "validated": validated})
        provenance = dict(db.execute("SELECT key,value FROM provenance").fetchall())
        digest = provenance.get("source_sha256")
        if source_archive is not None:
            actual_digest = hashlib.sha256(Path(source_archive).read_bytes()).hexdigest()
            if digest != actual_digest:
                raise ValueError("source archive SHA-256 does not match staging provenance")
        reserves = {}
        for name in groups.get("credit", []):
            reserve = next((item["available_cents"] for item in categories
                            if item["group"] == "Credit Card Payments" and item["name"] == name), None)
            if reserve is None:
                raise ValueError("missing Credit Card Payments source row for an active card")
            if reserve < 0:
                raise ValueError("negative card payment reserve is unsupported")
            reserves["account:" + hashlib.sha256(name.encode()).hexdigest()[:24]] = reserve
        for item in categories:
            if item["group"] == "Credit Card Payments":
                item["ordinary_envelope"] = False
        for account in accounts:
            account["id"] = "account:" + hashlib.sha256(account["name"].encode()).hexdigest()[:24]
        closed_accounts = [{"name": name, "closed": True} for name in sorted(closed)]
        candidate = {"schema": "ynab-baseline-candidate-v1", "source_sha256": digest,
                     "baseline_month": month, "accounts": accounts,
                     "closed_accounts": closed_accounts,
                     "categories": [c for c in categories if c["group"] != "Credit Card Payments"],
                     "card_payment_reserves": reserves, "history": history}
        report = {"schema": "ynab-candidate-validation-v1", "source_sha256": digest,
                  "preserved_register_rows": len(register), "preserved_plan_rows": len(plan),
                  "candidate_account_count": len(accounts), "latest_category_count": len(categories),
                  "latest_month": month, "ambiguous_category_count": 0,
                  "latest_plan_raw_row_count": latest_raw_count,
                  "latest_plan_state_count": len(categories), "identical_latest_duplicates_collapsed": duplicates_collapsed,
                  "latest_plan_rows_accounted_for": latest_raw_count == len(categories) + duplicates_collapsed,
                  "active_register_account_sum_count": len(active_net),
                  "active_register_net_sums_match_current_balances": True,
                  "active_register_net_mismatch_count": 0,
                  "errors": [], "valid": True, "final_import_allowed": False}
        target = Path(output_path)
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(target.parent, 0o700)
        target.write_text(json.dumps({"candidate": candidate, "validation": report},
                                     ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.chmod(target, 0o600)
        report_path = target.with_name("validation-report.json")
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.chmod(report_path, 0o600)
        return report
    finally:
        db.close()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("stage")
    p.add_argument("--groups", required=True)
    p.add_argument("--closed", required=True)
    p.add_argument("--balances", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--source-archive")
    args = p.parse_args()
    print(json.dumps(build(args.stage, args.groups, args.closed, args.balances, args.output, args.source_archive)))


if __name__ == "__main__":
    main()

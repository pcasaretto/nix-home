#!/usr/bin/env python3
"""Build a private, validated YNAB migration candidate from the staged ZIP."""
import argparse
import csv
import hashlib
import io
import json
import zipfile
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

EXPECTED_SHA256 = "60162aa4638fd49dd3069b3b7483e5ff29c349de1c2a34b404c1b8aa1a475d8c"
DEFAULT_EVIDENCE = Path("/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d/current-balances-evidence.json")
DEFAULT_CLOSED = Path("/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d/closed-confirmation.json")
DEFAULT_OUT = Path("/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d/candidate.json")
CENT = Decimal("0.01")


def money(s):
    return Decimal(s or "0").quantize(CENT)


def minor(d):
    return int(d * 100)


def deterministic_id(kind, *parts):
    raw = "\x1f".join((kind, *map(str, parts))).encode()
    return hashlib.sha256(raw).hexdigest()[:32]


def load_csv(zf, suffix):
    names = [n for n in zf.namelist() if n.endswith(suffix)]
    if len(names) != 1:
        raise ValueError(f"expected one {suffix}, found {len(names)}")
    return list(csv.DictReader(io.TextIOWrapper(io.BytesIO(zf.read(names[0])), encoding="utf-8-sig", newline="")))


def build(archive, evidence_path=DEFAULT_EVIDENCE, closed_path=DEFAULT_CLOSED):
    archive = Path(archive)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != EXPECTED_SHA256:
        raise ValueError(f"source archive SHA-256 mismatch: {digest}")
    evidence = json.loads(Path(evidence_path).read_text())
    closed = json.loads(Path(closed_path).read_text())
    with zipfile.ZipFile(archive) as zf:
        plans = load_csv(zf, "Plan.csv")
        registers = load_csv(zf, "Register.csv")

    displayed = evidence["displayedGroupTotals"]
    current = {**evidence["cash"], **evidence["credit"], **evidence["tracking"]}
    groups = {g: sum((money(v) for v in evidence[g].values()), Decimal(0)) for g in ("cash", "credit", "tracking")}
    for group, total in groups.items():
        if total != money(displayed[group]):
            raise ValueError(f"{group} account balances sum {total}, displayed total {displayed[group]}")

    # Register is raw historical data. Validate its exact signed net per active account,
    # but do not use historical net as current cash or as an opening balance.
    net = defaultdict(Decimal)
    account_rows = defaultdict(int)
    for row in registers:
        acct = row["Account"]
        net[acct] += money(row["Inflow"]) - money(row["Outflow"])
        account_rows[acct] += 1
    active_accounts = set(current)
    if not active_accounts.issubset(net):
        raise ValueError(f"active account missing register rows: {sorted(active_accounts - set(net))}")
    # Current balances are independently screenshot-sourced. Archive register nets are
    # reported for reconciliation; they are not assumed equal to point-in-time balances.

    latest_month = max((r["Month"] for r in plans), key=lambda m: (int(m[-4:]), "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split().index(m[:3])))
    latest = [r for r in plans if r["Month"] == latest_month]
    seen = {}
    exact_duplicates = 0
    for row in latest:
        key = (row["Category Group"], row["Category"])
        vals = tuple(row[k] for k in ("Assigned", "Activity", "Available"))
        if key in seen:
            if seen[key] != vals:
                raise ValueError(f"conflicting duplicate plan state for {key}: {seen[key]} vs {vals}")
            exact_duplicates += 1
        else:
            seen[key] = vals
    cat_pairs = sorted({(r["Category Group"], r["Category"]) for r in plans})
    categories = [{"id": deterministic_id("category", group, name), "group": group, "name": name,
                   "creditPaymentReserve": group == "Credit Card Payments"}
                  for group, name in cat_pairs]

    account_types = {name: group for group, names in (("cash", evidence["cash"]), ("credit", evidence["credit"]), ("tracking", evidence["tracking"])) for name in names}
    accounts = []
    for name in sorted(set(account_rows) | set(closed["closedAccounts"])):
        is_active = name in current
        accounts.append({"id": deterministic_id("account", name), "name": name,
                         "type": account_types.get(name, "closed-unknown"),
                         "closed": not is_active, "currentBalanceMinor": minor(money(current[name])) if is_active else None,
                         "historicalRegisterNetMinor": minor(net[name]), "registerRowCount": account_rows[name]})

    candidate = {"format": "ynab-candidate-v1", "source": {"sha256": digest, "planRows": len(plans), "registerRows": len(registers)},
                 "currentBalances": {"accounts": accounts, "displayedGroupTotalsMinor": {k: minor(money(v)) for k, v in displayed.items()}},
                 "categoryGroups": sorted({g for g, _ in cat_pairs}), "categories": categories,
                 "plan": {"latestMonth": latest_month, "rawRows": latest, "identity": "(Category Group, Category)",
                          "duplicateHandling": "retain every raw row; collapse exact duplicate state only for interpreted availability; fail conflicting duplicate values",
                          "exactDuplicateRows": exact_duplicates, "uniqueStateCount": len(seen)},
                 "register": {"rawRows": registers, "historicalNetIsNotCurrentCash": True},
                 "closedAccountNames": sorted(closed["closedAccounts"])}
    report = {"sourceSha256": digest, "planRows": len(plans), "registerRows": len(registers), "latestMonth": latest_month,
              "latestMonthRawRows": len(latest), "latestMonthUniqueGroupCategoryPairs": len(seen),
              "exactDuplicatePlanRows": exact_duplicates, "accountRegisterNetMinor": {k: minor(v) for k, v in sorted(net.items())},
              "currentGroupSumsMinor": {k: minor(v) for k, v in groups.items()}, "validation": "passed"}
    return candidate, report


def main():
    p = argparse.ArgumentParser()
    p.add_argument("archive", nargs="?", default="/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d/source.zip")
    p.add_argument("--output", type=Path, default=DEFAULT_OUT)
    p.add_argument("--report", type=Path)
    a = p.parse_args()
    candidate, report = build(a.archive)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(candidate, ensure_ascii=False, indent=2) + "\n")
    rp = a.report or a.output.with_name("candidate-report.json")
    rp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(f"validated {report['planRows']} plan rows and {report['registerRows']} register rows; wrote {a.output} and {rp}")

if __name__ == "__main__":
    main()

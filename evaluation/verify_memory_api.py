"""Check the running dashboard against its own read-only SQLite catalog."""

import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
from statistics import median
from time import perf_counter_ns
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def get(base, name, **params):
    with urlopen(base.rstrip("/") + "/api/v1/" + name + "?" + urlencode(params), timeout=60) as response:
        return json.load(response)


def expect_status(url, code, name, **filters):
    try:
        get(url, name, **filters)
    except HTTPError as exc:
        assert exc.code == code, (name, filters, exc.code, code)
    else:
        raise AssertionError(f"Expected HTTP {code} for {name} and {filters}")


def verify_proofs(url, node, image):
    checked = []
    with image.open("rb") as origin:
        for section in ("resources", "filters"):
            page = get(url, "memory/" + section, node=node, limit=40)
            for item in page["items"]:
                for field in item["fields"]:
                    if field["input_id"] != "lime:primary" or not field["bytes_hex"] or not field["spans"]:
                        continue
                    observed = bytearray()
                    for span in field["spans"]:
                        origin.seek(span["source_offset"])
                        observed.extend(origin.read(span["length"]))
                    assert bytes.fromhex(field["bytes_hex"]) == observed, (node, section, field["member"])
                    checked.append((field["type"], field["member"]))
    assert checked, "The requested source did not prove any displayed field bytes."
    return {"field_reads_matched": len(checked), "fields": sorted({f"{t}.{m}" for t, m in checked})}


def verify(label, url, path, originals):
    path = Path(path)
    initial = digest(path)
    case = get(url, "case")
    report = {"case": label, "schema_version": case["schema_version"], "nodes": []}
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("select run_id from analysis_runs limit 1").fetchone()[0] == case["run_id"]
        for node in case["nodes"]:
            node_id = node["id"]
            cluster = case["is_cluster"]
            prefix = "node_local_" if cluster else ""
            where = " where source_node_id=?" if cluster else ""
            params = (node_id,) if cluster else ()
            overview = get(url, "memory/overview", node=node_id)
            assert overview["run_id"] == case["run_id"]
            row = {"id": node_id, "status": overview["status"], "counts": overview["counts"]}
            report["nodes"].append(row)
            if case["schema_version"] < 11:
                assert overview["status"] == "unavailable"
                for kind in ("resources", "filters", "threads"):
                    page = get(url, "memory/" + kind, node=node_id, limit=2)
                    assert page["status"] == "unavailable" and not page["items"]
                continue
            assert overview["status"] in {"available", "partial"}
            for name, table in (("resources", "memory_resource_files"), ("threads", "elf_thread_positions")):
                count = db.execute(f"select count(*) from {prefix}{table}{where}", params).fetchone()[0]
                assert overview["counts"][name] == count, (label, node_id, name, count, overview)
                first = get(url, "memory/" + name, node=node_id, limit=2)
                assert first["total"] == count and len(first["items"]) == min(2, count)
                assert all(item["node_id"] == node_id for item in first["items"])
                if count >= 2:
                    second = get(url, "memory/" + name, node=node_id, limit=1, offset=1)
                    assert second["items"] == first["items"][1:2]
            filters = get(url, "memory/filters", node=node_id, limit=10)
            assert filters["total"] == overview["counts"]["filters"]
            for item in filters["items"]:
                assert item["node_id"] == node_id and int(item["filter_address"], 16)
            resources = get(url, "memory/resources", node=node_id, go_linked="true", limit=1)
            if resources["items"]:
                sample = resources["items"][0]
                assert sample["go_object_count"] > 0 and sample["go_objects"]
                connection = get(url, "memory/resources", node=node_id, process_id=sample["process_id"],
                                 fd=sample["fd"], limit=10)
                assert any(r["input_id"] == sample["input_id"] and r["fd"] == sample["fd"] for r in connection["items"])
                assert all(r["process_id"] == sample["process_id"] and r["node_id"] == node_id for r in connection["items"])
                if cluster:
                    other = next(n["id"] for n in case["nodes"] if n["id"] != node_id)
                    expect_status(url, 404, "memory/overview", node=other, process_id=sample["process_id"])
                    expect_status(url, 404, "memory/resources", node=other, process_id=sample["process_id"])
                    row["contradictory_process_node_rejected"] = True
            row["pagination_and_owner_scope"] = True
            if (label, node_id) in originals:
                row["original_lime_proofs"] = verify_proofs(url, node_id, originals[label, node_id])
        expect_status(url, 400, "memory/resources", limit="invalid")
        expect_status(url, 404, "memory/resources", process_id="absent-process")
    assert digest(path) == initial
    report["db_sha256_before_and_after"] = initial
    return report


def http_measurements(baseline, candidate):
    values = {}
    for path, query in (("case", {}), ("workloads", {"limit": 8}), ("memory/overview", {}),
                        ("memory/resources", {"go_linked": "true", "limit": 1})):
        versions = {"candidate": candidate}
        if not path.startswith("memory/"):
            versions = {"main": baseline, **versions}
        samples = {name: [] for name in versions}
        first = {name: get(base, path, **query) for name, base in versions.items()}
        if len(first) == 2:
            assert first["main"] == first["candidate"], path
        for iteration in range(7):
            ordered = list(versions.items())
            for name, base in (reversed(ordered) if iteration % 2 else ordered):
                start = perf_counter_ns()
                response = get(base, path, **query)
                samples[name].append((perf_counter_ns() - start) / 1_000_000)
                assert response == first[name]
        values[path] = {name: {"p50_ms": median(times), "p95_ms": max(times), "samples_ms": times}
                        for name, times in samples.items()}
    return values


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--case", nargs=3, action="append", metavar=("LABEL", "URL", "ANALYSIS_DB"), required=True)
    p.add_argument("--lime", nargs=3, action="append", default=[], metavar=("LABEL", "NODE", "FILE"))
    p.add_argument("--compare", nargs=2, metavar=("MAIN_URL", "CANDIDATE_URL"),
                   help="Measure loopback HTTP and JSON using two GUIs serving the identical case")
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    originals = {(label, node): Path(file) for label, node, file in args.lime}
    results = [verify(*entry, originals) for entry in args.case]
    verified = {(r["case"], n["id"]) for r in results for n in r["nodes"] if "original_lime_proofs" in n}
    assert verified == originals.keys(), "An original LiME did not match a tested case and node."
    report = {"cases": results}
    if args.compare:
        report["http"] = http_measurements(*args.compare)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

#!/usr/bin/env python3
"""Stream exported Instruments tables. Keep only verified app GPU-service rows."""
import json
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

root = Path(sys.argv[1])
run = json.loads((root / "result.json").read_text())
owned = run["plan"]["attachPid"]

def rows(file):
    ids = {}
    columns = None
    for event, element in ET.iterparse(file, events=("end",)):
        if element.tag == "schema":
            columns = [c.findtext("mnemonic") for c in element.findall("col")]
        elif element.tag == "row":
            if columns is None or len(element) != len(columns):
                raise ValueError("Missing schema or row arity mismatch")
            for child in element.iter():
                if child.tag not in {"start-time", "duration", "process", "size-in-bytes", "gpu-channel-name", "gpu-state"}:
                    continue
                if "id" in child.attrib:
                    value = child.findtext("pid") if child.tag == "process" else child.text
                    ids[child.attrib["id"]] = value
            def value(child):
                if child.tag == "sentinel":
                    return None
                if "ref" in child.attrib:
                    if child.attrib["ref"] not in ids:
                        raise ValueError("Unresolved reference in a required column")
                    return ids[child.attrib["ref"]]
                return child.findtext("pid") if child.tag == "process" else child.text
            wanted = {"start", "duration", "process", "channel-name", "state", "timestamp", "vidmem-bytes", "sysmem-bytes", "resource-size"}
            yield {name: value(child) for name, child in zip(columns, element) if name in wanted}
            element.clear()

events = []
counts = {"owned": 0, "other": 0, "unattributed": 0}
for row in rows(root / "metal-gpu-intervals.xml"):
    if row.get("process") is None:
        counts["unattributed"] += 1
    elif int(row["process"]) != owned:
        counts["other"] += 1
    else:
        counts["owned"] += 1
        if row.get("start") is None or row.get("duration") is None:
            raise ValueError("Owned GPU row missing time")
        events.append({"startNs": int(row["start"]), "durationNs": int(row["duration"]),
                       "channel": row.get("channel-name"), "state": row.get("state")})

def union_length(intervals):
    total = 0
    end = None
    for start, stop in sorted(intervals):
        if end is None or start > end:
            total += stop - start
            end = stop
        elif stop > end:
            total += stop - end
            end = stop
    return total

rounds = []
trace_end = float(ET.parse(root / "toc.xml").findtext("./run/info/summary/duration")) * 1e9
if not events:
    raise ValueError("No owned GPU events; missing data must not be reported as zero GPU activity")
for window in run["plan"]["windows"]:
    start, end = window["startNs"], window["endNs"]
    if trace_end < end or min(e["startNs"] for e in events) > start:
        raise ValueError("Trace coverage does not contain the requested measurement window")
    intervals = [(max(start, e["startNs"]), min(end, e["startNs"] + e["durationNs"]))
                 for e in events if e["startNs"] < end and e["startNs"] + e["durationNs"] > start
                 and e["state"] == "Active"]
    busy = union_length(intervals)
    rounds.append({**window, "ownedActiveIntervals": len(intervals), "unionActiveNs": busy,
                   "observedGpuServiceActivePercent": 100 * busy / (end - start),
                   "scope": "Union of observed Active execution intervals for this verified GPU-service PID; not device-wide utilization or callback/frame timing"})
resources = {"ownedRows": 0, "otherRows": 0, "unattributedRows": 0,
             "validVideoMemoryByteCells": 0, "missingVideoMemoryByteCells": 0}
for row in rows(root / "metal-resource-allocations.xml"):
    if row.get("process") is None:
        resources["unattributedRows"] += 1
    elif int(row["process"]) != owned:
        resources["otherRows"] += 1
    else:
        resources["ownedRows"] += 1
        key = "missingVideoMemoryByteCells" if row.get("vidmem-bytes") is None else "validVideoMemoryByteCells"
        resources[key] += 1
resources["verdict"] = "Exact VRAM pending; event subset is not an inventory of all live allocations; missing/sentinel bytes are not zero"
summary = {"label": run["label"], "ownedGpuPid": owned, "rowCounts": counts,
           "rounds": rounds, "resources": resources,
           "frameMetrics": "pending: no renderer callback probes; Core Animation FPS capability unavailable on this macOS; global/surface swaps not app-attributed frame rate",
           "gpuScope": "Profiled observed execution occupancy only; no new numerical gate",
           "thresholdsChanged": False, "windows": "pending", "releaseAcceptance": "pending"}
(root / "analysis.json").write_text(json.dumps(summary, indent=2) + "\n")
(root / "owned-gpu-intervals.json").write_text(json.dumps(events, separators=(",", ":")) + "\n")
print(json.dumps(summary, indent=2))

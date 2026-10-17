#!/usr/bin/env python3
"""Replay checked-in scalar evidence independently of the live app and Instruments."""
import hashlib
import json
import math
import statistics
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

root = Path(sys.argv[1])
run = root / "run"
summary = []
cpu_windows = []
trace_windows = []
gpu_window_count = 0

def read(file):
    return json.loads(file.read_text())

def sweep_union(intervals):
    # Independent event sweep rather than the recorder analyzer's merge loop.
    events = []
    for a, b in intervals:
        events.extend([(a, 1), (b, -1)])
    active = 0
    total = 0
    previous = None
    for time, change in sorted(events):
        if active:
            total += time - previous
        active += change
        previous = time
    assert active == 0
    return total

def describe(values):
    return {"median": statistics.median(values), "min": min(values), "max": max(values), "values": values}

for arm in ["reference-none", "candidate-none", "candidate-three-slots"]:
    for theme in ["wave", "spatial", "earth"]:
        label = arm + "-" + theme
        suffix = "-cpu-attempt2" if label == "reference-none-wave" else "-cpu"
        cpu = read(run / (label + suffix) / "result.json")
        metal = read(run / (label + "-metal") / "result.json")
        gpu = read(run / (label + "-metal") / "analysis.json")
        intervals = read(run / (label + "-metal") / "owned-gpu-intervals.json")
        assert not cpu["errors"] and len(cpu["rounds"]) == 3
        assert not metal["errors"] and len(gpu["rounds"]) == 3
        assert gpu["rowCounts"]["owned"] == len(intervals)
        assert metal["before"] == metal["after"]
        assert metal["binarySha256"] == cpu["manifestBinarySha256"]
        assert gpu["ownedGpuPid"] == next(p["pid"] for p in metal["before"] if p["identifier"] == "com.apple.WebKit.GPU")
        trace_end = float(ET.parse(run / (label + "-metal") / "toc.sanitized.xml").findtext("./run/info/summary/duration")) * 1e9
        assert cpu["configuration"]["theme"] == theme and cpu["configuration"]["arm"] == arm
        assert cpu["policySha256"] == "d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832"
        for evidence in cpu["configuration"]["uiEvidence"]:
            file = run / "ui" / Path(evidence["path"]).name
            assert hashlib.sha256(file.read_bytes()).hexdigest() == evidence["sha256"]
        cpu_values = {kind: [] for kind in ["host", "renderer", "gpu"]}
        for window in cpu["rounds"]:
            assert window["beforeIdentity"] == window["afterIdentity"]
            elapsed = window["after"]["monotonicMidpointMs"] - window["before"]["monotonicMidpointMs"]
            assert elapsed >= 2500 and math.isclose(elapsed, window["elapsedMs"])
            cpu_windows.append((window["before"]["at"], window["after"]["at"] + window["after"]["queryDurationMs"]))
            for row in window["processes"]:
                a = next(p for p in window["before"]["processes"] if p["pid"] == row["pid"])
                b = next(p for p in window["after"]["processes"] if p["pid"] == row["pid"])
                assert a["started"] == b["started"]
                def counter(text):
                    seconds = 0
                    for value in text.split(":"):
                        seconds = seconds * 60 + float(value)
                    return seconds
                expected = (counter(b["cpuTime"]) - counter(a["cpuTime"])) / (elapsed / 1000) * 100
                assert math.isclose(expected, row["cpuPercentOneCore"], abs_tol=1e-8)
                cpu_values[row["kind"]].append(expected)
        gpu_values = []
        trace_windows.append((metal["startedAt"], metal["recordingEndedAt"]))
        for window in gpu["rounds"]:
            gpu_window_count += 1
            start, end = window["startNs"], window["endNs"]
            assert end - start == 2500000000
            assert trace_end >= end and min(e["startNs"] for e in intervals) <= start
            clipped = [(max(start, e["startNs"]), min(end, e["startNs"] + e["durationNs"]))
                       for e in intervals if e["startNs"] < end and e["startNs"] + e["durationNs"] > start
                       and e["state"] == "Active"]
            expected = sweep_union(clipped)
            assert expected == window["unionActiveNs"]
            percent = expected / (end - start) * 100
            assert math.isclose(percent, window["observedGpuServiceActivePercent"], abs_tol=1e-10)
            gpu_values.append(percent)
        summary.append({"arm": arm, "theme": theme, "cpuPercentOneCore": {k: describe(v) for k, v in cpu_values.items()},
                        "profiledGpuServiceExecutionPercent": describe(gpu_values),
                        "resourceByteAvailability": gpu["resources"], "binarySha256": cpu["manifestBinarySha256"],
                        "cpuEvidence": str(Path(label + suffix) / "result.json"),
                        "gpuEvidence": str(Path(label + "-metal") / "analysis.json")})

assert not any(a < d and c < b for a, b in cpu_windows for c, d in trace_windows), "CPU and formal profiler windows overlap"
print(json.dumps({"status": "27 CPU and27 profiled GPU windows replayed; mandatory frame/VRAM gates pending",
                  "cpuWindowCount": len(cpu_windows), "gpuWindowCount": gpu_window_count, "formalProfilerCpuOverlap": False,
                  "rows": summary, "thresholdsChanged": False, "releaseAcceptance": "pending", "windows": "pending"}, indent=2))

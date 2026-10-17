#!/usr/bin/env python3
"""Review the frozen 2026-10-17 UI journal; never operates or instruments the app."""
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
data = json.loads((root / "native-userpaths/result.json").read_text())
history = data["history"]
assert len(history) == 103 and data["errors"] == []
def package(row, suffix):
    return next(p for p in row["state"]["packages"] if p["id"].endswith(suffix))

old = package(data["initial"], "integrated-lyrics")
final_old = package(data["final"], "integrated-lyrics")
minimal = package(data["initial"], "coexistence-minimal")
upgraded = package(history[11], "coexistence-minimal")
rolled_back = package(history[12], "coexistence-minimal")
reimported = package(history[96], "coexistence-minimal")
assert old["versions"][0]["settings"] == {"text-size": 40}
assert final_old["previous"] == old["current"]
assert next(v for v in final_old["versions"] if v["digest"] == old["current"])["settings"] == {"text-size": 40}
assert upgraded["previous"] == minimal["current"] and upgraded["current"] == minimal["candidate"]
assert rolled_back["current"] == minimal["current"] and rolled_back["previous"] == minimal["candidate"]
assert not any(p["id"].endswith("coexistence-minimal") for p in history[94]["state"]["packages"])
assert reimported["current"] is None and reimported["versions"][0]["grants"] == []
assert history[94]["resources"]["activeSessions"] == 0
assert history[94]["resources"]["activeLegacyPorts"] == 1
assert history[47]["main"]["volume"] == .09 and history[48]["main"]["volume"] == .08
phases = []
# Explicit original-background changes, keyboard playback/volume, seeks, window
# hiding and track/loop changes are outside these plugin-only comparison ranges.
for name, start, end in [("initial-earth-plugin-transactions", 1, 14),
                         ("wave-permission-and-enable", 15, 27),
                         ("stellar-blade-effect-and-safe", 51, 58),
                         ("ellen-safe", 59, 64),
                         ("external-video-safe-after-window-reopen", 67, 70),
                         ("song-video-safe-after-loop", 75, 78),
                         ("web-uninstall-reimport-reauthorize", 89, 102)]:
    rows = history[start:end + 1]
    first = rows[0]
    checks = {
        "backgroundIdentity": all(r["background"] == first["background"] for r in rows),
        "backgroundPreference": all(r["visualMode"] == first["visualMode"] for r in rows),
        "mediaIdentityAndSource": all(r["main"] and
            (r["main"]["id"], r["main"]["source"]) ==
            (first["main"]["id"], first["main"]["source"]) for r in rows),
        "volumeAndPlaying": all(r["main"]["volume"] == .08 and not r["main"]["paused"] for r in rows),
        "mediaEventsUnchanged": all(r["main"]["events"] == first["main"]["events"] for r in rows),
        "timeMonotonic": all(b["main"]["time"] >= a["main"]["time"] for a, b in zip(rows, rows[1:])),
    }
    assert all(checks.values()), (name, checks)
    phases.append({"name": name, "historyIndicesInclusive": [start, end],
                   "checks": checks, "background": first["background"],
                   "startTime": first["main"]["time"], "endTime": rows[-1]["main"]["time"]})

loops = {}
for name in ["video-loop-diagnostic", "video-loop-song-diagnostic"]:
    loop = json.loads((root / ("native-userpaths/" + name + ".json")).read_text())
    samples = [r for r in loop["rows"] if r["kind"] == "sample"]
    wraps = []
    for a, b in zip(samples, samples[1:]):
        for av in a["videos"]:
            for bv in b["videos"]:
                if av["source"] and (av["id"], av["source"]) == (bv["id"], bv["source"]) and av["time"] > 119 and bv["time"] < 1:
                    wraps.append({"beforeAt": a["at"], "afterAt": b["at"], "before": av, "after": bv})
    assert len(wraps) == 1, (name, wraps)
    loops[name] = {"durationMs": loop["endedAt"] - loop["startedAt"],
                   "sampleCount": len(samples), "wraps": wraps,
                   "events": [r for r in loop["rows"] if r["kind"] != "sample"]}

result = {"status": "passed within reviewed native UI phases; not whole P4 acceptance",
          "scope": "103 capture-phase action observations plus AX/screenshots and separate Inspector-armed loop diagnostics",
          "phases": phases, "loops": loops,
          "transactionChecks": "legacy settings retained; real upgrade/rollback pointers; uninstall cleanup; reimport grants empty",
          "initialSafeMode": data["initial"]["state"]["safeMode"],
          "legacyBackup": data["final"]["legacyBackup"],
          "finalResources": data["final"]["resources"],
          "limitations": ["Native select option changes are corroborated by later state/AX, not all logged as click actions",
              "Initial actual resolved background is earth although raw visualMode is wave",
              "Song single-loop reload and explicit seek/track/window operations are not plugin-caused restarts",
              "Progress keyboard focus and VoiceOver acceptance remain incomplete",
              "Two actual Scenes are representative coexistence smoke, not full corpus fidelity",
              "No formal performance or natural RSS conclusions from this functional QA"],
          "windows": "pending", "thresholdsChanged": False, "releaseAcceptance": "pending"}
print(json.dumps(result, ensure_ascii=False, indent=2))

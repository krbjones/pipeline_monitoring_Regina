"""Export the corridor building-change results into compact files for the dashboard.

Run from anywhere (python dashboard/build_data.py). It reads:
    regina_pipelines.geojson                                  pipelines (EPSG:4326)
    output/corridor_1km.geojson                               1 km corridor outline
    output/buildings_corridor/building_changes_clean.geojson  changes from corridor_report.py
    output/buildings_corridor/pipeline_review/review_list.csv visual review verdicts (pipeline_review.py)
    sar/out/s1_dates.csv                                      Sentinel-1 step dates (sar/s1_dating.py), optional
    sar/out/photo_check/scored.csv                            SAR dates checked against air photos, optional
    sar/out/ts_p{5,56,107}.npz                                per-building Sentinel-1 series (sar/s1_timeseries.py), optional
and writes dashboard/public/data/:
    buildings.geojson  one polygon per building; short property names (see meta.json "fields")
    pipelines.geojson  pipeline segments with their licence attributes
    corridor.geojson   corridor outline
    meta.json          class lists, pipeline groups, distance-column order, summary counts

Each building carries "d": the distance in metres to the nearest pipeline of every
(substance, status) group in meta.json "groups" (-1 when over MAX_M), so the browser can
recompute distances when the user hides pipeline groups.
"""
import csv, json
from datetime import date
from pathlib import Path
from pyproj import Transformer
from shapely import STRtree
from shapely.geometry import mapping, shape
from shapely.ops import transform as T

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / "public" / "data"
BC = ROOT / "output" / "buildings_corridor"
MAX_M = 1500
SIMPLIFY_M = 0.15
to_utm = Transformer.from_crs(4326, 26913, always_xy=True).transform
to_ll = Transformer.from_crs(26913, 4326, always_xy=True).transform

SUBSTANCES = {  # SUBSTANCE value -> (key, label)
    "Natural Gas": ("gas", "Natural gas"),
    "Crude Oil": ("oil", "Crude oil"),
    "HVP Products": ("hvp", "HVP products (high vapour pressure)"),
    "LVP Products": ("lvp", "LVP products (low vapour pressure)"),
    "Miscellaneous Liquids": ("misc", "Miscellaneous liquids"),
    None: ("unk", "Not recorded"),
}
STATUSES = {
    "Operating": ("op", "Operating"),
    "Under Construction - New": ("uc", "Under construction"),
    "Discontinued": ("disc", "Discontinued"),
    "Abandoned": ("aban", "Abandoned"),
}
STATUS_CODE = {"new": "N", "removed": "R", "modified": "M", "unchanged": "U"}
PIPE_FIELDS = ["OBJECTID", "PIPELINENAME", "LICENCENUMBER", "LICENCEISSUEDATE", "SUBSTANCE", "SUBSTANCEQUALIFIER",
               "SEGMENTIDENTIFIER", "SEGMENTNUMBER", "SEGMENTSTATUS", "SEGMENTCONSTRUCTIONDATE", "OWNERNAME"]

def load(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))

def rnd(geom, nd=6):
    def r(c):
        return [round(c[0], nd), round(c[1], nd)] if not isinstance(c[0], (list, tuple)) else [r(x) for x in c]
    g = mapping(geom)
    return {"type": g["type"], "coordinates": r(g["coordinates"])}

def write(name, obj):
    (OUT / name).write_text(json.dumps(obj, separators=(",", ":")), encoding="utf-8")
    print(f"  {name}: {(OUT / name).stat().st_size / 1e6:.1f} MB")

def review_verdicts(feats, geoms):
    """Match review_list.csv rows to features by repeating pipeline_review.py's selection and order."""
    path = BC / "pipeline_review" / "review_list.csv"
    if not path.exists():
        return {}
    rows = list(csv.DictReader(open(path, encoding="utf-8")))
    sel = [i for i, f in enumerate(feats) if f["properties"]["status"] in ("new", "removed")
           and f["properties"]["reliable"] and f["properties"]["pipeline_m"] <= 100]
    sel.sort(key=lambda i: feats[i]["properties"]["pipeline_m"])
    assert len(sel) == len(rows), f"review list has {len(rows)} rows, selection has {len(sel)}"
    out = {}
    for i, r in zip(sel, rows):
        p = shape(feats[i]["geometry"]).representative_point()
        assert abs(p.x - float(r["lon"])) < 2e-6 and abs(p.y - float(r["lat"])) < 2e-6, f"review row {r['id']} mismatch"
        if r["verdict"]:
            out[i] = (r["id"], r["verdict"], r["note"])
    return out

SAR_LAST = "2024-10-31"   # steps after the 2024 air photo were all wrong in the photo check: dropped

def sar_dates():
    """Per-building Sentinel-1 step (new: brightening, removed: darkening) from sar/s1_dating.py.
    Kept only when flagged and dated on or before SAR_LAST."""
    path = ROOT / "sar" / "out" / "s1_dates.csv"
    if not path.exists():
        return {}, {}
    out = {}
    for r in csv.DictReader(open(path, encoding="utf-8")):
        if r["status"] in ("N", "R") and r["flagged"] == "1" and r["date_hi"] <= SAR_LAST:
            out[int(r["id"])] = (r["date_lo"], r["date_hi"], float(r["t"]), int(r["track"]))
    checks = {}
    pc = ROOT / "sar" / "out" / "photo_check" / "scored.csv"
    if pc.exists():
        for r in csv.DictReader(open(pc, encoding="utf-8")):
            checks[int(r["id"])] = (r["result"], r["photo_bracket"])
    return out, checks

def sar_series(feats, sar):
    """Radar series for SAR-dated buildings, as plotted in the popup: mean of VV and VH in dB,
    May-Oct only, minus each date's median over reliable unchanged buildings (as in sar/s1_dating.py)."""
    import numpy as np
    S = np.array([STATUS_CODE[f["properties"]["status"]] for f in feats])
    R = np.array([bool(f["properties"]["reliable"]) for f in feats])
    out = {"dates": {}, "b": {}}
    for tr in sorted({v[3] for v in sar.values()}):
        z = np.load(ROOT / "sar" / "out" / f"ts_p{tr}.npz")
        dates = [str(d) for d in z["dates"]]
        keep = np.array([5 <= int(d[5:7]) <= 10 for d in dates])
        with np.errstate(divide="ignore", invalid="ignore"):
            db = 0.5 * (10 * np.log10(z["vv"][keep]) + 10 * np.log10(z["vh"][keep]))
        db = db - np.nanmedian(np.where((S == "U") & R, db, np.nan), axis=1, keepdims=True)
        out["dates"][tr] = [d for d, k in zip(dates, keep) if k]
        for i, v in sar.items():
            if v[3] == tr:
                out["b"][i] = [tr, [None if not np.isfinite(x) else round(float(x), 1) for x in db[:, i]]]
    return out

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    print("pipelines")
    pf = load(ROOT / "regina_pipelines.geojson")["features"]
    groups, gidx, pipes_out, members = [], {}, [], {}
    for f in pf:
        p = f["properties"]
        sk, _ = SUBSTANCES[p["SUBSTANCE"]]
        tk, _ = STATUSES[p["SEGMENTSTATUS"]]
        key = f"{sk}|{tk}"
        if key not in gidx:
            gidx[key] = len(groups); groups.append({"substance": sk, "status": tk})
        g = shape(f["geometry"])
        members.setdefault(key, []).append(T(to_utm, g))
        props = {k: p.get(k) for k in PIPE_FIELDS}
        props.update(substance=sk, status=tk)
        pipes_out.append({"type": "Feature", "properties": props, "geometry": rnd(g)})
    write("pipelines.geojson", {"type": "FeatureCollection", "features": pipes_out})
    trees = [(STRtree(members[f"{g['substance']}|{g['status']}"]), members[f"{g['substance']}|{g['status']}"])
             for g in groups]

    print("corridor")
    write("corridor.geojson", load(ROOT / "output" / "corridor_1km.geojson"))

    print("buildings")
    feats = load(BC / "building_changes_clean.geojson")["features"]
    geoms = [T(to_utm, shape(f["geometry"])) for f in feats]
    verdicts = review_verdicts(feats, geoms)
    sar, checks = sar_dates()
    out, summary = [], {}
    for i, (f, g) in enumerate(zip(feats, geoms)):
        p = f["properties"]
        d = []
        for tree, gs in trees:
            j = tree.nearest(g)
            dist = g.distance(gs[int(j)])
            d.append(round(dist) if dist <= MAX_M else -1)
        props = {"s": STATUS_CODE[p["status"]], "a": round(g.area), "r": int(bool(p["reliable"])),
                 "ov": p["overlap"], "iou": p["iou"], "pm": p["pipeline_m"], "pid": p["pipeline_id"], "d": d}
        if i in verdicts:
            props["rid"], props["v"], props["n"] = verdicts[i]
        if i in sar:
            props["sl"], props["sh"], props["st"], props["sp"] = sar[i]
        if i in checks:
            props["pc"], props["pb"] = checks[i]
        simp = g.simplify(SIMPLIFY_M, preserve_topology=True)
        out.append({"type": "Feature", "properties": props, "geometry": rnd(T(to_ll, simp))})
        k = p["status"]; summary[k] = summary.get(k, 0) + 1
    write("buildings.geojson", {"type": "FeatureCollection", "features": out})
    if sar:
        write("sar_series.json", sar_series(feats, sar))

    meta = {
        "generated": date.today().isoformat(),
        "years": ["2016", "2024"],
        "groups": groups,
        "substances": [{"key": k, "label": l, "source": s} for s, (k, l) in SUBSTANCES.items()],
        "statuses": [{"key": k, "label": l, "source": s} for s, (k, l) in STATUSES.items()],
        "counts": summary,
        "reviewed": len(verdicts),
        "sar": {"dated": len(sar), "last": SAR_LAST, "checked": len(checks),
                "source": "Sentinel-1 RTC (Microsoft Planetary Computer, processed by Catalyst), paths 5, 56, 107"},
        "max_distance_m": MAX_M,
        "fields": {"s": "change class N/R/M/U", "a": "area m2", "r": "reliable (both years imaged, >= 40 m2)",
                   "ov": "overlap with other year", "iou": "IoU with other year", "pm": "distance to nearest pipeline m",
                   "pid": "nearest pipeline OBJECTID", "d": "distance m to nearest pipeline per group (-1 = > max)",
                   "rid": "review sheet number", "v": "visual review verdict", "n": "review note",
                   "sl": "SAR step: last date before", "sh": "SAR step: first date after", "st": "SAR step t statistic",
                   "sp": "Sentinel-1 relative orbit", "pc": "photo check of SAR date", "pb": "photo bracket (years)"},
    }
    write("meta.json", meta)
    print(json.dumps(summary), f"reviewed={len(verdicts)}", f"groups={len(groups)}")

if __name__ == "__main__":
    main()

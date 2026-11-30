"""One-time bootstrap of data/cz-calendar.json (fixed-date texts) from the reference years.

Movable items (Easter, daylight saving) are removed here; they are computed by src/calendar.ts.
Red days are NOT taken from here; they come from the law list in src/calendar.ts.
After bootstrapping, data/cz-calendar.json is the maintained source (edit it by hand for new years).

Usage: python -I scripts/derive_calendar_data.py
"""
import json, datetime as dt
from collections import defaultdict, OrderedDict

MOVABLE = ("Velký pátek", "Velikonoční neděle", "Velikonoční pondělí", "Ve 2h začíná letní čas", "Ve 3h končí letní čas")
years = range(2025, 2031)
per_md = defaultdict(dict)  # md -> year -> [segments]
for y in years:
    for w in json.load(open(f"data/reference/beda-{y}.json", encoding="utf8")):
        mon = dt.date.fromisocalendar(w["year"], w["week"], 1)
        for i, d in enumerate(w["days"]):
            date = mon + dt.timedelta(days=i)
            segs = [s for s in d["text"].split(" ● ") if not s.replace(" ", " ").startswith(MOVABLE)]
            per_md[date.strftime("%m-%d")][date.year] = segs

days = OrderedDict()
for md in sorted(per_md):
    by_year = per_md[md]
    seen = list(by_year)  # years for which we have this date
    order, years_of = [], defaultdict(set)
    for y in sorted(by_year):
        for s in by_year[y]:
            if s not in order: order.append(s)
            years_of[s].add(y)
    out = []
    for s in order:
        ys = years_of[s]
        if ys == set(seen):
            out.append(s)
        else:
            e = {"text": s}
            if min(ys) > min(seen): e["from"] = min(ys)
            if max(ys) < max(seen): e["until"] = max(ys)
            assert ys == set(y for y in seen if e.get("from", 0) <= y <= e.get("until", 9999)), (md, s, ys)
            out.append(e)
    days[md] = out

data = {
    "description": "Czech calendar: fixed-date texts per day (name days, fixed holidays and significant days, customs). "
                   "Segments are joined with ' ● '. A segment can be limited to years with 'from'/'until'. "
                   "Wording follows kalendar.beda.cz (checked against Wikipedia name days and law 245/2000 Sb.). "
                   "Easter and daylight saving are computed, not listed here.",
    "days": days,
}
json.dump(data, open("data/cz-calendar.json", "w", encoding="utf8"), ensure_ascii=False, indent=1)
print(len(days), "days;", "year-limited:", {md: v for md, v in days.items() if any(isinstance(x, dict) for x in v)})

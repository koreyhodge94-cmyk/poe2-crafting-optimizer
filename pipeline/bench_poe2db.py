"""Forgemaster/Reforging Bench "X of a Kind" recipes (3 of one item -> 1 of the next) from poe2db's Reforging_Bench page.

These are fixed conversions, so the optimizer can buy the cheaper route (e.g. 3 Lesser essences -> 1 essence).
Usage: python3 pipeline/bench_poe2db.py   (writes data/build/bench_recipes.json)
"""
import html
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from essences_poe2db import RAW, ROOT, fetch  # noqa: E402


def main():
    fetch("Reforging_Bench")
    page = open(os.path.join(RAW, "Reforging_Bench.html"), encoding="utf-8", errors="ignore").read()
    start = page.index("X of a Kind Recipe")
    end = page.index("</table>", start)
    recipes = []
    for row in re.findall(r"<tr>(.*?)</tr>", page[start:end], re.S):
        cells = re.findall(r"<td>(.*?)</td>", row, re.S)
        if len(cells) < 2:
            continue
        text = lambda c: html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c))).strip()
        out, inp = text(cells[0]), text(cells[1])
        m = re.fullmatch(r"(\d+)x (.+)", inp)
        if not m:
            raise SystemExit(f"Unparsed recipe row: {out!r} <- {inp!r}")
        recipes.append({"output": out, "input": m.group(2), "count": int(m.group(1)), "note": text(cells[2]) if len(cells) > 2 else ""})
    if len(recipes) < 80:
        raise SystemExit(f"Only {len(recipes)} recipes parsed; page layout changed?")
    with open(os.path.join(ROOT, "data", "build", "bench_recipes.json"), "w") as f:
        json.dump(recipes, f, indent=1)
    print(f"{len(recipes)} recipes")


if __name__ == "__main__":
    main()

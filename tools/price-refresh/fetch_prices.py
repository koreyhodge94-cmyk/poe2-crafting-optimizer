"""Standalone poe.ninja price fetch for the web app (no repo needed; run every 2 hours by a scheduled task).
Writes prices-live.json: {"fetchedAt", "league", "source", "prices": {item name: [divines, lowVolume 0/1]}}.
Usage: python3 fetch_prices.py OUT_DIR"""
import json, os, sys, time, urllib.parse, urllib.request
LEAGUE = "Conquerors of Wraeclast"
TYPES = ["Currency", "Fragments", "Abyss", "Essences", "SoulCores", "Idols", "Runes", "Ritual",
         "Expedition", "Delirium", "Breach", "Verisium", "Forgemarks"]
UA = {"User-Agent": "poe2-crafting-optimizer/0.1 (personal crafting tool; low volume)"}
prices = {}
for t in TYPES:
    url = "https://poe.ninja/poe2/api/economy/exchange/current/overview?" + urllib.parse.urlencode({"league": LEAGUE, "type": t})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                d = json.load(r)
            break
        except Exception:
            if attempt == 3:
                raise
            time.sleep(3 * 2 ** attempt)
    names = {i["id"]: i["name"] for i in d.get("items", [])}
    for line in d.get("lines", []):
        v, vol, name = line.get("primaryValue"), line.get("volumePrimaryValue") or 0, names.get(line["id"])
        if name and isinstance(v, (int, float)) and v > 0:
            prices[name] = [float(f"{v:.6g}"), 1 if vol / v < 10 else 0]
    time.sleep(1)
if len(prices) < 100:
    sys.exit(f"only {len(prices)} prices; refusing to publish a broken price list")
out = os.path.join(sys.argv[1], "prices-live.json")
with open(out, "w") as f:
    json.dump({"fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "league": LEAGUE, "source": "poe.ninja", "prices": prices}, f, separators=(",", ":"))
print(out, len(prices), "prices")

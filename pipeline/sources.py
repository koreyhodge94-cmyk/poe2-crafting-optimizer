"""Pinned data sources. Every build records exactly which version of each source it used.

Update a pin deliberately (new patch), re-run the build, and review the diff report.
"""
import hashlib, json, os, subprocess, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")

# Game data: client data exported by the community RePoE fork (automated per patch).
GAME_REPO = "https://github.com/repoe-fork/poe2"
GAME_PIN = {"commit": "70f3cab9de23ffec9f1f514741074f02380405ab", "patch": "1.0.0.4"}
# Baseline used to decide whether a mod changed since community weights were last measured
# (Craft of Exile changelog: weights last refreshed 2025-12-20, patch 0.4).
GAME_BASELINE = {"commit": "26f7969", "patch": "0.4.0.4.3"}
GAME_FILES = ["data/mods.json", "data/base_items.json", "data/item_classes.json", "data/tag_details.json"]

# Community weights: Prohibited Library (Krakenbul) recombinator data, as published by Craft of Exile.
COE_URL = "https://www.craftofexile.com/json/poe2/main/poec_data.json"
COE_PRICES_URL = "https://www.craftofexile.com/json/poe2/prices/poec_prices.json"
UA = {"User-Agent": "Mozilla/5.0 (poe2-crafting-optimizer data pipeline)"}

# Market data: poe.ninja PoE2 exchange (refreshes about hourly). Used for prices and to see which items trade live.
NINJA_LEAGUE = "Conquerors of Wraeclast"
NINJA_TYPES = ["Currency", "Fragments", "Abyss", "Essences", "SoulCores", "Idols", "Runes", "Ritual",
               "Expedition", "Delirium", "Breach", "Verisium", "Forgemarks"]
NINJA_UA = {"User-Agent": "poe2-crafting-optimizer/0.1 (personal crafting tool; low volume)"}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _git(*args, cwd=None):
    return subprocess.run(["git", "-c", "gc.auto=0", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout


def fetch_game():
    repo = os.path.join(RAW, "repoe-poe2")
    if not os.path.isdir(repo):
        _git("clone", "--filter=blob:none", "--no-checkout", "--shallow-since=2025-12-15", GAME_REPO, repo)
    else:
        _git("fetch", "--filter=blob:none", "origin", "master", cwd=repo)
    out = {}
    for tag, pin in (("current", GAME_PIN), ("baseline", GAME_BASELINE)):
        d = os.path.join(RAW, "game", tag)
        os.makedirs(d, exist_ok=True)
        for f in GAME_FILES:
            dest = os.path.join(d, os.path.basename(f))
            if tag == "baseline" and f != "data/mods.json":
                continue
            with open(dest, "w") as fh:
                fh.write(_git("show", f"{pin['commit']}:{f}", cwd=repo))
            out[f"game/{tag}/{os.path.basename(f)}"] = {"source": GAME_REPO, **pin, "file": f, "sha256": sha256(dest)}
    return out


def fetch_url(url, name):
    dest = os.path.join(RAW, name)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r, open(dest, "wb") as f:
        f.write(r.read())
    return {name: {"source": url, "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sha256": sha256(dest)}}


def fetch_ninja():
    import urllib.parse
    out = {}
    for t in NINJA_TYPES:
        q = urllib.parse.urlencode({"league": NINJA_LEAGUE, "type": t})
        url = f"https://poe.ninja/poe2/api/economy/exchange/current/overview?{q}"
        dest = os.path.join(RAW, "ninja", f"{t}.json")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with urllib.request.urlopen(urllib.request.Request(url, headers=NINJA_UA), timeout=60) as r, open(dest, "wb") as f:
            f.write(r.read())
        out[f"ninja/{t}.json"] = {"source": url, "league": NINJA_LEAGUE,
                                  "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sha256": sha256(dest)}
        time.sleep(1)
    return out


def main():
    manifest = {}
    manifest.update(fetch_game())
    manifest.update(fetch_url(COE_URL, "coe/poec_data.json"))
    manifest.update(fetch_url(COE_PRICES_URL, "coe/poec_prices.json"))
    manifest.update(fetch_ninja())
    with open(os.path.join(ROOT, "data", "sources.lock.json"), "w") as f:
        json.dump(manifest, f, indent=1, sort_keys=True)
    print(json.dumps(manifest, indent=1))


if __name__ == "__main__":
    main()

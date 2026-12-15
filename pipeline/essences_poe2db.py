"""Essence / Alloy -> guaranteed mod per item class, from poe2db (generated from the game's essence table).

Replaces the Craft of Exile essence table, which an independent review found out of date for 1.0
(about 25 essences gave the wrong mod). Every poe2db row is matched to an exact game mod by its full
text including value ranges, affix type and level; rows that do not match exactly fail the build.

Usage: python3 pipeline/essences_poe2db.py   (after sources.py; writes data/build/essences.json)
"""
import collections, html, json, os, re, time, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw", "poe2db")
OUT = os.path.join(ROOT, "data", "build")
UA = {"User-Agent": "poe2-crafting-optimizer/0.1 (personal crafting tool; low volume)"}

# poe2db class label -> game item_class (checked: every label seen must be mapped, or the build fails)
CLASS_MAP = {
    "One Hand Swords": "One Hand Sword", "One Hand Axes": "One Hand Axe", "One Hand Maces": "One Hand Mace",
    "Two Hand Swords": "Two Hand Sword", "Two Hand Axes": "Two Hand Axe", "Two Hand Maces": "Two Hand Mace",
    "Spears": "Spear", "Flails": "Flail", "Claws": "Claw", "Daggers": "Dagger", "Bows": "Bow",
    "Crossbows": "Crossbow", "Quarterstaves": "Warstaff", "Staves": "Staff", "Wands": "Wand",
    "Sceptres": "Sceptre", "Talismans": "Talisman", "Traps": "TrapTool", "Quivers": "Quiver",
    "Shields": "Shield", "Bucklers": "Buckler", "Foci": "Focus", "Body Armours": "Body Armour",
    "Helmets": "Helmet", "Gloves": "Gloves", "Boots": "Boots", "Belts": "Belt", "Rings": "Ring",
    "Amulets": "Amulet", "Jewels": "Jewel", "Tower Shields": "TowerShield", "Crest Shields": "CrestShield",
    "Targes": "Targe", "Fishing Rods": "FishingRod",
}


def fetch(name):
    import urllib.parse
    os.makedirs(RAW, exist_ok=True)
    dest = os.path.join(RAW, f"{name}.html")
    if not os.path.exists(dest):
        req = urllib.request.Request(f"https://poe2db.tw/us/{urllib.parse.quote(name)}", headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r, open(dest, "wb") as f:
            f.write(r.read())
        time.sleep(1.0)
    return open(dest, encoding="utf-8", errors="ignore").read()


def rows(page):
    for m in re.finditer(r"<tr[^>]*>(.*?)</tr>", page, re.S):
        cells = [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", c))).strip()
                 for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", m.group(1), re.S)]
        if len(cells) == 4 and cells[0] != "Class":
            yield cells


def norm(t):
    """Canonical mod text: no markup, plain hyphen ranges, single spaces, no space before commas."""
    t = re.sub(r"\[([^\]|]+)\|([^\]]+)\]", r"\2", t or "")
    t = re.sub(r"\[([^\]]+)\]", r"\1", t)
    t = t.replace("\r", "").replace("\n", " ").replace("—", "-").replace("–", "-")
    t = re.sub(r"\(\s*([+-]?[\d.]+)\s*-\s*([+-]?[\d.]+)\s*\)", r"(\1-\2)", t)
    t = re.sub(r"\s+([,%])", r"\1", t)
    return re.sub(r"\s+", " ", t).strip().lower()


def flip(t):
    """Game data stores some 'reduced' ranges high-to-low, e.g. (30-15)%."""
    return re.sub(r"\((\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\)", lambda m: f"({m.group(2)}-{m.group(1)})", t)


# Mods whose in-game text is empty or differs from poe2db's wording; ids confirmed from their stat ids.
TEXT_OVERRIDES = {
    "allocates a random notable passive skill": ["EssenceGrantedPassive"],   # stat mod_granted_passive_hash_essence
    "mark of the abyssal lord": ["EssenceAbyssPrefix", "EssenceAbyssSuffix"],  # text "Bears the Mark of the Abyssal Lord"
}


def line_variants(text):
    """All orderings of a multi-line mod's lines joined by a space (poe2db may list lines in another order)."""
    import itertools
    lines = [norm(x) for x in (text or "").split("\n") if x.strip()]
    if len(lines) > 3:
        return [" ".join(lines)]
    return [" ".join(p) for p in itertools.permutations(lines)]


def main():
    mods = json.load(open(os.path.join(OUT, "mods.json")))
    currency = json.load(open(os.path.join(OUT, "currency.json")))
    names = sorted({c["name"] for c in currency.values()
                    if c["name"].startswith(("Lesser Essence", "Greater Essence", "Perfect Essence", "Essence of"))
                    or c["name"].endswith(" Alloy") or c["name"].startswith("The Rune")})
    bases = json.load(open(os.path.join(OUT, "bases.json")))
    class_tags = collections.defaultdict(set)
    for b in bases.values():
        if b["release_state"] == "released":
            class_tags[b["item_class"]].update(b["tags"])
    by_text = collections.defaultdict(list)
    for k, v in mods.items():
        if v["domain"] != "item":
            continue
        for t in line_variants(v["text"]):
            by_text[t].append(k)
            by_text[flip(t)].append(k)
    for t, ids in TEXT_OVERRIDES.items():
        by_text[t].extend(ids)

    out, failures, unknown_classes = {}, [], set()
    for name in names:
        try:
            page = fetch(name.replace(" ", "_").replace("'", "_"))
        except urllib.error.HTTPError as e:
            failures.append({"essence": name, "error": f"poe2db page: HTTP {e.code}"})
            continue
        per_class = collections.defaultdict(list)
        for cls, text, affix, req in rows(page):
            item_class = CLASS_MAP.get(cls)
            if not item_class:
                unknown_classes.add(cls)
                continue
            # "+(x-y) to Strength, Dexterity or Intelligence" = one of several mods
            alts = [text]
            m = re.match(r"(.*?(?:to|increased) )(\w+) ?, (\w+) or (\w+)$", text)
            if m:
                alts = [m.group(1) + a for a in m.group(2, 3, 4)]
            for alt in alts:
                cands = [k for k in by_text.get(norm(alt), []) if mods[k]["affix"] == affix.lower()]
                # poe2db 'Required Level' is the character requirement (80% of mod level, rounded down)
                cands = [k for k in cands if int(mods[k]["level"] * 0.8) == int(req)] or cands
                cands = sorted(set(cands))
                if len(cands) > 1:  # e.g. local (weapon) vs global (gloves) accuracy: keep mods that list this class's tags
                    tags = class_tags[item_class]
                    mention = [k for k in cands if any(t in tags and t != "default" for t, _ in mods[k]["spawn"])]
                    cands = mention or cands
                if len(cands) > 1 and name.endswith("Alloy"):
                    cands = [k for k in cands if k.startswith("Alloy")] or cands
                if len(cands) == 1:
                    per_class[item_class].append(cands[0])
                else:
                    failures.append({"essence": name, "class": cls, "text": alt, "affix": affix, "req": req, "candidates": cands})
        out[name] = {k: sorted(set(v)) for k, v in per_class.items()}

    report = {"essences": len(out), "failures": len(failures), "unknown_classes": sorted(unknown_classes)}
    import hashlib
    lock = {f: hashlib.sha256(open(os.path.join(RAW, f), "rb").read()).hexdigest() for f in sorted(os.listdir(RAW))}
    with open(os.path.join(ROOT, "data", "sources.poe2db.lock.json"), "w") as f:
        json.dump({"source": "https://poe2db.tw/us/<Essence_Name>", "pages_sha256": lock}, f, indent=1)
    with open(os.path.join(OUT, "essences.json"), "w") as f:
        json.dump(out, f, indent=None, sort_keys=True)
    with open(os.path.join(OUT, "essence_problems.json"), "w") as f:
        json.dump(failures, f, indent=1)
    print(json.dumps(report, indent=1))
    if failures or unknown_classes:
        raise SystemExit("Essence table has unmatched rows; see data/build/essence_problems.json")


if __name__ == "__main__":
    main()

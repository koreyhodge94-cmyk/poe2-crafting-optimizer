"""Build the crafting database from pinned sources (run pipeline/sources.py first).

Outputs (data/build/):
  mods.json     every rollable affix in the current patch, with stats, level, groups, spawn rules
  bases.json    equipment base items with their tags
  weights.json  community spawn weights per (mod, base group) with a status for each
  report.json   counts used for the coverage summary

Weight status values (see docs/weights.md):
  measured           community weight exists and the mod is unchanged since the weights were measured (0.4)
  measured_changed   community weight exists but the mod's values, level or spawn tags changed since 0.4
  unknown            no measured weight (placeholder "1", or no community entry at all)
  conflict           sources disagree on whether the mod can roll on this base
"""
import collections, json, os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "data", "build")

AFFIX_DOMAINS = {"item", "desecrated", "flask", "misc", "tablet", "conquerors"}
AFFIXES = {"prefix", "suffix"}
COE_MGROUP_DOMAINS = {"1": {"item", "flask", "misc", "tablet", "conquerors"}, "10": {"desecrated"}}
# Craft of Exile says these bases cannot be recombined, so their weights were estimated from trade listings.
ESTIMATED_BASE_TAGS = {"jewel", "utility_flask", "tower_augment", "map"}


def load_js_json(path):
    t = open(path, encoding="utf-8").read()
    return json.loads(t[t.index("=") + 1:].rstrip().rstrip(";"))


def affix_mods(mods):
    return {k: v for k, v in mods.items() if v["domain"] in AFFIX_DOMAINS and v["generation_type"] in AFFIXES}


def spawn_weight(mod, tags):
    """Game rule: the first entry in the mod's spawn list whose tag the item has decides."""
    tagset = set(tags)
    for s in mod["spawn_weights"]:
        if s["tag"] in tagset:
            return s["weight"]
    return 0


def spawn_list(mod):
    return [(s["tag"], s["weight"]) for s in mod["spawn_weights"]]


_NUM = re.compile(r"\(?[+-]?\d+(?:\.\d+)?(?:\s*-\s*[+-]?\d+(?:\.\d+)?)?\)?")
_LINK = re.compile(r"\[([^\]|]+)\|([^\]]+)\]|\[([^\]]+)\]")


def norm_text(t):
    """Template form of a mod line, so CoE's '#% increased X' compares with game '(10-20)% increased [X|X]'."""
    if not t:
        return ""
    t = _LINK.sub(lambda m: m.group(2) or m.group(3), t)
    t = _NUM.sub("#", t.replace("\r", "").replace("\n", ", "))
    t = t.replace("+#", "#").replace("-#", "#")
    return re.sub(r"\s+", " ", t).strip().lower()


def stat_sig(mod):
    return [(s["id"], s["min"], s["max"]) for s in mod["stats"]]


def classify_changes(cur, base):
    out = {}
    for k, v in cur.items():
        b = base.get(k)
        if b is None:
            out[k] = {"since_0_4": "new"}
            continue
        changes = []
        if stat_sig(v) != stat_sig(b):
            changes.append("values")
        if spawn_list(v) != spawn_list(b):
            changes.append("spawn_tags")
        if sorted(v["groups"]) != sorted(b["groups"]):
            changes.append("groups")
        if sorted(v.get("implicit_tags", [])) != sorted(b.get("implicit_tags", [])):
            changes.append("mod_tags")
        if v["domain"] != b["domain"]:
            changes.append("domain")
        if v["required_level"] != b["required_level"]:
            changes.append("level")
        if v["generation_type"] != b["generation_type"]:
            changes.append("affix_type")
        out[k] = {"since_0_4": "changed", "changes": changes} if changes else {"since_0_4": "unchanged"}
    return out


LIMIT_STATS = {"local_maximum_prefixes_allowed_+": "prefix", "local_maximum_suffixes_allowed_+": "suffix"}


def affix_limit_delta(implicit_ids, all_mods):
    """Some base implicits change how many prefixes/suffixes the item may have (e.g. Penumbra Ring)."""
    delta = {"prefix": 0, "suffix": 0}
    for mid in implicit_ids:
        for st in all_mods.get(mid, {}).get("stats", []):
            side = LIMIT_STATS.get(st["id"])
            if side:
                if st["min"] != st["max"]:
                    raise ValueError(f"Variable affix-limit implicit {mid}")
                delta[side] += st["min"]
    return delta


def build_bases(base_items, coe, all_mods):
    coe_bases = {b["id_base"]: b["name_base"] for b in coe["bases"]["seq"]}
    coe_by_item = {}
    for bi in coe["bitems"]["seq"]:
        coe_by_item.setdefault(bi["name_bitem"], coe_bases.get(bi["id_base"], f"{bi['name_bitem']} (CoE base {bi['id_base']})"))
    keep = {}
    for k, v in base_items.items():
        if v.get("domain") not in ("item", "flask", "misc", "undefined") or not v.get("tags") or v["name"].startswith("[DNT"):
            continue
        keep[k] = {"name": v["name"], "item_class": v["item_class"], "tags": v["tags"],
                   "drop_level": v.get("drop_level"), "release_state": v.get("release_state"),
                   "implicits": v.get("implicits", []), "weight_group": coe_by_item.get(v["name"]),
                   "affix_limit_delta": affix_limit_delta(v.get("implicits", []), all_mods),
                   "max_quality_bonus": sum(st["max"] for mid in v.get("implicits", []) for st in all_mods.get(mid, {}).get("stats", [])
                                            if st["id"] == "local_maximum_quality_+")}
    return keep


def match_coe(coe, mods, base_items):
    """Attach Craft of Exile weights to game mods.

    CoE stores weights per (CoE modifier, CoE base, tier ilvl). We find the game mod by:
    shared mod group + same affix type + rolls on that base's game tags + required level == tier ilvl,
    using value ranges to break ties.
    """
    by_name = collections.defaultdict(list)
    for v in base_items.values():
        by_name[v["name"]].append(tuple(v["tags"]))
    items_of_base = collections.defaultdict(list)
    for bi in coe["bitems"]["seq"]:
        items_of_base[bi["id_base"]].append(bi["name_bitem"])
    coe_bases = {b["id_base"]: b for b in coe["bases"]["seq"]}
    for bid, names in items_of_base.items():  # some CoE bases exist only in bitems
        coe_bases.setdefault(bid, {"id_base": bid, "name_base": f"{names[0]} (CoE base {bid})"})
    base_tags = {}
    for bid in coe_bases:
        tagsets = [t for n in items_of_base[bid] for t in by_name.get(n, [])]
        if tagsets:
            base_tags[bid] = collections.Counter(tagsets).most_common(1)[0][0]

    by_group = collections.defaultdict(list)
    for k, v in mods.items():
        for g in v["groups"]:
            by_group[(g, v["generation_type"])].append(k)

    coe_mods = {m["id_modifier"]: m for m in coe["modifiers"]["seq"]}
    weights = collections.defaultdict(dict)  # mod_id -> coe_base_name -> weight
    stats = collections.Counter()
    unmatched = []
    for mid, per_base in coe["tiers"].items():
        cm = coe_mods.get(mid)
        if not cm or cm["affix"] not in AFFIXES:
            continue
        # CoE mod groups: 1 = Base, 10 = Desecrated, 13 = Essence (essence-granted, weight 0; not random rolls)
        if cm["id_mgroup"] not in COE_MGROUP_DOMAINS:
            stats["skipped_essence_group"] += sum(len(t) for t in per_base.values())
            continue
        allowed_domains = COE_MGROUP_DOMAINS[cm["id_mgroup"]]
        coe_text = norm_text(cm["name_modifier"])
        groups = (json.loads(cm["modgroups"]) if cm.get("modgroups") else None) or []
        for bid, tiers in per_base.items():
            tags = base_tags.get(bid)
            bname = coe_bases.get(bid, {}).get("name_base", bid)
            if not tags:
                stats["coe_base_unmapped"] += len(tiers)
                continue
            pool = {k for g in groups for k in by_group.get((g, cm["affix"]), [])
                    if mods[k]["domain"] in allowed_domains and spawn_weight(mods[k], tags) > 0}
            for t in tiers:
                cands = [k for k in pool if mods[k]["required_level"] == int(t["ilvl"])]
                if len(cands) > 1:  # siblings in one group: decide by the mod's wording
                    by_text = [k for k in cands if norm_text(mods[k].get("text")) == coe_text]
                    if by_text:
                        cands = by_text
                if len(cands) > 1 and t.get("nvalues"):
                    nv = [sorted(map(abs, x)) if isinstance(x, list) else [abs(x)] * 2 for x in json.loads(t["nvalues"])]
                    by_val = [k for k in cands if [sorted((abs(s["min"]), abs(s["max"]))) for s in mods[k]["stats"]][:len(nv)] == nv]
                    cands = by_val or cands
                if len(cands) == 1:
                    weights[cands[0]].setdefault(bname, []).append(int(t["weighting"]))
                    stats["matched"] += 1
                else:
                    stats["ambiguous" if cands else "no_game_mod"] += 1
                    unmatched.append({"coe_mod": cm["name_modifier"], "coe_base": bname, "ilvl": t["ilvl"],
                                      "groups": groups, "candidates": sorted(cands)[:5]})
    return weights, stats, unmatched, {coe_bases[b]["name_base"]: list(t) for b, t in base_tags.items()}


NINJA_ALIASES = {  # poe.ninja short ids
    "alch": "Orb of Alchemy", "annul": "Orb of Annulment", "aug": "Orb of Augmentation", "transmute": "Orb of Transmutation",
    "regal": "Regal Orb", "vaal": "Vaal Orb", "chance": "Orb of Chance", "bauble": "Glassblower's Bauble",
    "etcher": "Arcanist's Etcher", "scrap": "Armourer's Scrap", "whetstone": "Blacksmith's Whetstone",
    "gcp": "Gemcutter's Prism", "wisdom": "Scroll of Wisdom", "artificers": "Artificer's Orb", "mirror": "Mirror of Kalandra",
    "divine": "Divine Orb", "exalted": "Exalted Orb", "chaos": "Chaos Orb",
}
CURRENCY_CLASSES = {"StackableCurrency", "Omen", "SoulCore", "Currency", "IncubatorStackable"}


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("'", "")).strip("-")


def build_currency(base_items):
    """Crafting items from the game data, with live market data where poe.ninja has it.

    'traded' only proves the item exists in the current league. Absence from poe.ninja does NOT prove
    an item is gone (low-volume items are missing too); those stay 'data_only' until checked by hand.
    """
    market = {}
    ninja_dir = os.path.join(RAW, "ninja")
    rates = {}
    for fn in sorted(os.listdir(ninja_dir)) if os.path.isdir(ninja_dir) else []:
        d = json.load(open(os.path.join(ninja_dir, fn)))
        rates = d["core"]["rates"] or rates
        for line in d["lines"]:
            market[line["id"]] = {"category": fn[:-5], "divine": line["primaryValue"],
                                  "volume_divine": line.get("volumePrimaryValue")}
    out = {}
    for k, v in base_items.items():
        if v["item_class"] not in CURRENCY_CLASSES or v.get("release_state") == "unreleased" or not v["name"].strip():
            continue
        name = v["name"]
        sid = slug(name)
        alias = next((a for a, n in NINJA_ALIASES.items() if n == name), None)
        m = market.get(sid) or (market.get(alias) if alias else None)
        if name.startswith("Thaumaturgic Flux (Level "):
            m = market.get("thaumaturgic-flux-" + name.split()[-1].rstrip(")"))
        prop = v.get("properties", {})
        out[k] = {"name": name, "item_class": v["item_class"], "description": prop.get("description"),
                  "directions": prop.get("directions"), "drop_level": v.get("drop_level"),
                  "release_state": v.get("release_state"), "tags": v.get("tags", []),
                  "live": "traded" if m else "data_only", "market": m}
    return out, rates


def main():
    cur_all = json.load(open(os.path.join(RAW, "game/current/mods.json")))
    base_all = json.load(open(os.path.join(RAW, "game/baseline/mods.json")))
    base_items = json.load(open(os.path.join(RAW, "game/current/base_items.json")))
    coe = load_js_json(os.path.join(RAW, "coe/poec_data.json"))
    # tags the game shows on mods and uses for crafting (Homogenising omens etc.); the rest are internal
    tag_details = json.load(open(os.path.join(RAW, "game/current/tag_details.json")))
    crafting_tags = {t for t, d in tag_details.items() if d.get("used_in_crafting")}

    mods = affix_mods(cur_all)
    changes = classify_changes(mods, affix_mods(base_all))
    coe_w, match_stats, unmatched, coe_base_tags = match_coe(coe, mods, base_items)

    mods_out = {}
    for k, v in mods.items():
        mods_out[k] = {"name": v["name"], "affix": v["generation_type"], "domain": v["domain"],
                       "text": v.get("text"), "type": v.get("type") or (v["groups"][0] if v["groups"] else k), "groups": v["groups"], "level": v["required_level"],
                       "stats": v["stats"], "spawn": [[s["tag"], s["weight"]] for s in v["spawn_weights"]],
                       "tags": v.get("implicit_tags", []),
                       "crafting_tags": [t for t in v.get("implicit_tags", []) if t in crafting_tags], "adds_tags": v.get("adds_tags", []), "essence_only": v.get("is_essence_only"),
                       **changes[k]}

    weights_out = {}
    status_count = collections.Counter()
    for k, per_base in coe_w.items():
        entry = {}
        for bname, ws in per_base.items():
            distinct = sorted(set(ws))
            w = distinct[0]
            estimated = bool(ESTIMATED_BASE_TAGS & set(coe_base_tags.get(bname, [])))
            if len(distinct) > 1:
                st = "conflict"  # two community tiers landed on the same game mod with different weights
            elif w == 1:
                st = "unknown"
            elif w == 0:
                st = "conflict"  # game says it rolls on this base, community weight is 0
            elif estimated:
                st = "estimated"
            elif changes[k]["since_0_4"] == "unchanged":
                st = "measured"
            else:
                st = "measured_changed"
            entry[bname] = {"weight": w if w > 1 and len(distinct) == 1 else None, "status": st}
            if st == "conflict":
                entry[bname]["source_values"] = distinct
            status_count[st] += 1
        weights_out[k] = entry

    no_entry = [k for k, v in mods.items() if k not in coe_w and v["domain"] in ("item", "desecrated")]
    report = {"mods_total": len(mods), "by_domain": collections.Counter(v["domain"] for v in mods.values()),
              "since_0_4": collections.Counter(c["since_0_4"] for c in changes.values()),
              "coe_match": match_stats, "weight_entries_by_status": status_count,
              "rollable_item_mods_with_no_coe_entry": len(no_entry)}

    currency, rates = build_currency(base_items)

    report["currency"] = collections.Counter(c["live"] for c in currency.values())
    report["market_rates_per_divine"] = rates
    lock_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "sources.lock.json")
    if os.path.exists(lock_path):
        with open(lock_path) as fh:
            times = [v.get("fetched_at") for k, v in json.load(fh).items() if k.startswith("ninja/") and v.get("fetched_at")]
        report["prices_fetched_at"] = min(times) if times else None

    # Corruption enchantments (generation_type "corrupted") added by Vaal Orbs / Architect's Orbs
    enchants = {k: {"text": v.get("text"), "type": v.get("type"), "groups": v["groups"], "level": v["required_level"],
                    "stats": v["stats"], "spawn": [[w["tag"], w["weight"]] for w in v["spawn_weights"]],
                    "domain": v["domain"], "tags": v.get("implicit_tags", [])}
                for k, v in cur_all.items() if v["generation_type"] == "corrupted" and v["domain"] in ("item", "misc")}
    # Orbs of Sacrifice turn an enchant into one of these (poe2db "Corrupted Upgrade Mods"); exported as unique mods.
    for k, v in cur_all.items():
        if k.startswith("CorruptionUpgrade"):
            enchants[k] = {"text": v.get("text"), "type": v.get("type"), "groups": v["groups"], "level": v["required_level"],
                           "stats": v["stats"], "spawn": [[w["tag"], w["weight"]] for w in v["spawn_weights"]],
                           "domain": v["domain"], "tags": v.get("implicit_tags", []), "upgrade": True}
    report["corruption_enchants"] = len(enchants)

    os.makedirs(OUT, exist_ok=True)
    for name, obj in (("mods", mods_out), ("bases", build_bases(base_items, coe, cur_all)), ("weights", weights_out), ("currency", currency),
                      ("report", report), ("coe_unmatched", unmatched), ("coe_base_tags", coe_base_tags), ("enchants", enchants)):
        with open(os.path.join(OUT, f"{name}.json"), "w") as f:
            json.dump(obj, f, indent=None if name in ("mods", "bases", "weights", "currency", "enchants") else 1, sort_keys=True)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()

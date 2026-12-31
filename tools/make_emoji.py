#!/usr/bin/env python3
# tools/make_emoji.py : builds extension/emoji.json from Python's own Unicode data (no downloads).
# Run: python3 tools/make_emoji.py   Output: [[char, "name words", groupIndex], ...]
import json, unicodedata, sys, os

GROUPS = ["Smileys & people", "Animals & nature", "Food & drink", "Travel & places", "Activities", "Objects", "Symbols", "Flags"]
# (start, end, group) codepoint ranges, in display order
RANGES = [
    (0x1F600, 0x1F64F, 0), (0x1F910, 0x1F92F, 0), (0x1F970, 0x1F97A, 0), (0x1F9D0, 0x1F9D0, 0),
    (0x1F440, 0x1F450, 0), (0x1F44A, 0x1F487, 0), (0x261D, 0x261D, 0), (0x270A, 0x270D, 0),
    (0x1F90C, 0x1F90F, 0), (0x1F930, 0x1F93A, 0), (0x1F9B4, 0x1F9B9, 0), (0x1F9D1, 0x1F9DF, 0),
    (0x1F400, 0x1F43F, 1), (0x1F980, 0x1F9AE, 1), (0x1F331, 0x1F344, 1), (0x1F337, 0x1F33C, 1), (0x1F490, 0x1F490, 1),
    (0x1F345, 0x1F37F, 2), (0x1F950, 0x1F96F, 2), (0x1F9C0, 0x1F9CB, 2),
    (0x1F680, 0x1F6C5, 3), (0x1F30D, 0x1F320, 3), (0x1F3D4, 0x1F3DF, 3), (0x1F3E0, 0x1F3F0, 3),
    (0x26BD, 0x26BE, 4), (0x1F3A0, 0x1F3CA, 4), (0x1F3CF, 0x1F3D3, 4), (0x1F93C, 0x1F945, 4), (0x1F947, 0x1F94F, 4),
    (0x1F4A1, 0x1F4FF, 5), (0x1F500, 0x1F53D, 6), (0x1F9E0, 0x1F9FF, 5), (0x1F525, 0x1F525, 6),
    (0x2764, 0x2764, 6), (0x1F493, 0x1F49F, 6), (0x2705, 0x2705, 6), (0x274C, 0x274C, 6), (0x2B50, 0x2B50, 6),
    (0x2728, 0x2728, 6), (0x26A1, 0x26A1, 6), (0x2600, 0x2604, 3), (0x2614, 0x2615, 2),
]
out, seen = [], set()
for a, b, g in RANGES:
    for cp in range(a, b + 1):
        try: name = unicodedata.name(chr(cp))
        except ValueError: continue
        if cp in seen or 0x1F3FB <= cp <= 0x1F3FF: continue  # skip bare skin-tone swatches
        seen.add(cp)
        ch = chr(cp)
        if cp < 0x1F000: ch += "\uFE0F"   # force emoji presentation for old symbols
        out.append([ch, name.lower().replace("-", " "), g])
# flags from regional indicator pairs (ISO country codes)
import itertools
codes = "AD AE AF AG AI AL AM AO AR AS AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FO FR GA GB GD GE GH GI GL GM GN GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PF PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN WS YE ZA ZM ZW".split()
names = {"US":"united states usa america","GB":"united kingdom uk england britain","CA":"canada","MX":"mexico","DE":"germany","FR":"france","IT":"italy","ES":"spain","JP":"japan","CN":"china","IN":"india","BR":"brazil","AU":"australia","IL":"israel","IE":"ireland","UA":"ukraine","RU":"russia","KR":"south korea","PL":"poland","NL":"netherlands","SE":"sweden","NO":"norway","CH":"switzerland","PH":"philippines","ZA":"south africa","NZ":"new zealand"}
for c in codes:
    out.append([''.join(chr(0x1F1E6 + ord(x) - 65) for x in c), f"flag {c.lower()} {names.get(c,'')}".strip(), 7])
out.insert(0, ["\U0001F44D", "thumbs up like yes good", 0]); out.insert(1, ["\U0001F64F", "folded hands pray thanks please", 0])
here = os.path.dirname(os.path.abspath(__file__))
json.dump({"groups": GROUPS, "emoji": out}, open(os.path.join(here, "..", "extension", "emoji.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(len(out), "emoji written")

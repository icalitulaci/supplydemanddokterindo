"""Put the Kemenkes CPNS 2026 openings (formasi, from scripts/fetch_casn.py) on the dashboard map.

Two groups: tenaga medis (doctors and dentists, filtered by qualification, e.g. "Profesi dokter") and
tenaga kesehatan (nurses, midwives, radiographers, ..., filtered by position, e.g. "Perawat Terampil").

Reads data/casn_formasi.json, dashboard/data.json and data/wilayah_desa.csv.gz; writes dashboard/casn.json.

Each opening has a work unit ("satuan kerja"), a path such as
  "DIREKTORAT JENDERAL KESEHATAN LANJUTAN | RUMAH SAKIT UMUM PUSAT DR. KARIADI SEMARANG | RS UMUM DAERAH MIJEN"
  "DIREKTORAT JENDERAL KESEHATAN LANJUTAN | RUMAH SAKIT MATA MAKASSAR | DIREKTORAT MEDIK ... | DEPARTEMEN MEDIK-RS ..."
The place is the last part that is not an office inside it (direktorat, departemen, instalasi, ...); an earlier
place is the Kemenkes hospital the opening is filed under ("via"); the innermost office is kept as its department.
- Hospitals are matched by name to SIRS (non-private hospitals only) and shown on their SIRS pin.
- Puskesmas name their kab/kota ("PUSKESMAS OKA KAB. FLORES TIMUR") and are usually named after their
  kecamatan or desa, so they are placed at that kecamatan's middle or that desa (scripts/fetch_places.py).
- Anything else that names its kab/kota is placed at the middle of that kab/kota's hospitals.
- The rest is listed on the Data quality screen.
Decisions in data/casn_matches_confirmed.csv always win: sirs_kode, or kab_code for a hospital not in SIRS.

    python casn_match.py   # after build_dashboard.py; also run by it
"""
import csv
import gzip
import json
import math
import os
import re
import statistics
from collections import Counter, defaultdict

from kmk_match import name_tokens, similarity
from regions import kab_key, province_key
from specialties import NAMES, NAMES_ID

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "data", "casn_formasi.json")
CONFIRMED_CSV = os.path.join(HERE, "data", "casn_matches_confirmed.csv")
POP = os.path.join(HERE, "data", "population_kabkota.csv")
PLACES = os.path.join(HERE, "data", "wilayah_desa.csv.gz")
DATA = os.path.join(HERE, "dashboard", "data.json")
OUT = os.path.join(HERE, "dashboard", "casn.json")

AUTO_ACCEPT = 0.9
MARGIN = 0.08
NEAR_KM = 15  # a desa name used more than once in a kab/kota still places a puskesmas if all are this close
# CASN and geografis spellings that differ from the Dukcapil population file (after regions.kab_key)
KAB_ALIASES = {"pahuwato": "pohuwato", "k:padangsidimpuan": "k:padangsidempuan"}

# ---------- qualifications ----------
DENTAL_SP = ("BEDAH MULUT", "KONSERVASI GIGI", "PENYAKIT MULUT", "PROSTODONTI", "KEDOKTERAN GIGI ANAK")
# Keyword in the qualification -> dashboard specialty code, most specific first
SPEC_RULES = [
    ("BEDAH SARAF", "Sp.BS"), ("BEDAH ANAK", "Sp.BA"), ("BEDAH PLASTIK", "Sp.BP"), ("BEDAH TORAKS", "Sp.BTKV"),
    ("ORTHOPAEDI", "Sp.OT"), ("ORTOPEDI", "Sp.OT"), ("ANESTESI", "Sp.An"), ("JANTUNG", "Sp.JP"),
    ("PENYAKIT DALAM", "Sp.PD"), ("OBSTETRI", "Sp.OG"), ("NEUROLOGI", "Sp.N"), ("SYARAF", "Sp.N"), ("SARAF", "Sp.N"),
    ("UROLOGI", "Sp.U"), ("ONKOLOGI RADIASI", "Sp.Onk.Rad"), ("RADIOLOGI", "Sp.Rad"), ("PATOLOGI KLINIK", "Sp.PK"),
    ("PATOLOGI ANATOM", "Sp.PA"), ("MIKROBIOLOGI", "Sp.MK"), ("KEDOKTERAN NUKLIR", "Sp.KN"), ("MATA", "Sp.M"),
    ("REHABILITASI", "Sp.KFR"), ("KEDOKTERAN FISIK", "Sp.KFR"), ("PULMONOLOGI", "Sp.P"), ("PARU", "Sp.P"),
    ("TELINGA", "Sp.THT-KL"), ("PSIKIATRI", "Sp.KJ"), ("JIWA", "Sp.KJ"), ("GIZI KLINIK", "Sp.GK"),
    ("DERMATOLOGI", "Sp.DVE"), ("FORENSIK", "Sp.F"), ("OKUPASI", "Sp.OK"), ("AKUPUNKTUR", "Sp.Ak"),
    ("EMERGENCY", "Sp.EM"), ("KEDARURATAN", "Sp.EM"), ("OLAHRAGA", "Sp.KO"), ("SPESIALIS ANAK", "Sp.A"),
    ("SPESIALIS BEDAH", "Sp.B"),
]
LOWER_WORDS = {"dan", "di", "atau", "dengan", "ke", "dari"}
KEEP_UPPER = {"RS", "RSUD", "RSUP", "RSU", "RSJ", "RSIA", "UPT", "UPTD", "TNI", "II", "III", "IV", "VI", "VII",
              "SSP", "ICU", "NTB", "PKU", "DTP", "KSM", "IGD", "PB"}


def title(s):
    """'RS UMUM DAERAH DR. SOEBANDI JEMBER' -> 'RS Umum Daerah Dr. Soebandi Jember'."""
    out = []
    for i, w in enumerate(s.split()):
        core = w.strip(".,()'")
        if core in KEEP_UPPER:
            out.append(w)
        elif i and w.lower() in LOWER_WORDS:
            out.append(w.lower())
        else:
            # Each piece of "D-III" or "MARIUK/WANAJAYA" on its own, keeping roman numerals upper case.
            cap = lambda p: p if p.strip(".,()'") in KEEP_UPPER else p[:1].upper() + p[1:].lower()  # noqa: E731
            out.append("-".join("/".join(cap(p) for p in part.split("/")) for part in w.split("-")))
    return " ".join(out).replace(" - ", " – ")


# Tenaga kesehatan positions: profession (the position without its level) -> English, for the English labels
PROFESSION_EN = {
    "RADIOGRAFER": "radiographer", "PERAWAT": "nurse", "BIDAN": "midwife", "APOTEKER": "pharmacist",
    "ASISTEN APOTEKER": "pharmacy technician", "PENATA ANESTESI": "nurse anaesthetist",
    "ASISTEN PENATA ANESTESI": "assistant nurse anaesthetist", "PRANATA LABORATORIUM KESEHATAN": "medical lab technologist",
    "PEREKAM MEDIS": "medical records officer", "TEKNISI TRANSFUSI DARAH": "blood transfusion technician",
    "TEKNISI ELEKTROMEDIS": "electromedical technician", "FISIOTERAPIS": "physiotherapist", "NUTRISIONIS": "nutritionist",
    "FISIKAWAN MEDIS": "medical physicist", "TEKNISI GIGI": "dental technician", "OKUPASI TERAPIS": "occupational therapist",
    "TERAPIS WICARA": "speech therapist", "TERAPIS GIGI DAN MULUT": "dental therapist", "REFRAKSIONIS OPTISIEN": "optometrist",
    "SANITARIAN": "sanitarian", "EPIDEMIOLOG KESEHATAN": "epidemiologist", "ENTOMOLOG KESEHATAN": "entomologist",
    "PENYULUH KESEHATAN MASYARAKAT": "health promoter", "ADMINISTRATOR KESEHATAN": "health administrator",
    "PSIKOLOG KLINIS": "clinical psychologist", "ORTOTIS PROSTETIS": "orthotist-prosthetist",
}
LEVELS = r"\s+(TERAMPIL|MAHIR|PENYELIA|PEMULA|AHLI PERTAMA|AHLI MUDA|AHLI MADYA|AHLI UTAMA)$"


def education(kualifikasi):
    """Degree levels a position accepts: 'D-III KEPERAWATAN | ...' -> ['D-III'], 'PROFESI NERS | ...' -> ['Profesi Ners']."""
    out = []
    for alt in kualifikasi.upper().split(" | "):
        m = re.match(r"(D-III|D-IV|S-1|S-2|PROFESI \w+)", alt.strip())
        level = (title(m.group(1)) if m.group(1).startswith("PROFESI") else m.group(1)) if m else None
        if level and level not in out:
            out.append(level)
    return out


def nakes_position(jabatan):
    """'PERAWAT TERAMPIL' -> (key, 'Perawat Terampil', 'Perawat Terampil (nurse)'). Education is added later."""
    j = " ".join(jabatan.upper().split())
    label = title(j)
    english = PROFESSION_EN.get(re.sub(LEVELS, "", j))
    return "nakes:" + re.sub(r"[^a-z]", "", j.lower()), label, f"{label} ({english})" if english else label


def qualification(text):
    """Return (key, label_id, label_en, code) for a tenaga medis KUALIFIKASI PENDIDIKAN value.
    'PROFESI DOKTER' is key 'dr'; specialists use the dashboard specialty code."""
    q = " ".join(text.upper().split())
    if q == "PROFESI DOKTER":
        return "dr", "Profesi dokter (dokter umum)", "Profesi dokter (general practitioner)", None
    if q == "PROFESI DOKTER GIGI":
        return "drg", "Profesi dokter gigi", "Profesi dokter gigi (dentist)", None
    first = q.split(" | ")[0]
    if "SUBSPESIALIS" in q or "SUB SPESIALIS" in q:
        name = " ".join(re.sub(r"^(PROFESI DOKTER )?SUB ?SPESIALIS\s*", "", first).replace("-", " - ").split())
        label = "Subspesialis " + title(name)
        return "sub:" + re.sub(r"[^a-z]", "", name.lower()), label, label.replace("Subspesialis", "Subspecialist"), None
    if any(k in q for k in DENTAL_SP):
        name = re.sub(r"^(DOKTER )?(GIGI )?SPESIALIS\s*", "", first)
        label = "Dokter gigi spesialis " + title(name).lower()
        return "drgsp:" + re.sub(r"[^a-z]", "", name.lower()), label, label.replace("Dokter gigi spesialis", "Dental specialist:"), None
    for word, code in SPEC_RULES:
        if re.search(rf"\b{word}", q):
            return code, f"Dokter spesialis {NAMES_ID[code].lower()} ({code})", f"{NAMES[code]} specialist ({code})", code
    label = title(first)
    return "q:" + re.sub(r"[^a-z]", "", first.lower()), label, label, None


# ---------- work unit paths ----------
OFFICES = ("SEKRETARIAT", "DIREKTORAT", "DEPARTEMEN", "INSTALASI", "BAGIAN", "SUBBAGIAN", "BIDANG", "KELOMPOK",
           "UNIT ", "KOMITE", "SATUAN", "SMF", "KSM", "TIM ", "SEKSI")


def split_satker(satker):
    """(place, via, department) from a SATUAN KERJA path; the first part is always the Ditjen."""
    parts = [p.strip() for p in satker.split(" | ")]
    inner = parts[1:] or parts
    spots = [i for i, p in enumerate(inner) if not p.upper().startswith(OFFICES)]
    if not spots:
        return parts[-1], None, None
    place = inner[spots[-1]]
    via = inner[spots[-2]] if len(spots) > 1 else None
    offices = inner[spots[-1] + 1:]
    if not offices:
        return place, via, None
    # Drop the hospital name some offices repeat: "DEPARTEMEN MEDIK-RS MATA MAKASSAR", "... ANAK RSUP SOERADJI".
    dept = re.split(r"\s*-\s*", offices[-1])[0]
    dept = re.sub(r"\s+(RS|RSUP|RSUD)\b.*$", "", dept)
    return place, via, title(dept)


# ---------- kab/kota names ----------
def load_kabs():
    """kab_key -> [(kab_code, province_key)]; a key can repeat in different provinces."""
    idx = defaultdict(list)
    with open(POP, encoding="utf8") as f:
        for r in csv.DictReader(f):
            idx[kab_key(r["kab_kota"])].append((r["kab_code"], province_key(r["provinsi"])))
    return idx


def resolve_kab(prefix, rest, idx, prov=None):
    """'Kota' + 'SURABAYA' -> kab code, or None when unknown or ambiguous."""
    rest = re.sub(r"^(ADM\.?|ADMINISTRASI)\s*", "", rest.strip(), flags=re.I)
    key = kab_key(f"{prefix} {rest}")
    key = KAB_ALIASES.get(key, key)
    hits = idx.get(key) or []
    if not hits and key.startswith("k:"):
        hits = idx.get(key[2:]) or []  # Jakarta's cities are listed without "Kota"
    if not hits and not key.startswith("k:"):
        hits = idx.get("k:" + key) or []
    if len(hits) > 1 and prov:
        hits = [h for h in hits if h[1] == province_key(prov)]
    return hits[0][0] if len(hits) == 1 else None


def named_kab(text, idx):
    """kab/kota named with 'KAB.', 'KABUPATEN' or 'KOTA' in a unit name; the last mention wins."""
    t = " ".join(text.upper().split())
    for m in reversed(list(re.finditer(r"\b(KABUPATEN|KAB\.|KOTA\s)", t))):
        code = resolve_kab("Kota" if m.group(1).startswith("KOTA") else "Kab.", t[m.end():], idx)
        if code:
            return code
    return None


def words(s):
    return re.sub(r"[^a-z ]", " ", s.lower().replace("kab.", " ").replace("adm.", " ")).split()


def bare_kab(text, kab_names):
    """kab/kota whose plain name appears in the unit name ('RS DAERAH BALUNG JEMBER' -> Jember), if unique."""
    w = words(text)
    for n in range(3, 0, -1):
        for i in range(len(w) - n + 1):
            hits = kab_names.get(tuple(w[i:i + n]))
            if hits and len(hits) == 1:
                return next(iter(hits))
    return None


# ---------- kecamatan and desa ----------
def squash(s):
    return re.sub(r"[^a-z]", "", s.lower())


def near(a, b):
    """True when (lat, lng) points a and b are within NEAR_KM of each other."""
    x = (b[1] - a[1]) * 111.32 * math.cos(math.radians((a[0] + b[0]) / 2))
    return ((b[0] - a[0]) * 110.57) ** 2 + x ** 2 <= NEAR_KM ** 2


def load_places(idx):
    """kab_code -> {"kec": {name: [points]}, "desa": {name: [(lat, lng, kecamatan)]}, "center": (lat, lng)}"""
    places = defaultdict(lambda: {"kec": defaultdict(list), "desa": defaultdict(list), "names": {}})
    if not os.path.exists(PLACES):
        return {}
    with gzip.open(PLACES, "rt", encoding="utf8") as f:
        for r in csv.DictReader(f):
            city = r["kab_kota"]
            prefix = "Kota" if city.startswith("Kota") else "Kab."
            code = resolve_kab(prefix, re.sub(r"^(Kabupaten|Kota)\s+", "", city), idx, r["provinsi"])
            if not code:
                continue
            p = places[code]
            pt = (float(r["lat"]), float(r["lng"]))
            p["kec"][squash(r["kecamatan"])].append(pt)
            p["desa"][squash(r["desa"])].append((*pt, r["kecamatan"]))
            p["names"][squash(r["kecamatan"])] = r["kecamatan"]
    for p in places.values():
        pts = [x for v in p["kec"].values() for x in v]
        p["center"] = (statistics.median(x[0] for x in pts), statistics.median(x[1] for x in pts))
    return places


# Words too common in place names to place a puskesmas on their own ("Blang" is Acehnese for field)
GENERIC = {"kota", "pasar", "teluk", "tanjung", "sungai", "pulau", "baru", "lama", "raya", "indah", "jaya", "induk",
           "utara", "selatan", "timur", "barat", "tengah", "rawat", "inap", "perawatan", "kampung", "batu", "blang",
           "lhok", "ujong", "kuala", "krueng", "gampong", "meunasah", "alue", "simpang", "pematang", "karang", "bukit",
           "muara", "lubuk", "padang", "tanah", "talang", "tebing", "nagari", "unit", "jalur", "mekar", "sumber",
           "tegal", "gunung", "rantau", "danau", "rawa", "bandar", "labuhan", "kebun", "sidomulyo", "sukamaju"}


def name_variants(name):
    """Ways a puskesmas name can spell its kecamatan/desa, best first."""
    base = " ".join(name.upper().replace("PUSKESMAS", " ").split())
    out = [base]
    out.append(re.sub(r"\s+(I{1,3}|IV|V|VI{0,3}|[0-9]+)$", "", base))  # WONGGARASI II -> WONGGARASI
    out.append(re.sub(r"^(I{1,3}|IV|V|VI{0,3}|[0-9]+)\s+", "", base))  # II NEGARA -> NEGARA
    out += [p.strip() for p in re.split(r"[/(),]", base) if p.strip()]
    w = base.split()
    for n in range(len(w) - 1, 0, -1):  # longest parts of the name first
        for i in range(len(w) - n + 1):
            part = w[i:i + n]
            if n == 1 and (len(part[0]) < 5 or part[0].lower() in GENERIC):
                continue
            out.append(" ".join(part))
    seen, uniq = set(), []
    for v in out:
        if v and v not in seen:
            seen.add(v)
            uniq.append(v)
    return uniq


def locate_puskesmas(name, place):
    """(lat, lng, "kec"|"desa", label) for a puskesmas inside its kab/kota, or None."""
    for v in name_variants(name):
        key = squash(v)
        if key in place["kec"]:
            pts = place["kec"][key]
            return (round(statistics.mean(p[0] for p in pts), 4), round(statistics.mean(p[1] for p in pts), 4),
                    "kec", f"Kec. {place['names'][key]}")
        if key in place["desa"]:
            pts = place["desa"][key]
            mid = (statistics.mean(p[0] for p in pts), statistics.mean(p[1] for p in pts))
            kecs = {p[2] for p in pts}
            if len(kecs) == 1 and all(near(mid, p) for p in pts):
                return (round(mid[0], 4), round(mid[1], 4), "desa", f"{title(v)}, Kec. {kecs.pop()}")
    return None


# ---------- hospital matching ----------
def norm(s):
    s = s.lower().replace("orthopedi", "ortopedi").replace("orthopaedi", "ortopedi")
    return re.sub(r"\brsupn\b", "rsup", s.replace("umum pusat nasional", "umum pusat"))


def kind_ok(casn, sirs_name, owner):
    """No matches across hospital kinds: general vs specialty, central (RSUP, Kemkes-owned) vs regional."""
    special = ("mata", "jiwa", "paru", "kanker", "jantung", "ibu dan anak", "bersalin", "otak", "ortopedi", "kusta")
    a, b = norm(casn), norm(sirs_name)
    if not all((k in a) == (k in b) for k in special):
        return False
    central = "umum pusat" in a or re.search(r"\brsup\b", a)
    return bool(central) == (owner == "Kemkes") or not (central or "umum daerah" in a or re.search(r"\brsud\b", a))


def candidate_score(casn, h, explicit_kab, hinted_kab):
    """Name similarity, ignoring place words (kab/kota or province) that the SIRS name leaves out."""
    s = similarity(norm(casn), norm(h["name"]))
    place = set(words(h["kab"]) + words(h["prov"])) - {"kota", "kepulauan", "barat", "timur", "utara", "selatan", "tengah"}
    if place & set(words(casn)):
        stripped = " ".join(x for x in casn.split() if squash(x) not in place)
        s = max(s, similarity(norm(stripped), norm(h["name"])) + 0.03)
    if explicit_kab and h["kab_id"] != explicit_kab:
        s -= 0.1
    elif hinted_kab and h["kab_id"] == hinted_kab:
        s += 0.03
    return round(s, 3)


def same_name(a, b):
    return " ".join(norm(a).replace(".", ". ").split()) == " ".join(norm(b).replace(".", ". ").split())


def match_hospital(casn, pool, explicit_kab, hinted_kab):
    """Returns (hospital or None, how, top candidates)."""
    kinded = [h for h in pool if kind_ok(casn, h["name"], h["owner"])]
    exact = [h for h in kinded if same_name(casn, h["name"])]
    scored = sorted(((candidate_score(casn, h, explicit_kab, hinted_kab), h) for h in kinded), key=lambda t: -t[0])
    top = [{"id": h["id"], "name": h["name"], "kab": h["kab"], "score": min(s, 1.0)} for s, h in scored[:3]]
    if len(exact) == 1:
        return exact[0], "exact", top
    if scored and scored[0][0] >= AUTO_ACCEPT:
        runner = scored[1][0] if len(scored) > 1 else 0
        if scored[0][0] - runner >= MARGIN - 1e-9:
            return scored[0][1], "auto", top
    return None, "none", top


def load_confirmed():
    if not os.path.exists(CONFIRMED_CSV):
        return {}
    with open(CONFIRMED_CSV, encoding="utf8") as f:
        return {r["casn_name"]: r for r in csv.DictReader(f)}


def kab_centers(hospitals, places):
    """Middle of each kab/kota's hospital pins (exact pins preferred), else the middle of its villages."""
    groups = defaultdict(list)
    for h in hospitals:
        if h["lat"] is not None:
            groups[h["kab_id"]].append(h)
    out = {k: p["center"] for k, p in places.items()}
    for k, hs in groups.items():
        exact = [h for h in hs if not h["approx"]] or hs
        out[k] = (statistics.median(h["lat"] for h in exact), statistics.median(h["lng"] for h in exact))
    return {k: (round(v[0], 4), round(v[1], 4)) for k, v in out.items()}


def build(dashboard=None):
    if not os.path.exists(SRC):
        print(f"No {SRC}; run scripts/fetch_casn.py to add CPNS openings")
        return None
    src = json.load(open(SRC, encoding="utf8"))
    dashboard = dashboard or json.load(open(DATA, encoding="utf8"))
    hospitals = dashboard["hospitals"]
    by_id = {h["id"]: h for h in hospitals}
    pool = [h for h in hospitals if h["own"] != "Private"]
    idx = load_kabs()
    kab_names = defaultdict(set)
    for k in dashboard["kabs"]:
        w = words(k["kab"])
        kab_names[tuple(w[1:] if w and w[0] == "kota" else w)].add(k["id"])
    places = load_places(idx)
    centers = kab_centers(hospitals, places)
    confirmed = load_confirmed()

    quals, qual_index = [], {}
    notes, note_index, depts, dept_index = [], {}, [], {}
    units, unit_index, rows, review = [], {}, [], []

    def index_of(value, table, index):
        if value not in index:
            index[value] = len(table)
            table.append(value)
        return index[value]

    for row in src["rows"]:
        group, jabatan, kualifikasi, n, satker = row if len(row) == 5 else ["medis", *row]
        if group == "nakes":
            # Tenaga kesehatan: filtered by position; the note under each opening lists the degrees it accepts.
            key, label_id, label_en = nakes_position(jabatan)
            code, short = None, label_id
            alts = [title(a) for a in kualifikasi.split(" | ")]
            note = " / ".join(alts[:4]) + (" / …" if len(alts) > 4 else "")
        else:
            key, label_id, label_en, code = qualification(kualifikasi)
            short = {"dr": "Profesi dokter", "drg": "Profesi dokter gigi"}.get(key) or code or label_id
            note = title(jabatan)
        if key not in qual_index:
            qual_index[key] = len(quals)
            quals.append({"key": key, "group": group, "id": label_id, "en": label_en, "short": short, "code": code,
                          "n": 0, "raw": set(), "edu": []})
        q = quals[qual_index[key]]
        q["n"] += n
        q["raw"].add(kualifikasi)
        q["edu"] += [e for e in education(kualifikasi) if e not in q["edu"]]
        place, via, dept = split_satker(satker)
        if (place, via) not in unit_index:
            unit_index[(place, via)] = len(units)
            units.append(make_unit(len(units), place, via, idx, kab_names, pool, by_id, places, centers, confirmed, review))
        rows.append([unit_index[(place, via)], qual_index[key], index_of(note, notes, note_index), n]
                    + ([index_of(dept, depts, dept_index)] if dept else []))

    opening_n = Counter()
    for u, _, _, n, *_ in rows:
        opening_n[u] += n
    kab_label = {k["id"]: k["kab"] for k in dashboard["kabs"]}
    for r in review:
        r["n"] = opening_n[r.pop("unit")]
        r["kab"] = kab_label.get(r.pop("kab_id"))
    # Tenaga medis first, Profesi dokter (the main use) and dentists at its top; then tenaga kesehatan;
    # the rest by number of openings.
    first = {"dr": 0, "drg": 1}
    order = sorted(range(len(quals)), key=lambda i: (quals[i]["group"] != "medis", first.get(quals[i]["key"], 2),
                                                     -quals[i]["n"], quals[i]["id"]))
    remap = {old: new for new, old in enumerate(order)}
    for r in rows:
        r[1] = remap[r[1]]
    for q in quals:
        if q["group"] == "nakes" and q["edu"]:
            # Positions say which degrees they take: "Perawat Terampil (D-III)".
            edu = ", ".join(q["edu"][:3]) + (", …" if len(q["edu"]) > 3 else "")
            q["id"], q["en"] = f"{q['id']} ({edu})", (f"{q['en'][:-1]}, {edu})" if q["en"].endswith(")") else f"{q['en']} ({edu})")
    quals = [{k: v for k, v in dict(quals[i], raw=sorted(quals[i]["raw"])).items() if k != "edu"} for i in order]
    stats = Counter()
    for u, _, _, n, *_ in rows:
        stats[f"{units[u]['kind']}:{units[u]['loc'] or 'none'}"] += n
    groups = Counter()
    for r in rows:
        groups[quals[r[1]]["group"]] += r[3]
    meta = dict(src["meta"], rows=len(src["rows"]), openings=sum(r[3] for r in rows))
    if "groups" not in meta:  # a download from before tenaga kesehatan was added
        meta["groups"] = {"medis": {"source": src["meta"]["source"], "title": "Tenaga Medis"}}
    for g, n in groups.items():
        meta["groups"][g]["openings"] = n
    out = {
        "meta": meta,
        "quals": quals, "notes": notes, "depts": depts, "units": units, "rows": rows,
        "review": sorted(review, key=lambda r: -r["n"]),
        "stats": dict(sorted(stats.items())),
    }
    with open(OUT, "w", encoding="utf8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    unplaced = sum(n for k, n in stats.items() if k.endswith(":none"))
    print(f"CPNS openings: {out['meta']['openings']} in {len(units)} units; by place {dict(stats)}; "
          f"not on the map {unplaced} -> {OUT} ({os.path.getsize(OUT) // 1024} KB)")
    return out


def make_unit(uid, place, via, idx, kab_names, pool, by_id, places, centers, confirmed, review):
    """One work unit: where it is on the map. loc: hosp (its SIRS pin), kec, desa, kab (kab/kota middle) or None."""
    explicit = named_kab(place, idx)
    unit = {"name": title(place), "kind": "rs", "hid": None, "kab_id": explicit, "loc": None}
    if place.startswith("PUSKESMAS"):
        name = re.sub(r"\s*\b(KABUPATEN|KAB\.|KOTA\s).*$", "", place).strip() or place
        unit.update(name=title(name), kind="pkm")
        spot = locate_puskesmas(name, places[explicit]) if explicit in places else None
        if spot:
            unit.update(lat=spot[0], lng=spot[1], loc=spot[2], where=spot[3])
    else:
        hinted = None if explicit else bare_kab(place, kab_names)
        if place in confirmed:
            c = confirmed[place]
            h, how = by_id.get(c["sirs_kode"]), "confirmed"
            unit["kab_id"] = c["kab_code"] or explicit or hinted
        else:
            h, how, top = match_hospital(place, pool, explicit, hinted)
            unit["kab_id"] = explicit or hinted
            if not h:
                review.append({"name": title(place), "via": title(via) if via else None, "candidates": top,
                               "unit": uid, "kab_id": unit["kab_id"]})
        unit["match"] = how if h else "none"
        if h:
            unit.update(hid=h["id"], kab_id=h["kab_id"])
            if h["lat"] is not None:
                unit["loc"] = "hosp"
    if unit["loc"] is None and unit["kab_id"] in centers:
        lat, lng = centers[unit["kab_id"]]
        unit.update(lat=lat, lng=lng, loc="kab")
    if via:
        unit["via"] = title(via)
    return unit


if __name__ == "__main__":
    build()

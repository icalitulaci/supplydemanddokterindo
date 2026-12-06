"""Download the Kemenkes CPNS 2026 openings (formasi) and save them as data/casn_formasi.json.

Two pages on https://casn.kemkes.go.id, each one server-rendered table
(JABATAN | KUALIFIKASI PENDIDIKAN | ALOKASI KEBUTUHAN CPNS | SATUAN KERJA):
  medis  KebutuhanTeknis.rpd  "Tenaga Medis": doctors, dentists, specialists
  nakes  Kebutuhan.rpd        "Tenaga Kesehatan": nurses, midwives, radiographers, pharmacists, ...

    python scripts/fetch_casn.py                                       # download both and save
    python scripts/fetch_casn.py --html medis=a.html --html nakes=b.html  # parse saved copies instead

Then run `python app.py --rebuild` (or `python casn_match.py`) to put the openings on the map.
"""
import json
import os
import sys
import time
import urllib.request
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "data", "casn_formasi.json")
PAGES = {
    "medis": ("https://casn.kemkes.go.id/KebutuhanTeknis.rpd", "Tenaga Medis"),
    "nakes": ("https://casn.kemkes.go.id/Kebutuhan.rpd", "Tenaga Kesehatan"),
}
COLUMNS = ["JABATAN", "KUALIFIKASI PENDIDIKAN", "ALOKASI KEBUTUHAN CPNS", "SATUAN KERJA"]


class TableParser(HTMLParser):
    """Collects the text of every cell of the table with id="tblformasi"."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.in_table = self.in_cell = False
        self.rows, self.row, self.cell = [], None, []

    def handle_starttag(self, tag, attrs):
        if tag == "table" and dict(attrs).get("id") == "tblformasi":
            self.in_table = True
        elif self.in_table and tag == "tr":
            self.row = []
        elif self.in_table and tag in ("td", "th"):
            self.in_cell, self.cell = True, []

    def handle_endtag(self, tag):
        if not self.in_table:
            return
        if tag in ("td", "th") and self.in_cell:
            self.row.append(" ".join("".join(self.cell).split()))
            self.in_cell = False
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None
        elif tag == "table":
            self.in_table = False

    def handle_data(self, data):
        if self.in_cell:
            self.cell.append(data)


def parse(page):
    """[[jabatan, kualifikasi, openings, satuan_kerja], ...] from one CASN page."""
    p = TableParser()
    p.feed(page)
    if not p.rows or p.rows[0] != COLUMNS:
        raise ValueError(f"Unexpected table header {p.rows[:1]}; the CASN page layout may have changed")
    rows = []
    for r in p.rows[1:]:
        if len(r) != 4:
            raise ValueError(f"Row with {len(r)} cells: {r}")
        jabatan, kualifikasi, alokasi, satker = r
        rows.append([jabatan, kualifikasi, int(alokasi), satker])
    return rows


def main():
    saved = dict(a.split("=", 1) for a, flag in zip(sys.argv[2:], sys.argv[1:]) if flag == "--html")
    rows, groups = [], {}
    for group, (url, title) in PAGES.items():
        if saved:
            page = open(saved[group], encoding="utf8").read()
        else:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            page = urllib.request.urlopen(req, timeout=180).read().decode("utf8")
        got = parse(page)
        rows += [[group, *r] for r in got]
        groups[group] = {"source": url, "title": title, "rows": len(got), "openings": sum(r[2] for r in got)}
        print(f"{group}: {len(got)} rows, {groups[group]['openings']} openings")
    meta = {"title": "Formasi CPNS Kementerian Kesehatan 2026", "downloaded": time.strftime("%Y-%m-%d"),
            "groups": groups, "columns": ["group", "jabatan", "kualifikasi", "alokasi", "satuan_kerja"]}
    # One row per line, so a refresh shows up as a readable diff.
    with open(OUT, "w", encoding="utf8") as f:
        f.write('{"meta": ' + json.dumps(meta, ensure_ascii=False) + ',\n"rows": [\n')
        f.write(",\n".join(json.dumps(r, ensure_ascii=False) for r in rows))
        f.write("\n]}\n")
    print(f"{len(rows)} rows -> {OUT}")


if __name__ == "__main__":
    main()

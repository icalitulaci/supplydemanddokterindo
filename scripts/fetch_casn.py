"""Download the Kemenkes CPNS openings (formasi) for medical staff and save them as data/casn_formasi.json.

Source: https://casn.kemkes.go.id/KebutuhanTeknis.rpd ("Formasi / Kebutuhan CPNS - Tenaga Medis"), one
server-rendered table: JABATAN | KUALIFIKASI PENDIDIKAN | ALOKASI KEBUTUHAN CPNS | SATUAN KERJA.

    python scripts/fetch_casn.py                 # download and save
    python scripts/fetch_casn.py --html page.html  # parse a saved copy of the page instead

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
URL = "https://casn.kemkes.go.id/KebutuhanTeknis.rpd"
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
    if "--html" in sys.argv:
        page = open(sys.argv[sys.argv.index("--html") + 1], encoding="utf8").read()
    else:
        req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"})
        page = urllib.request.urlopen(req, timeout=180).read().decode("utf8")
    rows = parse(page)
    out = {"meta": {"source": URL, "title": "Formasi CPNS Kementerian Kesehatan 2026 - Tenaga Medis",
                    "downloaded": time.strftime("%Y-%m-%d"), "columns": ["jabatan", "kualifikasi", "alokasi", "satuan_kerja"]},
           "rows": rows}
    # One row per line, so a refresh shows up as a readable diff.
    with open(OUT, "w", encoding="utf8") as f:
        f.write('{"meta": ' + json.dumps(out["meta"], ensure_ascii=False) + ',\n"rows": [\n')
        f.write(",\n".join(json.dumps(r, ensure_ascii=False) for r in rows))
        f.write("\n]}\n")
    print(f"{len(rows)} rows, {sum(r[2] for r in rows)} openings -> {OUT}")


if __name__ == "__main__":
    main()

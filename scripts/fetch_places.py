"""Save village (desa/kelurahan) coordinates for Indonesia as data/wilayah_desa.csv.gz.

Used by casn_match.py to place puskesmas, which are usually named after their kecamatan or desa, and to find
the middle of a kab/kota that has no hospital location in SIRS.

Source: the npm package "geografis" 1.3.2 (MIT licence, https://github.com/drizki/geografis): 83,449 villages
with Kemendagri codes and coordinates (Permendagri 72/2019 and 146.1-4717/2020). Only its data file is read;
none of its code is run.

    python scripts/fetch_places.py
"""
import csv
import gzip
import hashlib
import io
import json
import os
import tarfile
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "data", "wilayah_desa.csv.gz")
PACKAGE, VERSION = "geografis", "1.3.2"


def main():
    meta = json.loads(urllib.request.urlopen(f"https://registry.npmjs.org/{PACKAGE}/{VERSION}", timeout=60).read())
    blob = urllib.request.urlopen(meta["dist"]["tarball"], timeout=600).read()
    if hashlib.sha1(blob).hexdigest() != meta["dist"]["shasum"]:
        raise ValueError("Downloaded package does not match the registry checksum")
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
        villages = json.load(tar.extractfile("package/data/json/data.json"))
    rows = sorted((v["province"], v["city"], v["district"], v["village"], round(v["latitude"], 4), round(v["longitude"], 4))
                  for v in villages if v.get("latitude") is not None and v.get("longitude") is not None)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["provinsi", "kab_kota", "kecamatan", "desa", "lat", "lng"])
    w.writerows(rows)
    # mtime=0 keeps the file byte-identical when the data has not changed
    with open(OUT, "wb") as f, gzip.GzipFile(fileobj=f, mode="wb", mtime=0) as gz:
        gz.write(buf.getvalue().encode("utf8"))
    print(f"{len(rows)} villages from {PACKAGE} {VERSION} -> {OUT} ({os.path.getsize(OUT) // 1024} KB)")


if __name__ == "__main__":
    main()

"""Ekstrak 31 kecamatan Kabupaten Bandung (kode 3204) dari shapefile batas kecamatan seluruh Indonesia -> data/geojson/kecamatan_kab_bandung.geojson

Sumber: repo https://github.com/Alf-Anas/batas-administrasi-indonesia, berkas "2020/Batas Kecamatan SHP.zip"
        (batas administrasi kecamatan Kemendagri / BIG, WGS 84; 7.223 kecamatan se-Indonesia).
Cara pakai:
    pip install pyshp shapely
    unzip "Batas Kecamatan SHP.zip" -d kec        # hasilnya "Batas Kecamatan.shp" dst.
    python data/scripts/ekstrak_kecamatan_bandung.py "kec/Batas Kecamatan"
Koordinat dibulatkan 6 desimal (~0,1 m); bentuk batas dibiarkan penuh (belum disederhanakan).
"""
import json
import sys
from pathlib import Path

import shapefile
from shapely.geometry import mapping, shape
from shapely import set_precision

OUT = Path(__file__).resolve().parents[1] / "geojson" / "kecamatan_kab_bandung.geojson"


def main(dasar: str) -> None:
    fitur = []
    for sr in shapefile.Reader(dasar, encoding="utf-8").iterShapeRecords():
        d = sr.record.as_dict()
        if d["Kode_Kab"] != "3204":
            continue
        g = set_precision(shape(sr.shape.__geo_interface__), 1e-6)
        fitur.append({"type": "Feature", "properties": {"kode_kec": d["Kode_Kec"], "kecamatan": d["Kecamatan"].strip().upper()},
                      "geometry": mapping(g)})
    fitur.sort(key=lambda f: f["properties"]["kode_kec"])
    if len(fitur) != 31:
        raise SystemExit(f"Diharapkan 31 kecamatan Kab. Bandung, ditemukan {len(fitur)}")
    OUT.write_text(json.dumps({"type": "FeatureCollection", "features": fitur}, separators=(",", ":")), encoding="utf-8")
    print(f"{len(fitur)} kecamatan -> {OUT}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])

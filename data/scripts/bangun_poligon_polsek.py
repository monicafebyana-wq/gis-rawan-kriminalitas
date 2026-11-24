"""Bangun data/geojson/polsek_poligon.geojson (27 wilayah Polsek) dari batas 31 kecamatan resmi.

Masukan : data/geojson/kecamatan_kab_bandung.geojson  (dari ekstrak_kecamatan_bandung.py; batas kecamatan Kemendagri/BIG)
          data/geojson/polsek_kecamatan.json           (kecamatan mana yang masuk Polsek mana; bisa diedit)
          data/geojson/polsek_poligon.geojson          (hanya dibaca untuk mengambil id_polsek + nama_polsek yang sudah ada; ditimpa hasilnya)
Keluaran: data/geojson/polsek_poligon.geojson  (siap diimpor: sh /seed/import_poligon.sh)

Langkah: 1) sederhanakan batas SELURUH kecamatan sekaligus dengan coverage_simplify (batas bersama dua kecamatan tetap identik,
tidak ada celah/tumpang tindih baru; toleransi ~8 m)  2) gabungkan kecamatan per Polsek  3) bulatkan 5 desimal (~1 m)  4) periksa.
Cara pakai (dari root repo):  pip install shapely  &&  python data/scripts/bangun_poligon_polsek.py
"""
import json
from pathlib import Path

import shapely
from shapely.geometry import mapping, shape
from shapely.ops import unary_union

GEO = Path(__file__).resolve().parents[1] / "geojson"
TOLERANSI = 0.00008           # derajat (~8,9 m)
KM = 111.0 * 0.9925           # 1 derajat ~ km di lintang -7


def luas_km2(g) -> float:
    return g.area * KM * KM


def main() -> None:
    kec = json.loads((GEO / "kecamatan_kab_bandung.geojson").read_text(encoding="utf-8"))["features"]
    nama = [f["properties"]["kecamatan"] for f in kec]
    kode = {f["properties"]["kecamatan"]: f["properties"]["kode_kec"] for f in kec}
    sederhana = shapely.coverage_simplify([shape(f["geometry"]) for f in kec], TOLERANSI)
    kec_geom = {n: shapely.set_precision(g, 1e-5) for n, g in zip(nama, sederhana)}

    peta = json.loads((GEO / "polsek_kecamatan.json").read_text(encoding="utf-8"))
    peta = {k: v for k, v in peta.items() if not k.startswith("_")}
    dipakai = [k for v in peta.values() for k in v]
    assert sorted(dipakai) == sorted(nama), f"Pemetaan tidak lengkap/ganda: {sorted(set(nama) ^ set(dipakai)) or 'ada kecamatan ganda'}"

    lama = {f["properties"]["nama_polsek"]: f["properties"]["id_polsek"] for f in json.loads((GEO / "polsek_poligon.geojson").read_text(encoding="utf-8"))["features"]}
    assert set(lama) == set(peta), f"Nama Polsek beda dengan berkas lama: {set(lama) ^ set(peta)}"

    fitur, hasil = [], {}
    for polsek in sorted(peta, key=lambda p: lama[p]):
        g = shapely.set_precision(unary_union([kec_geom[k] for k in peta[polsek]]), 1e-5)
        if not g.is_valid:
            g = shapely.make_valid(g)
        assert g.geom_type in ("Polygon", "MultiPolygon"), (polsek, g.geom_type)
        hasil[polsek] = g
        fitur.append({"type": "Feature",
                      "properties": {"id_polsek": lama[polsek], "nama_polsek": polsek,
                                     "nama_kecamatan": " + ".join(k.title() for k in peta[polsek]),
                                     "kode_kemendagri": ",".join(kode[k] for k in peta[polsek]),
                                     "sumber": "Batas kecamatan Kemendagri/BIG, disederhanakan ~8 m"},
                      "geometry": mapping(g)})

    # ---- pemeriksaan
    semua = unary_union(list(hasil.values()))
    total = sum(luas_km2(g) for g in hasil.values())
    tumpang = [(a, b, luas_km2(hasil[a].intersection(hasil[b]))) for a in hasil for b in hasil
               if a < b and hasil[a].intersects(hasil[b]) and luas_km2(hasil[a].intersection(hasil[b])) > 0.01]
    print(f"{len(fitur)} Polsek | total {total:.0f} km2 | gabungan: {semua.geom_type}, lubang: {len(semua.interiors) if semua.geom_type == 'Polygon' else '-'}")
    print("tumpang tindih > 0,01 km2:", tumpang or "tidak ada")
    for polsek, g in sorted(hasil.items(), key=lambda kv: lama[kv[0]]):
        n = sum(len(p.exterior.coords) + sum(len(i.coords) for i in p.interiors) for p in (g.geoms if g.geom_type == "MultiPolygon" else [g]))
        print(f"  {lama[polsek]:>2} {polsek:<14} {luas_km2(g):6.1f} km2  {n:4d} titik  {g.geom_type}")
    (GEO / "polsek_poligon.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": fitur}, separators=(",", ":")), encoding="utf-8")
    print("->", GEO / "polsek_poligon.geojson", f"({(GEO / 'polsek_poligon.geojson').stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()

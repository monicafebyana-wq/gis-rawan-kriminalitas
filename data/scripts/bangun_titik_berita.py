"""Bangun data/berita/titik_berita_2024_2026.csv: kejadian kriminal NYATA di Kabupaten Bandung yang diberitakan media,
siap diimpor lewat halaman Titik Kejadian (kolom sumber=berita, akurasi=kecamatan).

Cara membuat (dari root repo):   pip install shapely   &&   python data/scripts/bangun_titik_berita.py

CATATAN PENTING
* Daftar kejadian ada di data/berita/daftar_berita.json, dikurasi manual dari pemberitaan media nasional/regional (kunjungan 15 Nov 2026). Judul dan ringkasan DITULIS ULANG
  dengan kalimat sendiri; hanya tautan, nama media, dan tanggal yang diambil dari sumber. Isi artikel tidak disalin.
* Koordinat BUKAN lokasi TKP. Berita hanya menyebut kecamatan/desa, jadi marker diletakkan di dalam poligon Polsek yang menangani
  (akurasi='kecamatan'), digeser sedikit supaya tidak bertumpuk. Jangan dipakai untuk analisis lokasi persis.
* tanggal = tanggal kejadian bila disebut di berita; jika tidak disebut, tanggal berita/pengungkapan (ditandai di ringkasan).
* Klasifikasi jenis dilakukan penyusun berdasarkan uraian berita (18 jenis baku proyek ini; pembunuhan dan narkoba/obat keras masuk LAIN2),
  BUKAN klasifikasi resmi kepolisian. Perhatikan: GELAP = Penggelapan.
* Kasus kekerasan seksual dan kasus yang melibatkan anak sengaja TIDAK dimasukkan.
* Tambahkan kasus baru dengan menambah objek di daftar_berita.json (hanya URL yang benar-benar ada), lalu jalankan ulang skrip ini.
"""
import csv
import json
import math
import random
from pathlib import Path

from shapely.geometry import Point, shape

DATA = Path(__file__).resolve().parents[1]

DAFTAR = DATA / "berita" / "daftar_berita.json"      # edit berkas ini untuk menambah/mengubah kejadian
BERITA = json.loads(DAFTAR.read_text(encoding="utf-8"))


def main() -> None:
    geo = json.load(open(DATA / "geojson" / "polsek_poligon.geojson", encoding="utf-8"))
    poligon = {f["properties"]["nama_polsek"]: shape(f["geometry"]) for f in geo["features"]}
    rng = random.Random(7)
    terpakai: dict[str, int] = {}
    baris = []
    for b in BERITA:
        g = poligon[b["polsek"]]
        dalam = g.buffer(-0.0015) if not g.buffer(-0.0015).is_empty else g
        pusat = dalam.representative_point()
        n = terpakai.get(b["polsek"], 0)
        terpakai[b["polsek"]] = n + 1
        titik = pusat
        if n:                                                      # kasus ke-2, ke-3 di Polsek yang sama: geser <= ~1,3 km, tetap di dalam poligon
            for _ in range(500):
                r, a = rng.uniform(0.004, 0.012), rng.uniform(0, 2 * math.pi)
                kandidat = Point(pusat.x + r * math.cos(a), pusat.y + r * math.sin(a))
                if dalam.contains(kandidat):
                    titik = kandidat
                    break
        baris.append([round(titik.y, 6), round(titik.x, 6), b["jenis"], b["tgl"], "berita", "kecamatan", b["polsek"],
                      b["judul"], b["sumber"], b["url"], b["tgl_berita"], b["ringkasan"]])
    baris.sort(key=lambda r: r[3])
    out = DATA / "berita" / "titik_berita_2024_2026.csv"
    out.parent.mkdir(exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["lat", "lng", "jenis", "tanggal", "sumber", "akurasi", "polsek", "judul_berita", "sumber_berita", "url_berita", "tanggal_berita", "ringkasan"])
        w.writerows(baris)
    print(f"{len(baris)} titik berita -> {out}")


if __name__ == "__main__":
    main()

"""Ubah CSV koordinat kantor Polsek menjadi perintah SQL UPDATE (akurasi -> 'tepat').

CSV (UTF-8): nama_polsek,lat,lng,alamat   (nama_polsek harus PERSIS sama dengan tabel polsek; baris tanpa lat/lng dilewati)
Pakai:
  python data/scripts/isi_kantor.py data/kantor/kantor_polisi.csv | docker exec -i gis_kriminalitas_db psql -v ON_ERROR_STOP=1 -U postgres -d gis_kriminalitas
Catatan: cara ini tidak masuk audit_log. Untuk satu-satu dengan audit, pakai PUT /api/kantor/{id_polsek} (admin).
"""
import csv
import sys

LON0, LAT0, LON1, LAT1 = 107.2, -7.6, 108.2, -6.6      # sama dengan BATAS_WILAYAH di backend


def lit(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def main(path: str) -> int:
    salah, ok, sql = [], 0, ["BEGIN;"]      # ditahan dulu: kalau ada baris salah, TIDAK ada SQL yang keluar
    with open(path, newline="", encoding="utf-8-sig") as f:
        for no, r in enumerate(csv.DictReader(f), start=2):
            nama, lat, lng = (r.get("nama_polsek") or "").strip(), (r.get("lat") or "").strip(), (r.get("lng") or "").strip()
            if not nama or not lat or not lng:
                continue
            try:
                la, ln = float(lat.replace(",", ".")), float(lng.replace(",", "."))
            except ValueError:
                salah.append(f"baris {no}: lat/lng bukan angka"); continue
            if not (LON0 <= ln <= LON1 and LAT0 <= la <= LAT1):
                salah.append(f"baris {no} ({nama}): di luar kotak Kab. Bandung - lat/lng tertukar?"); continue
            alamat = (r.get("alamat") or "").strip() or None
            sql.append(f"UPDATE kantor_polisi SET geom = ST_SetSRID(ST_MakePoint({ln}, {la}), 4326), "
                  f"alamat = COALESCE({lit(alamat) if alamat else 'NULL'}, alamat), akurasi = 'tepat', diubah_pada = now() "
                  f"WHERE id_polsek = (SELECT id_polsek FROM polsek WHERE nama_polsek = {lit(nama)});")
            ok += 1
    if salah:
        print("\n".join(salah), file=sys.stderr)
        print("DIBATALKAN: perbaiki baris di atas lalu jalankan ulang.", file=sys.stderr)
        return 1
    sql.append("SELECT count(*) FILTER (WHERE akurasi = 'tepat') AS tepat, count(*) FILTER (WHERE akurasi = 'perkiraan') AS masih_perkiraan FROM kantor_polisi;")
    sql.append("COMMIT;")
    print("\n".join(sql))
    print(f"{ok} kantor akan diperbarui (cek: baris UPDATE yang 'UPDATE 0' berarti nama_polsek tidak cocok).", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]) if len(sys.argv) == 2 else print(__doc__) or 2)

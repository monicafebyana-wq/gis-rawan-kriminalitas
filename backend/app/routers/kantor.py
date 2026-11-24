"""Kantor Polsek (titik) dan jarak titik kejadian -> kantor. Jarak = garis lurus dalam meter (geography), BUKAN jarak tempuh jalan.

  GET /api/kantor                  GeoJSON kantor Polsek                                         PUBLIK
  GET /api/kantor/terdekat         kantor terdekat dari sebuah koordinat (lat, lng)             PUBLIK
  GET /api/kantor/jarak/ringkasan  rata-rata/median/maks jarak titik kejadian per Polsek        PUBLIK (agregat saja)
  GET /api/kantor/jarak            jarak tiap titik kejadian ke kantor Polsek-nya (koordinat persis) login
  PUT /api/kantor/{id_polsek}      isi/ubah koordinat kantor (otomatis akurasi = 'tepat')       khusus admin
Titik tanpa id_polsek (di luar semua poligon) tidak punya kantor penanggung jawab, jadi tidak ikut dihitung (dilaporkan terpisah).
Filter titik (tahun, dari, sampai, jenis, polsek, sumber) sama persis dengan /api/heatmap dan /api/titik.
"""
from datetime import date

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from app.db import Conn
from app.deps import Admin, Pengguna
from app.errors import tidak_ditemukan, validasi_gagal
from app.routers.titik import _WHERE, _filter
from app.services import audit
from app.services.geojson_polsek import BATAS_WILAYAH

router = APIRouter(tags=["Kantor polisi"])


class KantorUbah(BaseModel):
    lat: float = Field(ge=-90, le=90, description="lintang kantor, mis. -7.02")
    lng: float = Field(ge=-180, le=180, description="bujur kantor, mis. 107.52")
    nama: str | None = Field(None, min_length=3, max_length=150)
    alamat: str | None = Field(None, max_length=300)


def _jumlah_perkiraan(conn) -> dict:
    r = conn.execute("SELECT count(*)::int AS total, count(*) FILTER (WHERE akurasi = 'perkiraan')::int AS perkiraan FROM kantor_polisi").fetchone()
    return {"kantor_total": r["total"], "kantor_perkiraan": r["perkiraan"]}


def _catatan(info: dict) -> str:
    teks = "Jarak garis lurus (bukan jarak tempuh jalan)."
    if info["kantor_perkiraan"]:
        teks += f" {info['kantor_perkiraan']} dari {info['kantor_total']} kantor masih titik PERKIRAAN (belum koordinat asli), jadi jaraknya belum bermakna."
    return teks


@router.get("/kantor", summary="Kantor Polsek (GeoJSON, publik)")
def daftar_kantor(conn: Conn):
    rows = conn.execute("""SELECT k.id_kantor, k.id_polsek, p.nama_polsek, k.nama, k.alamat, k.akurasi,
                                  ST_Y(k.geom)::float8 AS lat, ST_X(k.geom)::float8 AS lng
                           FROM kantor_polisi k JOIN polsek p ON p.id_polsek = k.id_polsek ORDER BY k.id_polsek""").fetchall()
    fitur = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [r["lng"], r["lat"]]},
              "properties": {"id_kantor": r["id_kantor"], "id_polsek": r["id_polsek"], "nama_polsek": r["nama_polsek"],
                             "nama": r["nama"], "alamat": r["alamat"], "akurasi": r["akurasi"]}} for r in rows]
    return {"type": "FeatureCollection", **_jumlah_perkiraan(conn), "features": fitur}


@router.get("/kantor/terdekat", summary="Kantor Polsek terdekat dari sebuah titik (publik)")
def kantor_terdekat(conn: Conn, lat: float = Query(..., ge=-90, le=90), lng: float = Query(..., ge=-180, le=180),
                    limit: int = Query(3, ge=1, le=30)):
    rows = conn.execute("""SELECT k.id_polsek, p.nama_polsek, k.nama, k.alamat, k.akurasi,
                                  ST_Y(k.geom)::float8 AS lat, ST_X(k.geom)::float8 AS lng,
                                  ST_Distance(k.geom::geography, pt.g::geography)::float8 AS jarak_meter
                           FROM kantor_polisi k JOIN polsek p ON p.id_polsek = k.id_polsek
                           CROSS JOIN (SELECT ST_SetSRID(ST_MakePoint(%(lng)s, %(lat)s), 4326) AS g) pt
                           ORDER BY jarak_meter, k.id_polsek LIMIT %(limit)s""", {"lat": lat, "lng": lng, "limit": limit}).fetchall()
    for r in rows:
        r["jarak_meter"] = round(r["jarak_meter"], 1)
    return {"titik": {"lat": lat, "lng": lng}, **_jumlah_perkiraan(conn), "data": rows}


@router.get("/kantor/jarak/ringkasan", summary="Ringkasan jarak titik kejadian ke kantor per Polsek (publik)")
def ringkasan_jarak(conn: Conn, tahun: int | None = Query(None, ge=2000, le=2100), dari: date | None = None, sampai: date | None = None,
                    jenis: str | None = Query(None, description="id_jenis dipisah koma"), polsek: str | None = Query(None, description="id_polsek dipisah koma"),
                    sumber: str | None = Query(None, description="laporan,berita,simulasi")):
    prm = _filter(tahun, dari, sampai, jenis, polsek, sumber)
    rows = conn.execute(f"""
        SELECT p.id_polsek, p.nama_polsek, k.akurasi AS akurasi_kantor, count(*)::int AS jumlah_titik,
               round(avg(d.m))::int AS rata_meter,
               round(percentile_cont(0.5) WITHIN GROUP (ORDER BY d.m))::int AS median_meter,
               round(max(d.m))::int AS maks_meter
        FROM titik_kejadian t
        JOIN polsek p ON p.id_polsek = t.id_polsek
        JOIN kantor_polisi k ON k.id_polsek = t.id_polsek
        CROSS JOIN LATERAL (SELECT ST_Distance(t.geom::geography, k.geom::geography) AS m) d
        WHERE {_WHERE}
        GROUP BY p.id_polsek, p.nama_polsek, k.akurasi
        ORDER BY rata_meter DESC, p.id_polsek""", prm).fetchall()
    tanpa = conn.execute(f"SELECT count(*)::int AS n FROM titik_kejadian t WHERE t.id_polsek IS NULL AND {_WHERE}", prm).fetchone()["n"]
    info = _jumlah_perkiraan(conn)
    return {"catatan": _catatan(info), **info, "titik_tanpa_polsek": tanpa, "data": rows}


@router.get("/kantor/jarak", summary="Jarak tiap titik kejadian ke kantor Polsek-nya (operator/admin)")
def jarak_titik(conn: Conn, user: Pengguna, tahun: int | None = Query(None, ge=2000, le=2100), dari: date | None = None, sampai: date | None = None,
                jenis: str | None = Query(None), polsek: str | None = Query(None), sumber: str | None = Query(None),
                limit: int = Query(100, ge=1, le=1000), offset: int = Query(0, ge=0)):
    prm = {**_filter(tahun, dari, sampai, jenis, polsek, sumber), "limit": limit, "offset": offset}
    dasar = f"""FROM titik_kejadian t
        JOIN polsek p ON p.id_polsek = t.id_polsek
        JOIN jenis_kejahatan j ON j.id_jenis = t.id_jenis
        JOIN kantor_polisi k ON k.id_polsek = t.id_polsek
        WHERE {_WHERE}"""
    total = conn.execute(f"SELECT count(*)::int AS n {dasar}", prm).fetchone()["n"]
    rows = conn.execute(f"""
        SELECT t.id_titik, ST_Y(t.geom)::float8 AS lat, ST_X(t.geom)::float8 AS lng, t.id_polsek, p.nama_polsek,
               t.id_jenis, j.nama_jenis, t.tanggal, t.sumber_data, t.akurasi AS akurasi_titik, k.akurasi AS akurasi_kantor,
               round(ST_Distance(t.geom::geography, k.geom::geography))::int AS jarak_meter
        {dasar} ORDER BY jarak_meter DESC, t.id_titik LIMIT %(limit)s OFFSET %(offset)s""", prm).fetchall()
    info = _jumlah_perkiraan(conn)
    return {"catatan": _catatan(info), **info, "total": total, "limit": limit, "offset": offset, "data": rows}


@router.put("/kantor/{id_polsek}", summary="Isi/ubah koordinat kantor Polsek (khusus admin)")
def ubah_kantor(id_polsek: int, body: KantorUbah, conn: Conn, user: Admin):
    x0, y0, x1, y1 = BATAS_WILAYAH
    if not (x0 <= body.lng <= x1 and y0 <= body.lat <= y1):
        raise validasi_gagal(f"Koordinat di luar kotak wilayah (lng {x0}-{x1}, lat {y0} s/d {y1}) - lat/lng tertukar?", ["lat", "lng"])
    pl = conn.execute("SELECT nama_polsek FROM polsek WHERE id_polsek = %s", (id_polsek,)).fetchone()
    if pl is None:
        raise tidak_ditemukan(f"Polsek {id_polsek} tidak ditemukan")
    lama = conn.execute("""SELECT nama, alamat, akurasi, ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng
                           FROM kantor_polisi WHERE id_polsek = %s""", (id_polsek,)).fetchone()
    prm = {"id": id_polsek, "lat": body.lat, "lng": body.lng, "nama": body.nama, "alamat": body.alamat, "nama_baku": f"Polsek {pl['nama_polsek']}"}
    conn.execute("""INSERT INTO kantor_polisi (id_polsek, nama, alamat, geom, akurasi)
                    VALUES (%(id)s, COALESCE(%(nama)s, %(nama_baku)s), %(alamat)s, ST_SetSRID(ST_MakePoint(%(lng)s, %(lat)s), 4326), 'tepat')
                    ON CONFLICT (id_polsek) DO UPDATE SET geom = EXCLUDED.geom, nama = COALESCE(%(nama)s, kantor_polisi.nama),
                        alamat = COALESCE(%(alamat)s, kantor_polisi.alamat), akurasi = 'tepat', diubah_pada = now()""", prm)
    baru = conn.execute("""SELECT k.id_kantor, k.id_polsek, k.nama, k.alamat, k.akurasi, ST_Y(k.geom)::float8 AS lat, ST_X(k.geom)::float8 AS lng,
                                  COALESCE(ST_Covers(p.geom, k.geom), false) AS di_dalam_wilayah
                           FROM kantor_polisi k JOIN polsek p ON p.id_polsek = k.id_polsek WHERE k.id_polsek = %s""", (id_polsek,)).fetchone()
    audit.catat(conn, user, "ubah" if lama else "tambah", "kantor", id_polsek,
                {"sebelum": lama, "sesudah": {k: baru[k] for k in ("nama", "alamat", "akurasi", "lat", "lng")}})
    return baru

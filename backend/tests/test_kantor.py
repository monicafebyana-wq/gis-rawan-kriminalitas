"""Kantor Polsek + jarak titik kejadian. Perubahan koordinat kantor dipulihkan setelah tiap tes yang menulis."""
import psycopg
import pytest

from app.db import conninfo


@pytest.fixture()
def pulihkan_kantor(db_hidup):
    """Simpan kondisi semua kantor, kembalikan persis setelah tes (geom, nama, alamat, akurasi)."""
    with psycopg.connect(conninfo(), autocommit=True) as c:
        asli = c.execute("SELECT id_polsek, nama, alamat, akurasi, ST_AsEWKB(geom) AS g FROM kantor_polisi").fetchall()
    yield
    with psycopg.connect(conninfo(), autocommit=True) as c:
        for r in asli:
            c.execute("""UPDATE kantor_polisi SET nama = %s, alamat = %s, akurasi = %s, geom = ST_GeomFromEWKB(%s) WHERE id_polsek = %s""",
                      (r[0 + 1], r[2], r[3], r[4], r[0]))


def _fitur(client):
    r = client.get("/api/kantor")
    assert r.status_code == 200, r.text
    return r.json()


def test_daftar_kantor_publik(client, db_hidup):
    j = _fitur(client)
    assert j["type"] == "FeatureCollection" and len(j["features"]) >= 1
    f = j["features"][0]
    assert f["geometry"]["type"] == "Point" and len(f["geometry"]["coordinates"]) == 2
    assert {"id_polsek", "nama_polsek", "nama", "akurasi"} <= set(f["properties"])
    assert f["properties"]["akurasi"] in ("tepat", "perkiraan")
    assert j["kantor_total"] == len(j["features"]) and 0 <= j["kantor_perkiraan"] <= j["kantor_total"]


def test_terdekat_dari_koordinat_kantor_sendiri(client, db_hidup):
    f = _fitur(client)["features"][0]
    lng, lat = f["geometry"]["coordinates"]
    r = client.get("/api/kantor/terdekat", params={"lat": lat, "lng": lng, "limit": 2})
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d[0]["id_polsek"] == f["properties"]["id_polsek"] and d[0]["jarak_meter"] < 1
    assert len(d) <= 2 and (len(d) < 2 or d[0]["jarak_meter"] <= d[1]["jarak_meter"])


def test_terdekat_validasi(client, db_hidup):
    assert client.get("/api/kantor/terdekat", params={"lat": 200, "lng": 107.5}).status_code == 400
    assert client.get("/api/kantor/terdekat", params={"lat": -7.0}).status_code == 400


def test_ubah_kantor_hanya_admin(client, header, db_hidup):
    idp = _fitur(client)["features"][0]["properties"]["id_polsek"]
    body = {"lat": -7.0, "lng": 107.5}
    assert client.put(f"/api/kantor/{idp}", json=body).status_code == 401
    assert client.put(f"/api/kantor/{idp}", json=body, headers=header["operator"]).status_code == 403


def test_ubah_kantor_jadi_tepat_dan_tercatat(client, header, pulihkan_kantor):
    f = _fitur(client)["features"][0]
    idp = f["properties"]["id_polsek"]
    lng, lat = f["geometry"]["coordinates"]
    r = client.put(f"/api/kantor/{idp}", json={"lat": lat + 0.001, "lng": lng + 0.001, "alamat": "Jl. Uji No. 1"}, headers=header["admin"])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["akurasi"] == "tepat" and j["alamat"] == "Jl. Uji No. 1"
    assert abs(j["lat"] - (lat + 0.001)) < 1e-9 and abs(j["lng"] - (lng + 0.001)) < 1e-9
    baru = next(x for x in _fitur(client)["features"] if x["properties"]["id_polsek"] == idp)
    assert baru["properties"]["akurasi"] == "tepat"
    log = client.get("/api/audit", headers=header["admin"], params={"entitas": "kantor"})
    assert log.status_code == 200, log.text


def test_ubah_kantor_koordinat_tertukar_atau_luar_wilayah(client, header, db_hidup):
    idp = _fitur(client)["features"][0]["properties"]["id_polsek"]
    r = client.put(f"/api/kantor/{idp}", json={"lat": 107.5, "lng": -7.0}, headers=header["admin"])   # lat/lng tertukar
    assert r.status_code == 400
    r = client.put(f"/api/kantor/{idp}", json={"lat": -6.2, "lng": 106.8}, headers=header["admin"])   # Jakarta, di luar kotak
    assert r.status_code == 400


def test_ubah_kantor_polsek_tidak_ada(client, header, db_hidup):
    r = client.put("/api/kantor/999999", json={"lat": -7.0, "lng": 107.5}, headers=header["admin"])
    assert r.status_code == 404


def test_ringkasan_publik(client, db_hidup):
    r = client.get("/api/kantor/jarak/ringkasan")
    assert r.status_code == 200, r.text
    j = r.json()
    assert {"catatan", "kantor_total", "kantor_perkiraan", "titik_tanpa_polsek", "data"} <= set(j)
    for d in j["data"]:
        assert d["jumlah_titik"] >= 1 and 0 <= d["median_meter"] <= d["maks_meter"] and d["rata_meter"] <= d["maks_meter"]
        assert "lat" not in d and "lng" not in d                 # agregat saja, koordinat persis tidak dibuka ke publik
    assert client.get("/api/kantor/jarak/ringkasan", params={"jenis": "abc"}).status_code == 400


def test_jarak_per_titik_butuh_login(client, header, db_hidup):
    assert client.get("/api/kantor/jarak").status_code == 401
    r = client.get("/api/kantor/jarak", headers=header["operator"], params={"limit": 5})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["limit"] == 5 and len(j["data"]) <= 5 and j["total"] >= len(j["data"])
    jarak = [d["jarak_meter"] for d in j["data"]]
    assert jarak == sorted(jarak, reverse=True) and all(x >= 0 for x in jarak)


def test_jarak_cocok_dengan_hitungan_sql_langsung(client, header, koneksi):
    r = client.get("/api/kantor/jarak", headers=header["operator"], params={"limit": 1})
    assert r.status_code == 200, r.text
    if not r.json()["data"]:
        pytest.skip("Belum ada titik kejadian ber-Polsek")
    d = r.json()["data"][0]
    langsung = koneksi.execute("""SELECT round(ST_Distance(t.geom::geography, k.geom::geography))::int AS m
                                  FROM titik_kejadian t JOIN kantor_polisi k ON k.id_polsek = t.id_polsek WHERE t.id_titik = %s""",
                               (d["id_titik"],)).fetchone()["m"]
    assert d["jarak_meter"] == langsung

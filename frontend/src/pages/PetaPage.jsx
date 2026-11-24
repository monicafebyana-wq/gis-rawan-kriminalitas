import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, GeoJSON, CircleMarker, Polyline, Tooltip, Popup, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet.heat'; // harus SESUDAH leaflet: menambah L.heatLayer
import 'leaflet/dist/leaflet.css';
import { api } from '../api.js';
import CatatanTahun from '../components/CatatanTahun.jsx';

// Halaman Peta (/peta): bilah filter di atas, peta besar di kiri, panel Kontrol Layer + Keterangan Zona di kanan.
// Poligon diwarnai menurut zona; klik poligon untuk melihat rincian jenis kejahatan.
// Lapisan tambahan: heatmap titik kejadian (GET /api/heatmap), titik kejadian satu per satu dengan jenis
// kejahatannya (GET /api/titik/sebaran), kejadian yang dilengkapi berita (GET /api/berita-kejadian), dan alat Cek lokasi
// (GET /api/spasial/titik) lewat klik atau GPS. Peringatan per tahun (mis. data simulasi) datang dari GET /api/tahun.

const WARNA = { tinggi: '#D96C7B', sedang: '#F5B58A', rendah: '#9ACDB8' };
const TEKS_ZONA = { tinggi: '#4A1B22', sedang: '#5A3414', rendah: '#16463A' };
const WARNA_TITIK = '#7C3AED'; // titik kejadian: ungu (tidak bentrok dengan warna zona)
const WARNA_BERITA = '#0E7490'; // kejadian berita: biru kehijauan tua
const WARNA_KANTOR = '#0F172A'; // kantor Polsek: biru tua hampir hitam
const WARNA_GARIS = '#B45309'; // garis titik -> kantor
const WARNA_CEK = '#1D4ED8'; // penanda Cek lokasi / GPS: biru, seperti penanda lokasi di peta pada umumnya
const PUSAT_AWAL = [-7.05, 107.55]; // Kab. Bandung
// Pilihan peta dasar (Kontrol Layer).
const PETA_DASAR = {
  osm: {
    nama: 'Peta Jalan',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  },
  satelit: {
    nama: 'Citra Satelit',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri',
  },
  topo: {
    nama: 'Topografi',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap, &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  },
};
const FILTER_AWAL = { tahun: '', jenis: '', polsek: '', zona: ['tinggi', 'sedang', 'rendah'] };
const GRID_TITIK = 0.0005; // ~55 m: sel grid terkecil yang diizinkan backend, dipakai untuk titik satu per satu

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Ubah pilihan filter di layar menjadi parameter API.
function keParams(f) {
  const p = { tahun: f.tahun, jenis: f.jenis, polsek: f.polsek };
  if (f.zona.length < 3) p.zona = f.zona.join(',');
  return p;
}

// Pas-kan tampilan peta ke semua poligon yang sedang tampil.
// Jarak garis lurus (meter) antara dua koordinat, rumus haversine. Hasilnya perkiraan; angka resmi dari backend (/api/kantor/*).
function meterAntara(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180;
  const h = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
// Kantor milik Polsek `idPolsek` bila diketahui; kalau tidak, kantor terdekat. null bila data kantor belum termuat.
function cariKantor(kantor, lat, lng, idPolsek) {
  if (!kantor) return null;
  let terbaik = null;
  for (const f of kantor.features) {
    const [kl, ka] = f.geometry.coordinates;
    const k = { ...f.properties, lat: ka, lng: kl, meter: meterAntara(lat, lng, ka, kl) };
    if (idPolsek != null && k.id_polsek === idPolsek) return { ...k, milikPolsek: true };
    if (!terbaik || k.meter < terbaik.meter) terbaik = k;
  }
  return terbaik;
}
const teksJarak = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

function InfoJarak({ k }) {
  if (!k) return null;
  return (
    <div className="small mt-2 pt-2 border-top">
      {k.milikPolsek ? 'Jarak ke kantor ' : 'Kantor terdekat: '}
      <strong>{k.nama}</strong> ± {teksJarak(k.meter)}
      <div className="text-secondary">
        Garis lurus, bukan jarak tempuh.{k.akurasi === 'perkiraan' && ' Lokasi kantor masih perkiraan.'}
      </div>
    </div>
  );
}

function PasKanPeta({ data }) {
  const map = useMap();
  useEffect(() => {
    if (!data || !data.features.length) return;
    const batas = L.geoJSON(data).getBounds();
    if (batas.isValid()) map.fitBounds(batas, { padding: [20, 20] });
  }, [data, map]);
  return null;
}

// Heatmap titik kejadian. `data` = respons /api/heatmap; titik sudah dirangkum per sel grid, bobot = jumlah kejadian.
function LapisanHeat({ data, radius }) {
  const map = useMap();
  useEffect(() => {
    if (!data || data.data.length === 0) return undefined;
    const lapisan = L.heatLayer(
      data.data.map((d) => [d.lat, d.lng, d.bobot]),
      {
        radius,
        blur: Math.round(radius * 0.8),
        max: Math.max(data.maks_bobot, 3), // data jarang (bobot 1-2) tidak langsung merah semua
        minOpacity: 0.35,
        gradient: { 0.2: '#9ACDB8', 0.55: '#F5B58A', 1: '#D96C7B' },
      }
    ).addTo(map);
    return () => {
      map.removeLayer(lapisan);
    };
  }, [data, radius, map]);
  return null;
}

// Alat Cek lokasi: saat aktif, klik di peta diteruskan ke `onKlik`.
function KlikPeta({ aktif, onKlik }) {
  const map = useMap();
  useMapEvents({
    click: (e) => {
      if (aktif) onKlik(e.latlng);
    },
  });
  // Props MapContainer (mis. className) hanya dibaca saat peta dibuat, jadi kursor crosshair dipasang langsung ke elemen peta.
  useEffect(() => {
    map.getContainer().classList.toggle('peta-cek', aktif);
  }, [aktif, map]);
  return null;
}

// Geser peta ke posisi GPS pengguna.
function TerbangKe({ titik }) {
  const map = useMap();
  useEffect(() => {
    if (titik) map.flyTo([titik.lat, titik.lng], Math.max(map.getZoom(), 13));
  }, [titik, map]);
  return null;
}

const tglId = (iso) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const aman = (u) => /^https?:\/\//i.test(u); // tautan hanya http/https (bukan javascript:)

// Popup kejadian berita: jenis, tanggal, wilayah, dan tautan ke berita (dibuka di tab baru).
function PopupBerita({ p }) {
  return (
    <div className="popup-berita">
      <div className="fw-bold">{p.nama_jenis}</div>
      <div className="small text-secondary mb-2">
        {tglId(p.tanggal)}{p.nama_polsek && ` · Polsek ${p.nama_polsek}`}
      </div>
      {p.berita.map((b) => (
        <div className="mb-2" key={b.id_berita}>
          {aman(b.url) ? (
            <a href={b.url} target="_blank" rel="noopener noreferrer" className="fw-semibold">{b.judul}</a>
          ) : (
            <span className="fw-semibold">{b.judul}</span>
          )}
          <div className="small text-secondary">
            {b.sumber}{b.tanggal_terbit && ` · ${tglId(b.tanggal_terbit)}`}
          </div>
          {b.ringkasan && <div className="small">{b.ringkasan}</div>}
        </div>
      ))}
      {p.akurasi !== 'tepat' && (
        <div className="small fst-italic text-secondary border-top pt-1">
          Posisi penanda hanya perkiraan di wilayah {p.akurasi === 'desa' ? 'desa' : 'kecamatan'} yang disebut berita,
          bukan lokasi kejadian yang tepat.
        </div>
      )}
    </div>
  );
}

// Isi popup: rincian jenis kejahatan satu Polsek.
function isiPopup(d) {
  const baris = d.rincian_jenis
    .map((r) => `<tr><td>${esc(r.nama_jenis)}</td><td class="text-end fw-semibold">${r.jumlah}</td></tr>`)
    .join('');
  return `
    <div class="popup-polsek">
      <div class="fw-bold fs-6">Polsek ${esc(d.nama_polsek)}</div>
      <div class="mb-2">
        <span class="badge" style="background:${WARNA[d.kategori_zona]};color:${d.kategori_zona === 'sedang' ? '#000' : '#fff'}">
          Zona ${LABEL[d.kategori_zona]}</span>
        <span class="ms-1">${d.total_kasus} kasus (${d.tahun})</span>
      </div>
      <table class="table table-sm mb-0"><tbody>${baris}</tbody></table>
    </div>`;
}

export default function PetaPage() {
  const [daftarTahun, setDaftarTahun] = useState([]);
  const [daftarJenis, setDaftarJenis] = useState([]);
  const [daftarPolsek, setDaftarPolsek] = useState([]);

  const [form, setForm] = useState(FILTER_AWAL); // pilihan di panel (belum diterapkan)
  const [terapkan, setTerapkan] = useState(FILTER_AWAL); // filter yang dipakai peta
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('memuat'); // memuat | ok | gagal
  const [pesanGagal, setPesanGagal] = useState('');
  const [filterTerbuka, setFilterTerbuka] = useState(false); // hanya untuk layar HP
  const [dasar, setDasar] = useState('osm'); // peta dasar yang dipilih
  const [opasitas, setOpasitas] = useState(70); // kepekatan warna zona, 20-100 (%)
  const opasitasRef = useRef(0.7); // dibaca gayaPoligon, supaya tidak ketinggalan nilai lama
  const geoRef = useRef(null);

  // Lapisan tambahan
  const [zonaTampil, setZonaTampil] = useState(true); // warna zona
  const zonaRef = useRef(true);
  const [heatAktif, setHeatAktif] = useState(false);
  const [heat, setHeat] = useState(null); // respons /api/heatmap
  const [heatStatus, setHeatStatus] = useState('diam'); // diam | memuat | ok | gagal
  const [radiusHeat, setRadiusHeat] = useState(25);
  const [titikAktif, setTitikAktif] = useState(false);
  const [titik, setTitik] = useState(null); // respons /api/titik/sebaran (titik + rincian jenis)
  const [titikStatus, setTitikStatus] = useState('diam'); // diam | memuat | ok | gagal
  const [beritaAktif, setBeritaAktif] = useState(false);
  const [berita, setBerita] = useState(null); // respons /api/berita-kejadian (GeoJSON)
  const [beritaStatus, setBeritaStatus] = useState('diam'); // diam | memuat | ok | gagal
  const [catatanTahun, setCatatanTahun] = useState({}); // { "2025": "Data simulasi ..." } dari /api/tahun
  const [kantorAktif, setKantorAktif] = useState(false);
  const [kantor, setKantor] = useState(null); // respons /api/kantor (GeoJSON); juga dipakai untuk jarak di popup titik/berita
  const [kantorStatus, setKantorStatus] = useState('diam'); // diam | memuat | ok | gagal
  const [garis, setGaris] = useState(null); // [[lat,lng],[lat,lng]] titik yang popup-nya terbuka -> kantornya
  const [cekAktif, setCekAktif] = useState(false);
  const [cek, setCek] = useState(null); // { lat, lng, hasil | galat }
  const [fokus, setFokus] = useState(null); // posisi GPS pengguna, peta terbang ke sini
  const [gpsStatus, setGpsStatus] = useState('');
  const [sedangUnduh, setSedangUnduh] = useState('');
  const [galatUnduh, setGalatUnduh] = useState('');

  // Sekali di awal: isi pilihan filter.
  useEffect(() => {
    Promise.all([api.tahun(), api.jenis(), api.polsek()])
      .then(([t, j, p]) => {
        setDaftarTahun(t.data);
        setCatatanTahun(t.catatan || {});
        setDaftarJenis(j.data);
        setDaftarPolsek(
          p.features
            .map((f) => ({ id: f.properties.id_polsek, nama: f.properties.nama_polsek }))
            .sort((a, b) => a.nama.localeCompare(b.nama))
        );
        setForm((f) => ({ ...f, tahun: String(t.terbaru) }));
        setTerapkan((f) => ({ ...f, tahun: String(t.terbaru) }));
      })
      .catch(() => {});
  }, []);

  // Setiap filter diterapkan: ambil data peta.
  useEffect(() => {
    let batal = false; // abaikan balasan permintaan lama bila filter sudah berganti (balasan bisa tiba tidak berurutan)
    setStatus('memuat');
    api
      .polsek(keParams(terapkan))
      .then((fc) => {
        if (batal) return;
        setData(fc);
        setStatus('ok');
      })
      .catch((e) => {
        if (batal) return;
        setPesanGagal(e.message);
        setStatus('gagal');
      });
    return () => {
      batal = true;
    };
  }, [terapkan]);

  // Heatmap: ikut filter tahun, jenis, dan polsek yang sedang diterapkan (filter zona tidak berlaku untuk titik).
  useEffect(() => {
    if (!heatAktif || !terapkan.tahun) return undefined;
    let batal = false;
    setHeatStatus('memuat');
    api
      .heatmap({ tahun: terapkan.tahun, jenis: terapkan.jenis, polsek: terapkan.polsek, grid: 0.002 })
      .then((r) => {
        if (batal) return;
        setHeat(r);
        setHeatStatus('ok');
      })
      .catch(() => {
        if (!batal) setHeatStatus('gagal');
      });
    return () => {
      batal = true;
    };
  }, [heatAktif, terapkan]);

  // Titik kejadian satu per satu (~55 m) lengkap dengan rincian jenis kejahatannya.
  useEffect(() => {
    if (!titikAktif || !terapkan.tahun) return undefined;
    let batal = false;
    setTitikStatus('memuat');
    api
      .titikSebaran({ tahun: terapkan.tahun, jenis: terapkan.jenis, polsek: terapkan.polsek, grid: GRID_TITIK })
      .then((r) => {
        if (batal) return;
        setTitik(r);
        setTitikStatus('ok');
      })
      .catch(() => {
        if (!batal) setTitikStatus('gagal');
      });
    return () => {
      batal = true;
    };
  }, [titikAktif, terapkan]);

  // Kejadian yang dilengkapi berita: ikut filter tahun, jenis, dan polsek.
  useEffect(() => {
    if (!beritaAktif || !terapkan.tahun) return undefined;
    let batal = false;
    setBeritaStatus('memuat');
    api
      .beritaKejadian({ tahun: terapkan.tahun, jenis: terapkan.jenis, polsek: terapkan.polsek })
      .then((r) => {
        if (batal) return;
        setBerita(r);
        setBeritaStatus('ok');
      })
      .catch(() => {
        if (!batal) setBeritaStatus('gagal');
      });
    return () => {
      batal = true;
    };
  }, [beritaAktif, terapkan]);

  // Data kantor dimuat sekali, bila lapisan kantor ATAU lapisan yang menampilkan jarak (titik/berita) menyala.
  const perluKantor = kantorAktif || titikAktif || beritaAktif;
  useEffect(() => {
    if (!perluKantor || kantor) return undefined;
    let batal = false;
    setKantorStatus('memuat');
    api
      .kantor()
      .then((r) => {
        if (batal) return;
        setKantor(r);
        setKantorStatus('ok');
      })
      .catch(() => {
        if (!batal) setKantorStatus('gagal');
      });
    return () => {
      batal = true;
    };
  }, [perluKantor, kantor]);

  // Popup titik/berita terbuka -> gambar garis ke kantornya (hilang saat popup ditutup).
  function bukaJarak(lat, lng, idPolsek) {
    const k = cariKantor(kantor, lat, lng, idPolsek);
    setGaris(k ? [[lat, lng], [k.lat, k.lng]] : null);
  }

  async function cekLokasi(ll) {
    const t = { lat: ll.lat, lng: ll.lng };
    setCek({ ...t, memuat: true });
    try {
      const q = { lat: ll.lat.toFixed(6), lng: ll.lng.toFixed(6) };
      const [r, kt] = await Promise.all([
        api.spasialTitik({ ...q, tahun: terapkan.tahun }),
        api.kantorTerdekat({ ...q, limit: 1 }).catch(() => null), // kantor opsional: gagal tidak membatalkan cek wilayah
      ]);
      setCek({ ...t, hasil: r, kantor: kt?.data?.[0] || null });
    } catch (e) {
      setCek({ ...t, galat: e.message });
    }
  }

  // Ambil posisi GPS browser, lalu periksa wilayah dan zonanya dengan alat Cek lokasi.
  function lokasiSaya() {
    if (!navigator.geolocation) {
      setGpsStatus('Browser ini tidak mendukung GPS.');
      return;
    }
    setCekAktif(true);
    setGpsStatus('Mencari lokasimu…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const ll = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setGpsStatus('');
        setFokus(ll);
        cekLokasi(ll);
      },
      (err) =>
        setGpsStatus(
          err.code === 1
            ? 'Izin lokasi ditolak. Aktifkan lewat ikon gembok di address bar.'
            : 'Lokasi tidak bisa ditemukan.'
        ),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function unduhRekap(format) {
    setSedangUnduh(format);
    setGalatUnduh('');
    try {
      await api.unduhRekap(format, { tahun: terapkan.tahun, jenis: terapkan.jenis, polsek: terapkan.polsek });
    } catch (e) {
      setGalatUnduh(e.message);
    } finally {
      setSedangUnduh('');
    }
  }

  const hitungZona = useMemo(() => {
    const h = { tinggi: 0, sedang: 0, rendah: 0 };
    if (data) data.features.forEach((f) => { h[f.properties.kategori_zona] += 1; });
    return h;
  }, [data]);

  const totalKasus = useMemo(
    () => (data ? data.features.reduce((a, f) => a + f.properties.total_kasus, 0) : 0),
    [data]
  );

  function ubahZona(z) {
    setForm((f) => ({
      ...f,
      zona: f.zona.includes(z) ? f.zona.filter((x) => x !== z) : [...f.zona, z],
    }));
  }

  function tampilkan(e) {
    e.preventDefault();
    if (form.zona.length === 0) return;
    setTerapkan(form);
    setFilterTerbuka(false);
  }

  function aturUlang() {
    const awal = { ...FILTER_AWAL, tahun: form.tahun };
    setForm(awal);
    setTerapkan(awal);
  }

  const gayaPoligon = (feature) => ({
    color: zonaRef.current ? '#ffffff' : '#7a5c3a',
    weight: 1.5,
    fillColor: WARNA[feature.properties.kategori_zona] || '#9aa3af',
    fillOpacity: zonaRef.current ? opasitasRef.current : 0.03, // hampir transparan tapi tetap bisa diklik
  });

  function ubahZonaTampil(nilai) {
    setZonaTampil(nilai);
    zonaRef.current = nilai;
    if (geoRef.current) geoRef.current.setStyle(gayaPoligon);
  }

  function ubahOpasitas(nilai) {
    const n = Number(nilai);
    setOpasitas(n);
    opasitasRef.current = n / 100;
    if (geoRef.current) geoRef.current.setStyle(gayaPoligon);
  }

  function tiapFitur(feature, layer) {
    const p = feature.properties;
    layer.bindTooltip(`${p.nama_polsek} · ${p.total_kasus} kasus`, { sticky: true });
    layer.bindPopup('<div class="text-secondary">Memuat rincian…</div>', { maxWidth: 300 });
    layer.on({
      mouseover: () => layer.setStyle({ weight: 3, fillOpacity: zonaRef.current ? 0.85 : 0.15 }),
      mouseout: () => layer.setStyle(gayaPoligon(feature)),
      click: () => {
        api
          .polsekDetail(p.id_polsek, { tahun: terapkan.tahun })
          .then((d) => layer.setPopupContent(isiPopup(d)))
          .catch(() => layer.setPopupContent('<div class="text-danger">Rincian gagal dimuat.</div>'));
      },
    });
  }

  return (
    <>
      <div className="mb-3">
        <h1 className="h3 mb-1">Peta Rawan Kriminalitas Kabupaten Bandung</h1>
        <p className="text-secondary mb-0">
          Warna wilayah menunjukkan tingkat kerawanan. Klik wilayah di peta untuk melihat rincian kasus.
        </p>
      </div>

      {/* Bilah filter */}
      <button
        type="button"
        className="btn btn-primary w-100 d-lg-none mb-2"
        onClick={() => setFilterTerbuka((v) => !v)}
        aria-expanded={filterTerbuka}
      >
        {filterTerbuka ? 'Tutup pencarian' : 'Cari & saring data'}
      </button>

      <form className={`card mb-3 ${filterTerbuka ? '' : 'd-none'} d-lg-block`} onSubmit={tampilkan}>
        <div className="card-body">
          <div className="row g-3 align-items-end">
            <div className="col-6 col-lg-2">
              <label className="form-label fw-semibold" htmlFor="f-tahun">Tahun</label>
              <select
                id="f-tahun"
                className="form-select"
                value={form.tahun}
                onChange={(e) => setForm({ ...form, tahun: e.target.value })}
              >
                {daftarTahun.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

            <div className="col-6 col-lg-3">
              <label className="form-label fw-semibold" htmlFor="f-jenis">Jenis kejahatan</label>
              <select
                id="f-jenis"
                className="form-select"
                value={form.jenis}
                onChange={(e) => setForm({ ...form, jenis: e.target.value })}
              >
                <option value="">Semua jenis</option>
                {daftarJenis.map((j) => <option key={j.id_jenis} value={j.id_jenis}>{j.nama_jenis}</option>)}
              </select>
            </div>

            <div className="col-12 col-lg-3">
              <label className="form-label fw-semibold" htmlFor="f-polsek">Wilayah (Polsek)</label>
              <select
                id="f-polsek"
                className="form-select"
                value={form.polsek}
                onChange={(e) => setForm({ ...form, polsek: e.target.value })}
              >
                <option value="">Semua wilayah</option>
                {daftarPolsek.map((p) => <option key={p.id} value={p.id}>{p.nama}</option>)}
              </select>
            </div>

            <div className="col-12 col-lg-4">
              <div className="fw-semibold mb-1">Tingkat kerawanan</div>
              <div className="d-flex flex-wrap column-gap-3">
                {[
                  ['tinggi', 'Tinggi'],
                  ['sedang', 'Sedang'],
                  ['rendah', 'Rendah'],
                ].map(([z, teks]) => (
                  <div className="form-check" key={z}>
                    <input
                      className="form-check-input"
                      type="checkbox"
                      id={`z-${z}`}
                      checked={form.zona.includes(z)}
                      onChange={() => ubahZona(z)}
                    />
                    <label className="form-check-label" htmlFor={`z-${z}`}>
                      <span className={`dot dot-${z}`} /> {teks}
                    </label>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {form.zona.length === 0 && (
            <div className="text-danger small mt-2">Pilih minimal satu tingkat kerawanan.</div>
          )}

          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3">
            <span className="small text-secondary">
              Warna zona dihitung dari total semua jenis kejahatan, walaupun kamu memilih satu jenis saja.
            </span>
            <div className="d-flex gap-2">
              <button className="btn btn-outline-secondary" type="button" onClick={aturUlang}>
                Atur ulang
              </button>
              <button className="btn btn-primary" type="submit" disabled={form.zona.length === 0}>
                Terapkan filter
              </button>
            </div>
          </div>
        </div>
      </form>

      {status === 'gagal' && (
        <div className="alert alert-danger py-2" role="alert">
          Data belum bisa dimuat ({pesanGagal}). Pastikan backend sudah jalan di <code>http://localhost:3000</code>.
        </div>
      )}
      <CatatanTahun catatan={catatanTahun} tahun={terapkan.tahun} />
      {status === 'ok' && data && (
        <div className="small text-secondary mb-2">
          Menampilkan <strong>{data.features.length}</strong> wilayah · total{' '}
          <strong>{totalKasus}</strong> kasus
          {data.features.length === 0 && ' — tidak ada wilayah yang cocok dengan pilihanmu.'}
        </div>
      )}

      <div className="row g-3">
        {/* Peta */}
        <div className="col-12 col-lg-9 d-flex flex-column">
          <div className="peta-wrap">
            <MapContainer center={PUSAT_AWAL} zoom={10} scrollWheelZoom preferCanvas className="peta-area">
              <TileLayer
                key={dasar}
                attribution={PETA_DASAR[dasar].attribution}
                url={PETA_DASAR[dasar].url}
              />
              {data && (
                <GeoJSON
                  key={JSON.stringify(terapkan) + data.features.length + totalKasus}
                  ref={geoRef}
                  data={data}
                  style={gayaPoligon}
                  onEachFeature={tiapFitur}
                />
              )}
              <PasKanPeta data={data} />
              {heatAktif && heat && <LapisanHeat data={heat} radius={radiusHeat} />}
              {titikAktif && titik && titik.data.map((d) => (
                <CircleMarker
                  key={`${d.lat},${d.lng}`}
                  center={[d.lat, d.lng]}
                  radius={d.bobot > 1 ? 5 + Math.min(d.bobot, 6) : 4}
                  pathOptions={{ color: '#ffffff', weight: 1, fillColor: WARNA_TITIK, fillOpacity: 0.85 }}
                  eventHandlers={{ popupopen: () => bukaJarak(d.lat, d.lng, null), popupclose: () => setGaris(null) }}
                >
                  <Tooltip>{d.bobot === 1 ? d.rincian[0].nama_jenis : `${d.bobot} kejadian`}</Tooltip>
                  <Popup>
                    <div className="fw-bold mb-1">
                      {d.bobot === 1 ? 'Jenis kejahatan' : `${d.bobot} kejadian di sekitar titik ini`}
                    </div>
                    <ul className="mb-0 ps-3">
                      {d.rincian.map((r) => (
                        <li key={r.nama_jenis}>
                          {r.nama_jenis}{r.jumlah > 1 && ` × ${r.jumlah}`}
                        </li>
                      ))}
                    </ul>
                    <InfoJarak k={cariKantor(kantor, d.lat, d.lng, null)} />
                  </Popup>
                </CircleMarker>
              ))}
              {beritaAktif && berita && berita.features.map((f) => (
                <CircleMarker
                  key={f.properties.id_titik}
                  center={[f.geometry.coordinates[1], f.geometry.coordinates[0]]}
                  radius={9}
                  pathOptions={{ color: '#ffffff', weight: 2, fillColor: WARNA_BERITA, fillOpacity: 0.95 }}
                  eventHandlers={{
                    popupopen: () => bukaJarak(f.geometry.coordinates[1], f.geometry.coordinates[0], f.properties.id_polsek),
                    popupclose: () => setGaris(null),
                  }}
                >
                  <Tooltip>{f.properties.nama_jenis} · berita</Tooltip>
                  <Popup maxWidth={320}>
                    <PopupBerita p={f.properties} />
                    <InfoJarak k={cariKantor(kantor, f.geometry.coordinates[1], f.geometry.coordinates[0], f.properties.id_polsek)} />
                  </Popup>
                </CircleMarker>
              ))}
              {kantorAktif && kantor && kantor.features.map((f) => (
                <CircleMarker
                  key={f.properties.id_polsek}
                  center={[f.geometry.coordinates[1], f.geometry.coordinates[0]]}
                  radius={8}
                  pathOptions={{
                    color: WARNA_KANTOR, weight: 2, fillColor: '#ffffff', fillOpacity: f.properties.akurasi === 'tepat' ? 1 : 0.5,
                    dashArray: f.properties.akurasi === 'tepat' ? undefined : '3 3',
                  }}
                >
                  <Tooltip>{f.properties.nama}</Tooltip>
                  <Popup>
                    <div className="fw-bold">{f.properties.nama}</div>
                    {f.properties.alamat && <div className="small">{f.properties.alamat}</div>}
                    <div className="small text-secondary">
                      {f.properties.akurasi === 'tepat' ? 'Lokasi kantor' : 'Lokasi PERKIRAAN (titik sementara di dalam wilayah, bukan lokasi kantor asli)'}
                    </div>
                  </Popup>
                </CircleMarker>
              ))}
              {garis && <Polyline positions={garis} pathOptions={{ color: WARNA_GARIS, weight: 3, dashArray: '6 6' }} />}
              {cek?.kantor && (
                <Polyline positions={[[cek.lat, cek.lng], [cek.kantor.lat, cek.kantor.lng]]} pathOptions={{ color: WARNA_GARIS, weight: 3, dashArray: '6 6' }} />
              )}
              <KlikPeta aktif={cekAktif} onKlik={cekLokasi} />
              <TerbangKe titik={fokus} />
              {cek && (
                <CircleMarker
                  center={[cek.lat, cek.lng]}
                  radius={8}
                  pathOptions={{ color: '#ffffff', weight: 3, fillColor: WARNA_CEK, fillOpacity: 1 }}
                />
              )}
            </MapContainer>

            {status === 'memuat' && <div className="peta-memuat">Memuat peta…</div>}
            {heatStatus === 'memuat' && status !== 'memuat' && <div className="peta-memuat">Memuat heatmap…</div>}
            {titikStatus === 'memuat' && status !== 'memuat' && <div className="peta-memuat">Memuat titik…</div>}
            {beritaStatus === 'memuat' && status !== 'memuat' && <div className="peta-memuat">Memuat berita…</div>}
          </div>
        </div>

        {/* Panel samping: Kontrol Layer + Keterangan Zona */}
        <div className="col-12 col-lg-3 panel-samping d-flex flex-column gap-3">
          <div className="card">
            <div className="card-body">
              <h2>Kontrol layer</h2>

              <div className="fw-semibold small mb-1">Peta dasar</div>
              {Object.entries(PETA_DASAR).map(([k, v]) => (
                <div className="form-check" key={k}>
                  <input
                    className="form-check-input"
                    type="radio"
                    name="peta-dasar"
                    id={`dasar-${k}`}
                    checked={dasar === k}
                    onChange={() => setDasar(k)}
                  />
                  <label className="form-check-label" htmlFor={`dasar-${k}`}>{v.nama}</label>
                </div>
              ))}

              <div className="fw-semibold small mt-3 mb-1">Lapisan</div>
              <div className="form-check form-switch">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-zona"
                  checked={zonaTampil} onChange={(e) => ubahZonaTampil(e.target.checked)} />
                <label className="form-check-label" htmlFor="lap-zona">Warna zona kerawanan</label>
              </div>
              <label className="form-label small mt-2 mb-0" htmlFor="opasitas">
                Kepekatan warna zona: {opasitas}%
              </label>
              <input
                id="opasitas"
                type="range"
                className="form-range"
                min="20"
                max="100"
                step="5"
                value={opasitas}
                disabled={!zonaTampil}
                onChange={(e) => ubahOpasitas(e.target.value)}
              />

              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-heat"
                  checked={heatAktif} onChange={(e) => setHeatAktif(e.target.checked)} />
                <label className="form-check-label" htmlFor="lap-heat">Heatmap titik kejadian</label>
              </div>
              {heatAktif && (
                <div className="mt-2">
                  <div className="legenda-heat" aria-hidden="true" />
                  <div className="d-flex justify-content-between small text-secondary">
                    <span>sedikit</span>
                    <span>banyak</span>
                  </div>
                  <label className="form-label small mt-2 mb-0" htmlFor="radius-heat">
                    Radius sebaran: {radiusHeat} px
                  </label>
                  <input id="radius-heat" type="range" className="form-range" min="10" max="50" step="5"
                    value={radiusHeat} onChange={(e) => setRadiusHeat(Number(e.target.value))} />
                  <div className="small text-secondary">
                    {heatStatus === 'gagal' && <span className="text-danger">Heatmap gagal dimuat.</span>}
                    {heatStatus === 'ok' && heat && heat.total_titik === 0 && (
                      <>Belum ada titik kejadian untuk filter ini (tahun {terapkan.tahun}).</>
                    )}
                    {heatStatus === 'ok' && heat && heat.total_titik > 0 && (
                      <>
                        <strong>{heat.total_titik}</strong> titik kejadian tahun {terapkan.tahun}, dirangkum per sel
                        ±{Math.round(heat.grid_derajat * 111000)} m. Jumlahnya bisa berbeda dari rekap kasus.
                      </>
                    )}
                    {heatStatus === 'ok' && heat && heat.per_sumber && heat.per_sumber.simulasi > 0 && (
                      <div className="text-warning-emphasis mt-1">
                        Peringatan: {heat.per_sumber.simulasi} dari {heat.total_titik} titik adalah <strong>data simulasi</strong> (contoh),
                        bukan lokasi kejadian sebenarnya.
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-titik"
                  checked={titikAktif} onChange={(e) => setTitikAktif(e.target.checked)} />
                <label className="form-check-label" htmlFor="lap-titik">
                  <span className="dot" style={{ background: WARNA_TITIK }} /> Titik kejadian
                </label>
              </div>
              {titikAktif && (
                <div className="small text-secondary mt-1">
                  {titikStatus === 'memuat' && 'Memuat titik…'}
                  {titikStatus === 'gagal' && <span className="text-danger">Titik gagal dimuat.</span>}
                  {titikStatus === 'ok' && titik && titik.total_titik === 0 && (
                    <>Belum ada titik kejadian untuk filter ini (tahun {terapkan.tahun}).</>
                  )}
                  {titikStatus === 'ok' && titik && titik.total_titik > 0 && (
                    <>
                      <strong>{titik.total_titik}</strong> kejadian tahun {terapkan.tahun}. Klik titik untuk melihat
                      jenis kejahatannya. Lingkaran lebih besar berarti beberapa kejadian berdekatan. Lokasi
                      dibulatkan ke ±{Math.round(titik.grid_derajat * 111000)} m.
                    </>
                  )}
                  {titikStatus === 'ok' && titik && titik.per_sumber && titik.per_sumber.simulasi > 0 && (
                    <div className="text-warning-emphasis mt-1">
                      Peringatan: {titik.per_sumber.simulasi} dari {titik.total_titik} titik adalah <strong>data simulasi</strong> (contoh),
                      bukan lokasi kejadian sebenarnya.
                    </div>
                  )}
                </div>
              )}

              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-berita"
                  checked={beritaAktif} onChange={(e) => setBeritaAktif(e.target.checked)} />
                <label className="form-check-label" htmlFor="lap-berita">
                  <span className="dot" style={{ background: WARNA_BERITA }} /> Kejadian dengan berita
                </label>
              </div>
              {beritaAktif && (
                <div className="small text-secondary mt-1">
                  {beritaStatus === 'memuat' && 'Memuat berita…'}
                  {beritaStatus === 'gagal' && <span className="text-danger">Berita gagal dimuat.</span>}
                  {beritaStatus === 'ok' && berita && berita.total === 0 && (
                    <>Belum ada kejadian berita untuk filter ini (tahun {terapkan.tahun}).</>
                  )}
                  {beritaStatus === 'ok' && berita && berita.total > 0 && (
                    <>
                      <strong>{berita.total}</strong> kejadian berita tahun {terapkan.tahun}. Klik penanda untuk membuka
                      tautan beritanya. Posisi penanda adalah perkiraan di wilayah yang disebut berita.
                    </>
                  )}
                </div>
              )}

              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-kantor"
                  checked={kantorAktif} onChange={(e) => setKantorAktif(e.target.checked)} />
                <label className="form-check-label" htmlFor="lap-kantor">
                  <span className="dot" style={{ background: WARNA_KANTOR }} /> Kantor polisi
                </label>
              </div>
              {kantorAktif && (
                <div className="small text-secondary mt-1">
                  {kantorStatus === 'memuat' && 'Memuat kantor…'}
                  {kantorStatus === 'gagal' && <span className="text-danger">Data kantor gagal dimuat.</span>}
                  {kantorStatus === 'ok' && kantor && kantor.kantor_perkiraan > 0 && (
                    <span className="text-warning-emphasis">
                      {kantor.kantor_perkiraan} dari {kantor.kantor_total} kantor masih titik <strong>perkiraan</strong> (lingkaran putus-putus),
                      belum lokasi asli, jadi jarak yang tampil belum bermakna.
                    </span>
                  )}
                  {kantorStatus === 'ok' && kantor && kantor.kantor_perkiraan === 0 && <>Klik penanda kantor untuk detailnya.</>}
                </div>
              )}
              {(titikAktif || beritaAktif) && kantorStatus === 'ok' && (
                <div className="small text-secondary mt-1">Klik penanda kejadian untuk melihat garis dan jarak ke kantor polisi.</div>
              )}

              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" role="switch" id="lap-cek"
                  checked={cekAktif} onChange={(e) => { setCekAktif(e.target.checked); if (!e.target.checked) setCek(null); }} />
                <label className="form-check-label" htmlFor="lap-cek">
                  <span className="dot" style={{ background: WARNA_CEK }} /> Cek lokasi (klik di peta)
                </label>
              </div>
              <button type="button" className="btn btn-outline-primary btn-sm mt-2" onClick={lokasiSaya}>
                Gunakan lokasi saya
              </button>
              {gpsStatus && <div className="small text-secondary mt-1">{gpsStatus}</div>}
              {cekAktif && (
                <div className="small mt-2" aria-live="polite">
                  {!cek && <span className="text-secondary">Klik satu titik di peta untuk tahu wilayah Polsek-nya.</span>}
                  {cek && cek.memuat && <span className="text-secondary">Memeriksa…</span>}
                  {cek && cek.galat && <span className="text-danger">{cek.galat}</span>}
                  {cek && cek.hasil && (
                    <>
                      <div className="text-secondary">{cek.lat.toFixed(5)}, {cek.lng.toFixed(5)}</div>
                      {cek.hasil.polsek ? (
                        <>
                          <div>
                            {cek.hasil.di_dalam_wilayah ? 'Wilayah ' : 'Di luar batas wilayah. Terdekat: '}
                            <strong>Polsek {cek.hasil.polsek.nama_polsek}</strong>
                            {!cek.hasil.di_dalam_wilayah && ` (± ${(cek.hasil.polsek.jarak_meter / 1000).toFixed(1)} km)`}
                          </div>
                          <div>
                            <span className={`dot dot-${cek.hasil.polsek.kategori_zona}`} /> Zona {LABEL[cek.hasil.polsek.kategori_zona]} ·{' '}
                            {cek.hasil.polsek.total_kasus} kasus ({cek.hasil.tahun})
                          </div>
                        </>
                      ) : (
                        <div>Belum ada poligon wilayah yang tersimpan.</div>
                      )}
                      {cek.kantor && (
                        <div>
                          Kantor terdekat: <strong>{cek.kantor.nama}</strong> ± {teksJarak(cek.kantor.jarak_meter)}
                          {cek.kantor.akurasi === 'perkiraan' && <span className="text-secondary"> (lokasi kantor masih perkiraan)</span>}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-body">
              <h2>Unduh rekap</h2>
              <p className="small text-secondary mb-2">
                Tabel Polsek × jenis kejahatan, tahun {terapkan.tahun || '…'}, mengikuti filter jenis dan wilayah di atas.
              </p>
              <div className="d-flex gap-2">
                <button type="button" className="btn btn-outline-secondary btn-sm" disabled={!!sedangUnduh || !terapkan.tahun}
                  onClick={() => unduhRekap('csv')}>
                  {sedangUnduh === 'csv' ? 'Mengunduh…' : 'CSV'}
                </button>
                <button type="button" className="btn btn-outline-secondary btn-sm" disabled={!!sedangUnduh || !terapkan.tahun}
                  onClick={() => unduhRekap('xlsx')}>
                  {sedangUnduh === 'xlsx' ? 'Mengunduh…' : 'Excel (XLSX)'}
                </button>
              </div>
              {galatUnduh && <div className="small text-danger mt-2">{galatUnduh}</div>}
            </div>
          </div>

          <div className="card" aria-label="Keterangan zona kerawanan">
            <div className="card-body">
              <h2>Keterangan zona</h2>
              {[
                ['tinggi', 'Tinggi', '60 kasus atau lebih'],
                ['sedang', 'Sedang', '30 sampai 59 kasus'],
                ['rendah', 'Rendah', 'di bawah 30 kasus'],
              ].map(([z, nama, ket]) => (
                <div className="baris-zona" key={z}>
                  <span>
                    <span className={`dot dot-${z}`} /> <strong>{nama}</strong>
                    <span className="d-block small text-secondary ms-4">{ket}</span>
                  </span>
                  <span className="fw-semibold">{hitungZona[z]} wilayah</span>
                </div>
              ))}
              <div className="small text-secondary mt-2">
                Total {totalKasus} kasus di {data ? data.features.length : 0} wilayah.
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="small text-secondary mt-2">
        Sumber data: rekap kriminalitas (27 Polsek). Batas wilayah mengikuti batas kecamatan (GADM).
      </div>
    </>
  );
}
// Klien API tunggal. Semua halaman memanggil API lewat file ini.
// Alamat dasar: mock server ATAU backend asli (sama: http://localhost:3000/api).
// Ganti lewat file .env (VITE_API_URL) kalau perlu.
// Kontrak endpoint: docs/api-contract.md

const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';

async function request(path, { params, method = 'GET', body, form, token } = {}) {
  const url = new URL(BASE + path);
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
    });
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      // form = FormData (unggah berkas); browser mengatur Content-Type sendiri
      body: form ? form : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Tidak bisa terhubung ke server. Pastikan backend (atau mock server) sudah jalan.');
  }

  // Rapikan penulisan nama wilayah di satu tempat, berlaku untuk semua halaman.
  const teks = await res.text();
  let data = null;
  try {
    data = JSON.parse(
      teks
        .replace(/Bale\s?Endah/gi, 'Baleendah')
        .replace(/Bojong\s?Soang/gi, 'Bojongsoang')
        .replace(/Dayeuh\s?Kolot/gi, 'Dayeuhkolot')
    );
  } catch {
    data = null; // mis. respons 204 (tanpa isi)
  }
  if (!res.ok) {
    // Token kedaluwarsa/ditolak: beri tahu aplikasi supaya otomatis keluar.
    if (res.status === 401 && token) window.dispatchEvent(new Event('sesi-habis'));
    // Format error API: { error: { kode, pesan, detail } }
    const err = new Error(data?.error?.pesan || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    err.kode = data?.error?.kode;
    err.detail = data?.error?.detail || [];
    err.tunggu = Number(res.headers.get('Retry-After')) || null; // detik, untuk 429 (terlalu banyak percobaan login)
    throw err;
  }
  return data;
}

// Unduh berkas dari API (mis. /export). Mengembalikan nama berkas yang disimpan.
// Galat dari server (JSON) dilempar sebagai Error biasa, sama seperti request().
async function unduh(path, params, namaCadangan) {
  const url = new URL(BASE + path);
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  });
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('Tidak bisa terhubung ke server. Pastikan backend (atau mock server) sudah jalan.');
  }
  if (!res.ok) {
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* bukan JSON */
    }
    const err = new Error(data?.error?.pesan || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    err.detail = data?.error?.detail || [];
    throw err;
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const nama = (cd.match(/filename="?([^";]+)"?/) || [])[1] || namaCadangan;
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = nama;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
  return nama;
}

export const api = {
  // Publik
  polsek: (params) => request('/polsek', { params }), // GeoJSON peta utama
  polsekDetail: (id, params) => request(`/polsek/${id}`, { params }),
  jenis: () => request('/jenis'),
  tahun: () => request('/tahun'),
  kasus: (params) => request('/kasus', { params }),
  statistik: (params) => request('/statistik', { params }),
  tren: (params) => request('/statistik/tren', { params }),
  // Heatmap: titik kejadian dirangkum per sel grid -> { grid_derajat, total_titik, maks_bobot, data: [{ lat, lng, bobot }] }
  heatmap: (params) => request('/heatmap', { params }),
  // Titik kejadian + rincian jenis kejahatan per sel grid
  // -> { grid_derajat, total_titik, data: [{ lat, lng, bobot, rincian: [{ nama_jenis, jumlah }] }] }
  titikSebaran: (params) => request('/titik/sebaran', { params }), // { tahun?, jenis?, polsek?, grid? }
  // Kejadian yang dilengkapi berita (GeoJSON Point; properties.berita = [{ judul, sumber, url, tanggal_terbit, ringkasan }])
  beritaKejadian: (params) => request('/berita-kejadian', { params }), // { tahun?, jenis?, polsek?, limit? }
  // Query spasial: titik koordinat -> Polsek mana / Polsek terdekat
  spasialTitik: (params) => request('/spasial/titik', { params }), // { lat, lng, tahun? }
  spasialTerdekat: (params) => request('/spasial/terdekat', { params }), // { lat, lng, limit?, radius_m?, tahun? }
  // Kantor Polsek (titik). GeoJSON Point; properties.akurasi: 'tepat' | 'perkiraan' (titik sementara, belum lokasi asli)
  kantor: () => request('/kantor'),
  kantorTerdekat: (params) => request('/kantor/terdekat', { params }), // { lat, lng, limit? } -> { data: [{ nama, jarak_meter, akurasi, lat, lng }] }
  // Jarak titik kejadian -> kantor Polsek-nya (garis lurus, meter), dirangkum per Polsek. Filter sama dengan /heatmap.
  kantorJarakRingkasan: (params) => request('/kantor/jarak/ringkasan', { params }),
  // Ekspor rekap per Polsek x jenis. format: 'csv' | 'xlsx'. params: { tahun?, jenis?, polsek? }
  unduhRekap: (format, params) => unduh('/export', { ...params, format }, `rekap.${format}`),

  // Login (akun hanya dibuat admin lewat halaman Kelola Admin, tidak ada pendaftaran umum)
  login: (username, password) =>
    request('/auth/login', { method: 'POST', body: { username, password } }),
  me: (token) => request('/auth/me', { token }),
  ubahPassword: (token, password_lama, password_baru) =>
    request('/auth/ubah-password', { method: 'POST', body: { password_lama, password_baru }, token }),

  // Admin / operator (butuh token)
  tambahKasus: (token, body) => request('/kasus', { method: 'POST', body, token }),
  // body: salah satu atau lebih dari { id_polsek, id_jenis, tahun, jumlah }
  ubahKasus: (token, id, body) => request(`/kasus/${id}`, { method: 'PUT', body, token }),
  hapusKasus: (token, id) => request(`/kasus/${id}`, { method: 'DELETE', token }), // khusus admin
  // Titik kejadian (lat/lng per kejadian, untuk heatmap)
  titik: (token, params) => request('/titik', { params, token }), // daftar titik persis (login)
  tambahTitik: (token, body) => request('/titik', { method: 'POST', body, token }), // { lat, lng, id_jenis, tanggal, id_polsek? }
  ubahTitik: (token, id, body) => request(`/titik/${id}`, { method: 'PUT', body, token }), // semua field boleh
  hapusTitik: (token, id) => request(`/titik/${id}`, { method: 'DELETE', token }), // khusus admin
  kantorJarak: (token, params) => request('/kantor/jarak', { params, token }), // jarak tiap titik persis ke kantornya (login)
  ubahKantor: (token, idPolsek, body) => request(`/kantor/${idPolsek}`, { method: 'PUT', body, token }), // admin: { lat, lng, nama?, alamat? }
  imporTitik: (token, form) => request('/titik/import', { method: 'POST', form, token }), // form: file, dry_run
  imporCsv: (token, form) => request('/import/csv', { method: 'POST', form, token }),
  // Berita yang melengkapi titik kejadian
  daftarBerita: (token, idTitik) => request(`/titik/${idTitik}/berita`, { token }),
  tambahBerita: (token, idTitik, body) => request(`/titik/${idTitik}/berita`, { method: 'POST', body, token }), // { judul, sumber, url, tanggal_terbit?, ringkasan? }
  ubahBerita: (token, id, body) => request(`/berita/${id}`, { method: 'PUT', body, token }),
  hapusBerita: (token, id) => request(`/berita/${id}`, { method: 'DELETE', token }), // khusus admin

  // Kelola akun (khusus admin)
  pengguna: (token) => request('/pengguna', { token }),
  tambahPengguna: (token, body) => request('/pengguna', { method: 'POST', body, token }), // { username, password, peran }
  ubahPengguna: (token, id, body) => request(`/pengguna/${id}`, { method: 'PUT', body, token }), // { peran?, password? }
  hapusPengguna: (token, id) => request(`/pengguna/${id}`, { method: 'DELETE', token }),

  // Master data & poligon (khusus admin)
  tambahPolsek: (token, body) => request('/polsek', { method: 'POST', body, token }), // { nama_polsek, nama_wilayah_resmi? }
  ubahPolsek: (token, id, body) => request(`/polsek/${id}`, { method: 'PUT', body, token }),
  hapusPolsek: (token, id) => request(`/polsek/${id}`, { method: 'DELETE', token }),
  unggahGeojson: (token, form) => request('/polsek/geojson', { method: 'POST', form, token }), // form: file, dry_run
  tambahJenis: (token, body) => request('/jenis', { method: 'POST', body, token }), // { kode_jenis, nama_jenis }
  ubahJenis: (token, id, body) => request(`/jenis/${id}`, { method: 'PUT', body, token }),
  hapusJenis: (token, id) => request(`/jenis/${id}`, { method: 'DELETE', token }),

  // Catatan per tahun, mis. "data simulasi" (khusus admin). Dibaca publik lewat api.tahun().catatan
  aturCatatanTahun: (token, tahun, catatan) => request(`/tahun/${tahun}/catatan`, { method: 'PUT', body: { catatan }, token }),
  hapusCatatanTahun: (token, tahun) => request(`/tahun/${tahun}/catatan`, { method: 'DELETE', token }),

  // Riwayat perubahan (khusus admin)
  audit: (token, params) => request('/audit', { params, token }),
};
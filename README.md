# Seiton-Social Media — 1-Pintu Multi-Agent Social Media Orchestrator

Aplikasi orkestrasi & manajemen promosi sosial media berbasis **state machine DAG** dan **6 agen spesialis (Meta Muse AI)** untuk **10 akun lintas 5 platform** (`tiktok`, `threads`, `x`, `instagram`, `facebook`) dengan fokus promosi **Seiton.id (digitalisasi UMKM & paket aplikasi premium resmi)**.

## Fitur Utama
- **Dual-Layer Login System:**
  - Portal Operator (`admin@seiton.id` / `seiton2026` atau 1-klik **Masuk Instan**)
  - Account Vault & Session Wizard (verifikasi sesi 1-klik, import cookie terenkripsi **AES-256-GCM**, serta pemulihan checkpoint **CAPTCHA/2FA**)
- **Alur Kerja Terpandu 4 Langkah:**
  1. **Akun & Login** — Status 10 akun terisolasi (`userDataDir` + proxy terenkripsi per akun)
  2. **Buat Kampanye 1-Pintu** — 4 preset siap pakai Seiton.id + Pre-Flight Check + mode hemat resource (`Ringan SVG/Edge` vs `Browser Penuh Playwright + FFmpeg`)
  3. **Proses AI & Browser (SSE)** — Monitor real-time 6 tahap pratinjau (`RESEARCH` → `STRATEGY` → `COPY` → `MEDIA` → `QA` → `PUBLISH` khusus pratinjau)
  4. **Hasil & Analitik** — Pratinjau copy (1-klik salin), visual PNG/MP4/SVG, hash SHA-256 unik, skor anti-duplikat `< 0.60`, tangkapan pratinjau tanpa metrik simulasi
- **Pengaman Otomatis:** Mode pratinjau wajib `DRY_RUN=true`, maksimal 2x retry QA Gate, batas biaya token, deteksi CAPTCHA → `CHALLENGE_PAUSED`, serta Global Kill Switch (**PAUSE ALL CAMPAIGNS**) `< 2000ms`.

## Batas publikasi dan data historis

- Kelima adapter saat ini hanya menghasilkan pratinjau. Permintaan baru dengan
  `dryRun: false` ditolak (HTTP 409), termasuk di Edge. Antrean lama yang meminta
  publikasi langsung gagal sebelum memanggil model atau platform. Mengatur
  `DRY_RUN=false` atau koneksi browser live tidak membuka publikasi.
- `COMPLETED` berarti pratinjau selesai. Tahap `PUBLISH` menyimpan bukti
  `DRY_RUN_OK` tanpa URL publik. Pratinjau tidak menaikkan jumlah posting,
  tidak mengubah limit akun (termasuk `dailyQuotaOverride` lama), dan tidak
  membuat insight atau memperbarui memori performa. Pengaturan penyedia AI
  dan biaya pembuatan konten tetap terpisah dari kuota posting.
- Versi lama mengarang URL dan metrik. Dashboard menandai publikasi lama
  `UNVERIFIED` dan tidak menyajikan insight lama atau memakainya sebagai masukan
  riset. Data lama dan penghitung akun tidak direset atau dihapus otomatis.
  Rekonsiliasi manual terhadap riwayat platform diperlukan sebelum koreksi data.
- Sebelum mengaktifkan publikasi per platform, wajib ada persetujuan eksplisit
  dan pemeriksaan ulang akun, QA, anggaran serta kill switch; bukti sukses
  dari platform dengan ID posting yang cocok untuk akun dan kampanye; serta
  penanganan idempoten atas timeout/duplikasi. Hanya konfirmasi unik yang
  boleh menaikkan kuota sekali. Metrik harus berasal dari observasi posting
  terverifikasi, bukan angka dari model. Uji semua kondisi dengan fixture
  dan lingkungan uji resmi sebelum mempertimbangkan rilis langsung.

## Menjalankan Lokal (Zero-Infra)
```bash
cp .env.example .env
pnpm install
pnpm dev
```
Buka `http://localhost:3000`.

## Verifikasi Lengkap

Tes memakai basis data sementara, penyedia model tiruan, dan kunci AES acak
32 byte yang dibuat khusus untuk setiap sesi pengujian. Tidak perlu menyalin
kunci produksi atau membaca berkas .env untuk menjalankan tes. Jalur browser
memerlukan Chromium Playwright dan FFmpeg.

```bash
pnpm verify
pnpm build
```

## Deploy Gratis ke Cloudflare Workers (Tanpa Beban Device Lokal)
```bash
pnpm cf:deploy
```

import type { DocumentType } from "@mbs/api-contract";

// Drawn here rather than photographed. A real example would be a real family's
// document, and the point is only to show which sheet of paper we mean.
const sheet = (title: string, rows: [string, string][], tint: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="500" font-family="system-ui,sans-serif">
      <rect width="720" height="500" fill="#fdfdfb"/>
      <rect width="720" height="78" fill="${tint}"/>
      <text x="32" y="36" font-size="19" font-weight="700" fill="#ffffff">${title}</text>
      <text x="32" y="60" font-size="13" fill="#ffffff" opacity="0.85">CONTOH — BUKAN DOKUMEN ASLI</text>
      ${rows
        .map(
          ([key, value], index) =>
            `<text x="32" y="${128 + index * 44}" font-size="13" fill="#6b7280">${key}</text>
             <text x="260" y="${128 + index * 44}" font-size="15" fill="#111827">${value}</text>
             <line x1="32" y1="${140 + index * 44}" x2="688" y2="${140 + index * 44}" stroke="#e5e7eb"/>`,
        )
        .join("")}
      <rect x="520" y="372" width="168" height="96" fill="none" stroke="#d1d5db" stroke-dasharray="5 4"/>
      <text x="604" y="426" font-size="12" fill="#9ca3af" text-anchor="middle">tanda tangan</text>
    </svg>`,
  )}`;

export const DOCUMENT_EXAMPLES: Record<DocumentType, string> = {
  KARTU_KELUARGA: sheet(
    "KARTU KELUARGA",
    [
      ["Nomor", "6472 0000 0000 0000"],
      ["Kepala keluarga", "Budi Hartono (contoh)"],
      ["Alamat", "Jl. Melati No. 10, Samarinda"],
      ["Anggota", "4 orang"],
      ["NIK anak", "6472 0100 0000 0000"],
      ["Diterbitkan", "14 Maret 2019"],
    ],
    "#0f766e",
  ),
  AKTA_KELAHIRAN: sheet(
    "KUTIPAN AKTA KELAHIRAN",
    [
      ["Nomor akta", "AL-0000/2013"],
      ["Nama", "Nadia Syarifah Putri (contoh)"],
      ["Tempat lahir", "Samarinda"],
      ["Tanggal lahir", "7 Juli 2013"],
      ["Nama ibu", "Siti Rahmawati (contoh)"],
      ["Nama ayah", "Budi Hartono (contoh)"],
    ],
    "#1d4ed8",
  ),
  KARTU_IDENTITAS_ANAK: sheet(
    "KARTU IDENTITAS ANAK",
    [
      ["NIK", "6472 0100 0000 0000"],
      ["Nama", "Nadia Syarifah Putri (contoh)"],
      ["Berlaku sampai", "7 Juli 2030"],
    ],
    "#7c3aed",
  ),
  IJAZAH: sheet(
    "IJAZAH SEKOLAH DASAR",
    [
      ["Nomor", "DN-00/0000000 (contoh)"],
      ["Nama", "Nadia Syarifah Putri (contoh)"],
      ["Sekolah", "SD Negeri 005 Samarinda Ulu"],
      ["Lulus", "Juni 2026"],
    ],
    "#b45309",
  ),
};

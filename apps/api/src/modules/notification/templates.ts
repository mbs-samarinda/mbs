import { SCHOOLS, SIGN_IN_CODE_TEMPLATE, type SchoolKey } from "@mbs/school-config";
import { formatDayOfWeek, formatTime } from "@mbs/school-config/format";

import type { NotificationKey } from "../application/stages.ts";

export type EventTemplateKey = NotificationKey;
export type TemplateKey = EventTemplateKey | typeof SIGN_IN_CODE_TEMPLATE;

export type EventMailInput = {
  childName: string;
  schoolKey: SchoolKey;
  registrationNumber: string;
  reason: string | null;
  appUrl: string;
  interview: InterviewMail | null;
  /** The school's words for a result or an enrollment, set only on those. */
  schoolMessage: string | null;
};

export type InterviewMail = {
  startsAt: string;
  mode: "OFFLINE" | "ONLINE";
  place: string | null;
  link: string | null;
  message: string | null;
};

export type SignInCodeInput = { code: string; minutes: number };

type TemplateInput<K extends TemplateKey> = K extends typeof SIGN_IN_CODE_TEMPLATE
  ? SignInCodeInput
  : EventMailInput;

export type RenderedEmail = { subject: string; text: string; html: string };

type Template<I> = { version: number; render: (input: I) => RenderedEmail };

type EventCopy = { subject: string; happened: string; details?: string[]; next: string };

function eventTemplate(version: number, copy: (input: EventMailInput) => EventCopy) {
  return {
    version,
    render: (input: EventMailInput) => {
      const { subject, happened, details = [], next } = copy(input);
      const school = schoolName(input.schoolKey);
      return layout({
        subject: `${subject} (${input.registrationNumber})`,
        greeting: `Halo, orang tua/wali ${input.childName}.`,
        paragraphs: [
          happened,
          ...details,
          ...(input.reason ? [`Catatan dari panitia: ${input.reason}`] : []),
          next,
          `Nomor pendaftaran: ${input.registrationNumber}`,
        ],
        action: { label: "Buka halaman pendaftaran", url: input.appUrl },
        signature: `Panitia PPDB ${school}`,
      });
    },
  } satisfies Template<EventMailInput>;
}

export const TEMPLATES: { [K in TemplateKey]: Template<TemplateInput<K>> } = {
  "application-submitted": eventTemplate(3, ({ childName, schoolKey }) => ({
    subject: `Pendaftaran ${childName} sudah kami terima`,
    happened: `Pendaftaran ${childName} di ${schoolName(schoolKey)} sudah kami terima.`,
    next: "Kamu bisa melihat langkah berikutnya di halaman status pendaftaran.",
  })),
  "payment-received": eventTemplate(1, ({ childName }) => ({
    subject: "Bukti transfer sudah kami terima",
    happened: `Bukti transfer untuk ${childName} sudah kami terima.`,
    next: "Panitia akan memeriksanya. Kamu tidak perlu melakukan apa-apa dulu. Kami kabari lagi lewat email.",
  })),
  "payment-approved": eventTemplate(1, ({ childName }) => ({
    subject: "Pembayaran sudah dikonfirmasi",
    happened: `Pembayaran biaya pendaftaran ${childName} sudah dikonfirmasi panitia.`,
    next: "Sekarang kamu bisa mengunggah dokumen yang diminta dan memilih cara wawancara.",
  })),
  "payment-rejected": eventTemplate(1, ({ childName }) => ({
    subject: "Bukti transfer perlu diunggah ulang",
    happened: `Bukti transfer untuk ${childName} belum bisa dikonfirmasi panitia.`,
    next: "Kamu perlu mengunggah ulang bukti transfer sesuai catatan di atas.",
  })),
  "documents-received": eventTemplate(1, ({ childName }) => ({
    subject: "Dokumen sudah kami terima",
    happened: `Dokumen ${childName} sudah kami terima.`,
    next: "Panitia akan memeriksanya. Kamu tidak perlu melakukan apa-apa dulu. Kami kabari lagi lewat email.",
  })),
  "documents-need-fix": eventTemplate(1, ({ childName }) => ({
    subject: "Ada dokumen yang perlu diperbaiki",
    happened: `Ada dokumen ${childName} yang perlu diperbaiki.`,
    next: "Kamu cukup mengunggah ulang dokumen yang diminta. Dokumen lain tidak perlu diunggah lagi.",
  })),
  "documents-verified": eventTemplate(1, ({ childName }) => ({
    subject: "Dokumen sudah lengkap",
    happened: `Dokumen ${childName} sudah diperiksa dan lengkap.`,
    next: "Panitia sedang menyeleksi pendaftaran. Kamu tidak perlu melakukan apa-apa dulu. Kami kabari hasilnya lewat email.",
  })),
  // Version 2: the mode is chosen with the documents and fixed once they are
  // sent, so the promise that it could still be changed was never true.
  "advanced-to-interview": eventTemplate(2, ({ childName }) => ({
    subject: "Lanjut ke tahap wawancara",
    happened: `${childName} lanjut ke tahap wawancara.`,
    next: "Panitia akan menyusun jadwalnya dan mengabari kamu lewat email.",
  })),
  "stopped-at-screening": eventTemplate(1, ({ childName, schoolKey }) => ({
    subject: "Hasil seleksi pendaftaran",
    happened: `Mohon maaf, pendaftaran ${childName} tidak lanjut ke tahap wawancara.`,
    next: `Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  })),
  // Version 2: the time, the place or link and the calendar file are in the
  // email itself, not only on the page.
  "interview-scheduled": eventTemplate(2, ({ childName, interview }) => ({
    subject: "Jadwal wawancara sudah dibuat",
    happened: `Jadwal wawancara ${childName} sudah dibuat.`,
    details: interviewLines(interview),
    next: "Buka berkas kalender di lampiran untuk menyimpan jadwalnya. Kalau kamu berhalangan, hubungi panitia sebelum harinya.",
  })),
  "interview-rescheduled": eventTemplate(2, ({ childName, interview }) => ({
    subject: "Jadwal wawancara berubah",
    happened: `Jadwal wawancara ${childName} berubah. Ini jadwal yang baru.`,
    details: interviewLines(interview),
    next: "Buka berkas kalender di lampiran supaya jadwal di kalender kamu ikut pindah. Kalau kamu berhalangan, hubungi panitia sebelum harinya.",
  })),
  "interview-attended": eventTemplate(1, ({ childName }) => ({
    subject: "Wawancara sudah selesai",
    happened: `Wawancara ${childName} sudah selesai.`,
    next: "Panitia sedang menyusun hasilnya. Kamu tidak perlu melakukan apa-apa dulu. Kami kabari hasilnya lewat email.",
  })),
  "interview-missed": eventTemplate(1, ({ childName }) => ({
    subject: "Wawancara akan dijadwalkan ulang",
    happened: `${childName} tercatat tidak hadir di wawancara.`,
    next: "Panitia akan membuat jadwal baru dan mengabari kamu lewat email.",
  })),
  // Version 4: registrasi ulang exists, so the email says what it asks for.
  "result-accepted": eventTemplate(4, ({ childName, schoolKey, schoolMessage }) => ({
    subject: `Selamat, ${childName} diterima`,
    happened: `Selamat, ${childName} diterima di ${schoolName(schoolKey)}.`,
    details: [
      ...messageLines(schoolKey, schoolMessage),
      "Langkah berikutnya adalah daftar ulang. Ada tiga bagian: bayar biaya daftar ulang, unggah dokumen daftar ulang, dan setujui ketentuan sekolah.",
    ],
    next: "Kamu bisa mengerjakan ketiganya di halaman status pendaftaran, dengan urutan mana saja.",
  })),
  "result-not-accepted": eventTemplate(2, ({ childName, schoolKey, schoolMessage }) => ({
    subject: "Hasil pendaftaran",
    happened: `Mohon maaf, ${childName} tidak diterima di ${schoolName(schoolKey)}.`,
    details: messageLines(schoolKey, schoolMessage),
    next: `Terima kasih sudah mendaftar. Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  })),
  "reregistration-payment-received": eventTemplate(1, ({ childName }) => ({
    subject: "Bukti transfer daftar ulang sudah kami terima",
    happened: `Bukti transfer biaya daftar ulang ${childName} sudah kami terima.`,
    next: "Panitia akan memeriksanya. Sementara itu, kamu bisa mengerjakan bagian daftar ulang yang lain.",
  })),
  "reregistration-payment-approved": eventTemplate(1, ({ childName }) => ({
    subject: "Biaya daftar ulang sudah dikonfirmasi",
    happened: `Biaya daftar ulang ${childName} sudah dikonfirmasi panitia.`,
    next: "Bagian daftar ulang yang lain bisa kamu lihat di halaman status pendaftaran.",
  })),
  "reregistration-payment-rejected": eventTemplate(1, ({ childName }) => ({
    subject: "Bukti transfer daftar ulang perlu diunggah ulang",
    happened: `Bukti transfer biaya daftar ulang ${childName} belum bisa dikonfirmasi panitia.`,
    next: "Kamu perlu mengunggah ulang bukti transfer sesuai catatan di atas.",
  })),
  // Version 3: a registrasi ulang part is checked on its own, and this one is
  // only the documents.
  "reregistration-received": eventTemplate(3, ({ childName }) => ({
    subject: "Dokumen daftar ulang sudah kami terima",
    happened: `Dokumen daftar ulang ${childName} sudah kami terima.`,
    next: "Panitia akan memeriksanya. Sementara itu, kamu bisa mengerjakan bagian daftar ulang yang lain.",
  })),
  "reregistration-needs-fix": eventTemplate(3, ({ childName }) => ({
    subject: "Ada dokumen daftar ulang yang perlu diperbaiki",
    happened: `Ada dokumen daftar ulang ${childName} yang perlu diperbaiki.`,
    next: "Kamu cukup mengunggah ulang dokumen yang diminta. Dokumen lain tidak perlu diunggah lagi.",
  })),
  "reregistration-documents-verified": eventTemplate(1, ({ childName }) => ({
    subject: "Dokumen daftar ulang sudah lengkap",
    happened: `Dokumen daftar ulang ${childName} sudah diperiksa dan lengkap.`,
    next: "Bagian daftar ulang yang lain bisa kamu lihat di halaman status pendaftaran.",
  })),
  "agreement-accepted": eventTemplate(1, ({ childName, schoolKey }) => ({
    subject: "Ketentuan sekolah sudah kamu setujui",
    happened: `Kamu sudah menyetujui ketentuan ${schoolName(schoolKey)} untuk ${childName}.`,
    next: "Isi ketentuan yang kamu setujui tetap bisa dibaca di halaman status pendaftaran.",
  })),
  // Version 2: it carries the school's own welcome, set on the Periode screen.
  enrolled: eventTemplate(2, ({ childName, schoolKey, schoolMessage }) => ({
    subject: `${childName} sudah resmi jadi siswa`,
    happened: `Selamat, ${childName} sudah resmi jadi siswa ${schoolName(schoolKey)}.`,
    details: messageLines(schoolKey, schoolMessage),
    next: `Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  })),
  withdrawn: eventTemplate(1, ({ childName, schoolKey }) => ({
    subject: "Pendaftaran dibatalkan",
    happened: `Pendaftaran ${childName} di ${schoolName(schoolKey)} sudah dibatalkan.`,
    next: `Kalau kamu tidak merasa membatalkannya, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  })),
  [SIGN_IN_CODE_TEMPLATE]: {
    version: 1,
    render: ({ code, minutes }) =>
      layout({
        subject: `Kode masuk PPDB MBSS: ${code}`,
        greeting: "Halo,",
        paragraphs: [
          `Kode masuk kamu: ${code}`,
          `Kode ini berlaku ${minutes} menit. Jangan berikan kode ini kepada siapa pun, termasuk panitia.`,
          "Kalau kamu tidak meminta kode ini, abaikan email ini. Akun kamu tetap aman.",
        ],
        action: null,
        signature: "Panitia PPDB MBSS",
      }),
  },
};

function interviewLines(interview: InterviewMail | null) {
  if (!interview) return [];
  const online = interview.mode === "ONLINE";
  return [
    `Hari: ${formatDayOfWeek(interview.startsAt)}`,
    `Jam: ${formatTime(interview.startsAt)}`,
    `Cara: ${online ? "daring, lewat video call" : "datang ke sekolah"}`,
    online ? `Tautan: ${interview.link}` : `Tempat: ${interview.place}`,
    ...(interview.message ? [interview.message] : []),
  ];
}

function messageLines(schoolKey: SchoolKey, message: string | null) {
  if (!message) return [];
  const lines = message.split("\n").map((line) => line.trim());
  return [`Pesan dari ${schoolName(schoolKey)}:`, ...lines.filter(Boolean)];
}

function schoolName(key: SchoolKey) {
  return SCHOOLS.find((school) => school.key === key)!.name;
}

const PRIMARY = "#126e84";
const MUTED = "#525252";

/** Inline styles only, because mail clients drop style sheets. */
function layout(mail: {
  subject: string;
  greeting: string;
  paragraphs: string[];
  action: { label: string; url: string } | null;
  signature: string;
}): RenderedEmail {
  const text = [
    mail.greeting,
    ...mail.paragraphs,
    ...(mail.action ? [`${mail.action.label}: ${mail.action.url}`] : []),
    mail.signature,
  ].join("\n\n");

  const paragraph = (value: string) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:24px;">${escape(value)}</p>`;
  const html = [
    `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(mail.subject)}</title></head>`,
    `<body style="margin:0;padding:24px 16px;background:#ffffff;color:#171717;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;">`,
    `<div style="max-width:480px;margin:0 auto;">`,
    paragraph(mail.greeting),
    ...mail.paragraphs.map(paragraph),
    mail.action
      ? `<p style="margin:24px 0;"><a href="${escape(mail.action.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:${PRIMARY};color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;">${escape(mail.action.label)}</a></p>`
      : "",
    `<p style="margin:24px 0 0;font-size:14px;line-height:20px;color:${MUTED};">${escape(mail.signature)}</p>`,
    `</div></body></html>`,
  ].join("");

  return { subject: mail.subject, text, html };
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

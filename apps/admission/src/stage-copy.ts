import { serverNow } from "@mbs/api-client/http";
import {
  REREGISTRATION_PARTS,
  type ActorType,
  type FamilyApplication,
  type FamilyApplicationSummary,
  type FamilyCommand,
  type FamilyStage,
  type PartState,
  type PartStates,
  type ReregistrationPart,
} from "@mbs/api-contract";
import type { Milestone } from "@mbs/school-config";
import { formatDateTime } from "@mbs/school-config/format";

import { formatFee, formatList, schoolName } from "./format.ts";

export const TURNS = {
  FAMILY: "Giliran kamu",
  COMMITTEE: "Giliran panitia",
  SCHOOL: "Giliran sekolah",
  NOBODY: "Selesai",
} as const;

export const MILESTONE_LABELS: Record<Milestone, string> = {
  REGISTRATION: "Pendaftaran",
  PAYMENT: "Pembayaran",
  DOCUMENTS: "Dokumen",
  SCREENING: "Seleksi berkas",
  INTERVIEW: "Wawancara",
  ANNOUNCEMENT: "Pengumuman",
  REREGISTRATION: "Daftar ulang",
};

type StageCopy = {
  turn: keyof typeof TURNS;
  title: string;
  /** Where it is on the road, or null at the end of it. */
  at: Milestone | null;
  next: (application: FamilyApplication) => string;
};

const WAIT = "Kamu tidak perlu melakukan apa-apa dulu. Kami kabari lewat email.";

/** What each stage says to the family. Where a step is not built yet, it says so. */
export const STAGE_COPY: Record<FamilyStage, StageCopy> = {
  PAYMENT_DUE: {
    turn: "FAMILY",
    title: "Bayar biaya pendaftaran",
    at: "PAYMENT",
    next: (application) => {
      // A school that charges nothing skips this stage, but an application
      // registered before its fee was set to zero can still be sitting here.
      if (application.registrationFee === 0) {
        return "Tidak ada biaya pendaftaran di sekolah ini. Hubungi panitia untuk melanjutkan.";
      }
      return sentBack(application, "REJECT_PAYMENT")
        ? "Bukti transfer kamu belum bisa dikonfirmasi. Baca catatan panitia, lalu unggah bukti lagi."
        : `Biaya pendaftaran ${formatFee(application.registrationFee)}. Transfer ke rekening sekolah, lalu unggah buktinya.`;
    },
  },
  PAYMENT_REVIEW: {
    turn: "COMMITTEE",
    title: "Panitia memeriksa bukti transfer",
    at: "PAYMENT",
    next: () => WAIT,
  },
  DOCUMENTS_DUE: {
    turn: "FAMILY",
    title: "Unggah dokumen",
    at: "DOCUMENTS",
    next: (application) =>
      sentBack(application, "REQUEST_DOCUMENT_FIX")
        ? "Ada dokumen yang perlu diperbaiki. Buka halaman dokumen, baca catatan panitia, lalu unggah ulang."
        : documentsToPrepare(application.documents),
  },
  DOCUMENTS_REVIEW: {
    turn: "COMMITTEE",
    title: "Panitia memeriksa dokumen",
    at: "DOCUMENTS",
    next: () => WAIT,
  },
  SCREENING: {
    turn: "COMMITTEE",
    title: "Panitia menyeleksi berkas",
    at: "SCREENING",
    next: () => WAIT,
  },
  INTERVIEW_PENDING: {
    turn: "COMMITTEE",
    title: "Menunggu jadwal wawancara",
    at: "INTERVIEW",
    next: () => "Panitia sedang menyusun jadwalnya. Kami kabari lewat email.",
  },
  INTERVIEW_SCHEDULED: {
    turn: "FAMILY",
    title: "Wawancara sudah dijadwalkan",
    at: "INTERVIEW",
    next: () => "Catat waktunya. Kalau kamu berhalangan, hubungi panitia sebelum harinya.",
  },
  INTERVIEWED: {
    turn: "COMMITTEE",
    title: "Menunggu pengumuman",
    at: "ANNOUNCEMENT",
    next: ({ resultPublishAt }) =>
      // Once that time has passed, a date would read as a broken promise.
      Date.parse(resultPublishAt) > serverNow().getTime()
        ? `Wawancara sudah selesai. Hasilnya diumumkan di halaman ini pada ${formatDateTime(resultPublishAt)}.`
        : "Wawancara sudah selesai. Hasilnya akan muncul di halaman ini.",
  },
  REREGISTRATION: {
    turn: "FAMILY",
    title: "Diterima",
    at: "REREGISTRATION",
    next: ({ childName, schoolKey }) =>
      `Selamat, ${childName} diterima di ${schoolName(schoolKey)}! Langkah berikutnya daftar ulang: bayar biaya daftar ulang, unggah dokumen daftar ulang, dan setujui ketentuan sekolah.`,
  },
  REREGISTRATION_REVIEW: {
    turn: "COMMITTEE",
    title: "Panitia memeriksa daftar ulang",
    at: "REREGISTRATION",
    next: () => WAIT,
  },
  ENROLLED: {
    turn: "NOBODY",
    title: "Resmi terdaftar",
    at: null,
    next: ({ childName, schoolKey }) =>
      `${childName} sudah resmi menjadi siswa ${schoolName(schoolKey)}. Sekolah akan menghubungi kamu soal langkah berikutnya.`,
  },
  NOT_ADVANCED: {
    turn: "NOBODY",
    title: "Tidak lanjut ke wawancara",
    at: null,
    next: ({ childName, schoolKey }) =>
      `Mohon maaf, pendaftaran ${childName} berhenti di seleksi berkas. Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  },
  NOT_ACCEPTED: {
    turn: "NOBODY",
    title: "Tidak diterima",
    at: null,
    next: ({ childName, schoolKey }) =>
      `Mohon maaf, ${childName} tidak diterima di ${schoolName(schoolKey)}. Keputusan ini diambil panitia setelah seleksi berkas dan wawancara. Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  },
  WITHDRAWN: {
    turn: "NOBODY",
    title: "Pendaftaran dibatalkan",
    at: null,
    next: ({ schoolKey }) =>
      `Kalau kamu tidak merasa membatalkannya, hubungi panitia PPDB ${schoolName(schoolKey)}.`,
  },
};

export const EVENT_TITLES: Record<FamilyCommand, string | ((actor: ActorType) => string)> = {
  SUBMIT: "Pendaftaran dikirim",
  UPLOAD_PAYMENT_PROOF: "Bukti transfer dikirim",
  APPROVE_PAYMENT: "Pembayaran dikonfirmasi",
  REJECT_PAYMENT: "Bukti transfer perlu diunggah ulang",
  SUBMIT_DOCUMENTS: "Dokumen dikirim",
  REQUEST_DOCUMENT_FIX: "Dokumen perlu diperbaiki",
  VERIFY_DOCUMENTS: "Dokumen lengkap",
  ADVANCE_TO_INTERVIEW: "Lanjut ke wawancara",
  STOP_AT_SCREENING: "Tidak lanjut ke wawancara",
  SCHEDULE_INTERVIEW: "Wawancara dijadwalkan",
  RESCHEDULE_INTERVIEW: "Jadwal wawancara berubah",
  RECORD_ATTENDED: "Wawancara selesai",
  RECORD_NO_SHOW: "Tercatat tidak hadir di wawancara",
  PUBLISH_ACCEPTED: "Hasil diumumkan: diterima",
  PUBLISH_NOT_ACCEPTED: "Hasil diumumkan: tidak diterima",
  UPLOAD_REREGISTRATION_PROOF: "Bukti transfer daftar ulang dikirim",
  APPROVE_REREGISTRATION_PAYMENT: "Biaya daftar ulang dikonfirmasi",
  REJECT_REREGISTRATION_PAYMENT: "Bukti transfer daftar ulang perlu diunggah ulang",
  SUBMIT_REREGISTRATION: "Dokumen daftar ulang dikirim",
  REQUEST_REREGISTRATION_FIX: "Dokumen daftar ulang perlu diperbaiki",
  VERIFY_REREGISTRATION_DOCUMENTS: "Dokumen daftar ulang lengkap",
  ACCEPT_AGREEMENT: "Ketentuan sekolah disetujui",
  CONFIRM_ENROLLMENT: "Resmi jadi siswa",
  WITHDRAW: by("Pendaftaran dibatalkan"),
  CHANGE_INTERVIEW_MODE: by("Cara wawancara diganti"),
  EDIT_PROFILE: by("Data pendaftaran diubah"),
};

/** Both sides can do these, so the line says who did. */
function by(title: string) {
  return (actor: ActorType) => (actor === "STAFF" ? `${title} oleh panitia` : title);
}

/** Both can happen at any stage, and neither is why the application is where it is. */
const CHANGES_NO_STAGE = new Set<FamilyCommand>(["EDIT_PROFILE", "CHANGE_INTERVIEW_MODE"]);

/** The event the family's next step follows from. */
export function newestMove({ events }: FamilyApplication) {
  return events.findLast(({ command }) => !CHANGES_NO_STAGE.has(command));
}

function sentBack(application: FamilyApplication, command: FamilyCommand) {
  return newestMove(application)?.command === command;
}

/**
 * The same documents as `DOCUMENT_LABELS` in `@mbs/school-config`, in the words
 * a sentence needs: lower case, and the one families know ijazah by.
 */
const IN_A_SENTENCE: Record<FamilyApplication["documents"][number]["type"], string> = {
  KARTU_KELUARGA: "kartu keluarga",
  AKTA_KELAHIRAN: "akta kelahiran",
  KARTU_IDENTITAS_ANAK: "Kartu Identitas Anak (KIA)",
  IJAZAH: "ijazah atau surat keterangan lulus",
};

function documentsToPrepare(documents: FamilyApplication["documents"]) {
  const labels = (required: boolean) =>
    formatList(
      documents
        .filter((document) => document.required === required)
        .map(({ type }) => IN_A_SENTENCE[type]),
    );
  const required = labels(true);
  const optional = labels(false);
  return [
    required && `Siapkan ${required}.`,
    optional && `Kalau ada, siapkan juga ${optional}.`,
    documents.length > 0
      ? "Unggah tiap dokumen di halaman dokumen, lalu pilih cara wawancaranya."
      : "Daftar dokumennya akan muncul di halaman ini.",
  ]
    .filter(Boolean)
    .join(" ");
}

export const PART_TITLES: Record<ReregistrationPart, string> = {
  PAYMENT: "Biaya daftar ulang",
  DOCUMENTS: "Dokumen daftar ulang",
  AGREEMENT: "Ketentuan sekolah",
};

export const waitsOnFamily = (state: PartState) => state === "DUE" || state === "RETURNED";

/** The one line a part's state reads as, in the words the payment and document pages use. */
export function partStateText(part: ReregistrationPart, state: PartState) {
  if (part === "AGREEMENT") {
    if (state === "DONE") return "Disetujui";
    return state === "UNAVAILABLE" ? "Belum tersedia" : "Belum disetujui";
  }
  return {
    DUE: part === "PAYMENT" ? "Belum bayar" : "Belum dikirim",
    SENT: "Menunggu dicek",
    RETURNED: "Perlu diperbaiki",
    DONE: "Sudah dicek",
    UNAVAILABLE: "Belum ditetapkan",
  }[state];
}

type Waiting = "DUE" | "RETURNED";

const WAITING_TITLES: Record<ReregistrationPart, Record<Waiting, string>> = {
  PAYMENT: { DUE: "Bayar biaya daftar ulang", RETURNED: "Kirim ulang bukti transfer" },
  DOCUMENTS: { DUE: "Unggah dokumen daftar ulang", RETURNED: "Perbaiki dokumen daftar ulang" },
  AGREEMENT: { DUE: "Setujui ketentuan sekolah", RETURNED: "Setujui ketentuan sekolah" },
};

/**
 * What registrasi ulang says, from its parts. "Giliran kamu" only while a part
 * really waits on the family, and the title names that part when only one does.
 */
export function reregistrationCopy(
  parts: PartStates,
  { childName, schoolKey }: Pick<FamilyApplicationSummary, "childName" | "schoolKey">,
): { turn: keyof typeof TURNS; title: string; body: string } {
  const waiting = REREGISTRATION_PARTS.filter((part) => waitsOnFamily(parts[part]));
  const school = schoolName(schoolKey);
  if (REREGISTRATION_PARTS.every((part) => parts[part] === "DUE")) {
    return {
      turn: "FAMILY",
      title: `Diterima di ${school}`,
      body: "Selamat! Langkah berikutnya daftar ulang. Ada tiga bagian, dan kamu bisa mengerjakannya dalam urutan mana saja.",
    };
  }
  const [only] = waiting;
  const state = only && parts[only];
  if (waiting.length === 1 && only && (state === "DUE" || state === "RETURNED")) {
    return {
      turn: "FAMILY",
      title: WAITING_TITLES[only][state],
      body:
        state === "RETURNED"
          ? "Panitia meminta perbaikan. Bagian lain tidak perlu diulang."
          : REREGISTRATION_PARTS.every((part) => part === only || parts[part] === "DONE")
            ? "Tinggal satu bagian lagi."
            : "Bagian lain sedang dicek panitia atau disiapkan sekolah.",
    };
  }
  if (waiting.length > 1) {
    return {
      turn: "FAMILY",
      title: "Lengkapi daftar ulang",
      body: `${waiting.length} bagian menunggu kamu.`,
    };
  }
  if (REREGISTRATION_PARTS.some((part) => parts[part] === "SENT")) {
    return { turn: "COMMITTEE", title: "Panitia memeriksa daftar ulang", body: WAIT };
  }
  if (REREGISTRATION_PARTS.some((part) => parts[part] === "UNAVAILABLE")) {
    return {
      turn: "SCHOOL",
      title: "Menunggu sekolah",
      body: `Sekolah belum menyiapkan semua bagian daftar ulang. Kalau lama, hubungi panitia PPDB ${school}.`,
    };
  }
  return {
    turn: "COMMITTEE",
    title: "Menunggu peresmian",
    body: `Semua bagian sudah dicek. Panitia akan meresmikan ${childName} sebagai siswa, lalu mengabari kamu lewat email.`,
  };
}

/** The turn and title a list row or a page heading shows. */
export function headline(application: FamilyApplicationSummary) {
  if (application.stage === "REREGISTRATION" && application.parts) {
    return reregistrationCopy(application.parts, application);
  }
  return STAGE_COPY[application.stage];
}

import { createHash } from "node:crypto";

import { APPLICATION_COMMANDS, SIGN_IN_CODE_TEMPLATE } from "@mbs/school-config";
import { describe, expect, it } from "vitest";

import { TRANSITIONS } from "../application/stages.ts";
import { TEMPLATES, type TemplateKey } from "./templates.ts";

const input = {
  childName: "Aisyah <Putri>",
  schoolKey: "smp",
  registrationNumber: "SMP-0042",
  reason: "Foto buram & terpotong.",
  appUrl: "https://admission.mbss.sch.id",
  interview: null,
  schoolMessage: null,
} as const;

const eventKeys = [
  ...new Set(APPLICATION_COMMANDS.flatMap((command) => TRANSITIONS[command].notification ?? [])),
];

describe("email templates", () => {
  it("has a template for every email the stage table names, and no others", () => {
    expect(Object.keys(TEMPLATES).toSorted()).toEqual(
      [...eventKeys, SIGN_IN_CODE_TEMPLATE].toSorted(),
    );
  });

  it.each(eventKeys)("renders %s with the number, the next step and the link", (key) => {
    const mail = TEMPLATES[key].render(input);
    expect(TEMPLATES[key].version).toBeGreaterThanOrEqual(1);
    expect(mail.subject).toContain("SMP-0042");
    for (const body of [mail.text, mail.html]) {
      expect(body).toMatch(/\bkamu\b/i);
      expect(body).toContain("orang tua/wali");
      expect(body).toContain("SMP-0042");
      expect(body).toContain("https://admission.mbss.sch.id");
    }
    expect(mail.html).not.toContain("<Putri>");
    expect(mail.html).toContain("Aisyah &lt;Putri&gt;");
    expect(mail.text).not.toMatch(/insya|alhamdulillah|assalamu/i);
  });

  it("gives the interview time in Samarinda, and the place or the link", () => {
    const at = { startsAt: "2026-12-03T00:30:00.000Z", message: "Bawa kartu keluarga asli." };
    const offline = TEMPLATES["interview-scheduled"].render({
      ...input,
      interview: { ...at, mode: "OFFLINE", place: "Ruang tamu, Gedung A", link: null },
    });
    expect(offline.text).toContain("Hari: Kamis, 3 Desember 2026");
    expect(offline.text).toContain("Jam: 08.30 WITA");
    expect(offline.text).toContain("Tempat: Ruang tamu, Gedung A");
    expect(offline.text).toContain("Bawa kartu keluarga asli.");

    const online = TEMPLATES["interview-rescheduled"].render({
      ...input,
      interview: { ...at, mode: "ONLINE", place: null, link: "https://meet.example.id/a" },
    });
    expect(online.text).toContain("berubah");
    expect(online.text).toContain("Tautan: https://meet.example.id/a");
    expect(online.text).not.toContain("Tempat:");
  });

  it("adds the school's message to a result, one paragraph per line", () => {
    const mail = TEMPLATES["result-not-accepted"].render({
      ...input,
      schoolMessage: "Terima kasih sudah mendaftar.\n\nBiaya pendaftaran tidak dikembalikan.",
    });
    expect(mail.text).toContain("tidak diterima");
    expect(mail.text).toContain(
      "Pesan dari SMP Islam Terpadu Madina:\n\nTerima kasih sudah mendaftar.\n\nBiaya pendaftaran tidak dikembalikan.",
    );
    expect(TEMPLATES["result-accepted"].render(input).text).not.toContain("Pesan dari");
  });

  it("tells an accepted family the three parts of registrasi ulang", () => {
    const { text } = TEMPLATES["result-accepted"].render(input);
    expect(text).toContain("bayar biaya daftar ulang");
    expect(text).toContain("unggah dokumen daftar ulang");
    expect(text).toContain("setujui ketentuan sekolah");
  });

  it("carries the school's welcome on enrollment", () => {
    const mail = TEMPLATES.enrolled.render({ ...input, schoolMessage: "Masuk asrama 12 Juli." });
    expect(mail.text).toContain("resmi jadi siswa");
    expect(mail.text).toContain("Masuk asrama 12 Juli.");
  });

  it("puts the code in the sign-in email and says how long it works", () => {
    const mail = TEMPLATES[SIGN_IN_CODE_TEMPLATE].render({ code: "482913", minutes: 5 });
    expect(mail.subject).toContain("482913");
    expect(mail.text).toContain("482913");
    expect(mail.text).toContain("5 menit");
    expect(mail.html).toContain("482913");
  });
});

const PINNED: { [K in TemplateKey]: { version: number; hash: string } } = {
  "application-submitted": { version: 3, hash: "b5a4235a99594349" },
  "payment-received": { version: 1, hash: "8d1cf43c981bbbb6" },
  "payment-approved": { version: 1, hash: "c54002f8cbc4b4ce" },
  "payment-rejected": { version: 1, hash: "b838c8e5d9071654" },
  "documents-received": { version: 1, hash: "345715a4f26237e9" },
  "documents-need-fix": { version: 1, hash: "dc8a487d25c0704b" },
  "documents-verified": { version: 1, hash: "a8e7cd6f0a4f78a8" },
  "advanced-to-interview": { version: 2, hash: "ab20d3d490444685" },
  "stopped-at-screening": { version: 1, hash: "e90078fa6a092421" },
  "interview-scheduled": { version: 2, hash: "48c21633e103463c" },
  "interview-rescheduled": { version: 2, hash: "2734020403a14cfc" },
  "interview-attended": { version: 1, hash: "29056541baa0f17e" },
  "interview-missed": { version: 1, hash: "a102b1aade18141c" },
  "result-accepted": { version: 4, hash: "8b53a96545726934" },
  "result-not-accepted": { version: 2, hash: "65a97dbe1a51a2c8" },
  "reregistration-payment-received": { version: 1, hash: "8385b7cf2bf9e4e4" },
  "reregistration-payment-approved": { version: 1, hash: "aa2936cc95c5b3c8" },
  "reregistration-payment-rejected": { version: 1, hash: "38e9431991195799" },
  "reregistration-received": { version: 3, hash: "aef4d9cd1b24ede5" },
  "reregistration-needs-fix": { version: 3, hash: "50c0a3864e4fdebc" },
  "reregistration-documents-verified": { version: 1, hash: "2fd86c7d82d51305" },
  "agreement-accepted": { version: 1, hash: "dc8fe2debfd6983d" },
  enrolled: { version: 2, hash: "7ddaf9cd0155dfe3" },
  withdrawn: { version: 1, hash: "728abf90a7de6eb8" },
  [SIGN_IN_CODE_TEMPLATE]: { version: 1, hash: "d70cc2f420f8826e" },
};

function hashOf(key: TemplateKey) {
  const mail =
    key === SIGN_IN_CODE_TEMPLATE
      ? TEMPLATES[key].render({ code: "000000", minutes: 5 })
      : TEMPLATES[key].render(input);
  return createHash("sha256")
    .update(JSON.stringify([mail.subject, mail.text, mail.html]))
    .digest("hex")
    .slice(0, 16);
}

describe("template versions", () => {
  it.each<TemplateKey>([...eventKeys, SIGN_IN_CODE_TEMPLATE])(
    "pins the copy of %s to its version",
    (key) => {
      const actual = { version: TEMPLATES[key].version, hash: hashOf(key) };
      const pinned = PINNED[key];
      const message =
        actual.version === pinned.version
          ? `The copy of "${key}" changed. Bump its version in templates.ts to ${pinned.version + 1}, then pin { version: ${pinned.version + 1}, hash: "${actual.hash}" } here.`
          : `"${key}" is at version ${actual.version}. Pin { version: ${actual.version}, hash: "${actual.hash}" } here.`;
      expect(actual, message).toEqual(pinned);
    },
  );
});

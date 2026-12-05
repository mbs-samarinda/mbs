import type { ReregistrationBoard, ReregistrationRow } from "@mbs/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT,
  DASHBOARD,
  EMPTY_DASHBOARD,
  ME,
  ok,
  open,
  SIGNED_IN,
  STAFF,
  stubApi,
} from "../../test/app.tsx";

const row = (changes: Partial<ReregistrationRow>): ReregistrationRow => ({
  applicationId: "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21",
  childName: "Nadia Syarifah Putri",
  guardianName: "Siti Rahmawati",
  registrationNumber: "SMP-0042",
  schoolKey: "smp",
  pastCycle: null,
  parts: { PAYMENT: "DONE", DOCUMENTS: "DONE", AGREEMENT: "DONE" },
  waitingPaymentId: null,
  documents: { asked: 3, verified: 3, waiting: 0 },
  accepted: { version: 3, typedName: "Siti Rahmawati", at: "2026-12-16T01:00:00.000Z" },
  enrolledAt: null,
  ...changes,
});

const board: ReregistrationBoard = {
  schools: [{ schoolKey: "smp", accepted: 2, enrolled: 0, ready: 1 }],
  rows: [
    row({}),
    row({
      applicationId: "1f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21",
      childName: "Raka Aditya Pratama",
      registrationNumber: "SMP-0049",
      parts: { PAYMENT: "SENT", DOCUMENTS: "DONE", AGREEMENT: "DUE" },
      waitingPaymentId: "2f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21",
      accepted: null,
    }),
  ],
  canEnroll: true,
};

describe("Daftar ulang", () => {
  it("keeps Resmikan focusable when a part is missing, and says which", async () => {
    stubApi({
      [ACCOUNT]: SIGNED_IN,
      [ME]: STAFF,
      [DASHBOARD]: ok(EMPTY_DASHBOARD),
      "/api/rpc/staff/reregistration/board": ok(board),
    });
    open("/daftar-ulang");
    const raka = (
      await screen.findByRole("link", { name: "Raka Aditya Pratama" }, { timeout: 25_000 })
    ).closest("li")!;
    const blocked = within(raka).getByRole("button", { name: "Resmikan" });
    expect(blocked).toHaveAttribute("aria-disabled", "true");
    expect(blocked).toHaveAccessibleDescription(
      "Belum bisa: pembayaran belum sesuai dan ketentuan belum disetujui keluarga.",
    );
    expect(within(raka).getByRole("link", { name: /Perlu dicek/ })).toHaveAttribute(
      "href",
      "/pembayaran?bukti=2f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21",
    );

    const nadia = screen.getByRole("link", { name: "Nadia Syarifah Putri" }).closest("li")!;
    expect(within(nadia).getByRole("button", { name: "Resmikan" })).toBeEnabled();
    expect(screen.getByText("1 siap diresmikan, 0 dipilih")).toBeVisible();
  });

  it("drops the refused warning once enrolling is tried again", async () => {
    const answers = {
      [ACCOUNT]: SIGNED_IN,
      [ME]: STAFF,
      [DASHBOARD]: ok(EMPTY_DASHBOARD),
      "/api/rpc/staff/reregistration/board": ok(board),
    };
    stubApi({
      ...answers,
      "/api/rpc/staff/reregistration/enroll": ok({
        enrolled: [],
        refused: [board.rows[0]!.applicationId],
      }),
    });
    open("/daftar-ulang");
    const nadia = (
      await screen.findByRole("link", { name: "Nadia Syarifah Putri" }, { timeout: 25_000 })
    ).closest("li")!;
    await userEvent.click(within(nadia).getByRole("button", { name: "Resmikan" }));
    expect(
      await screen.findByText("1 anak belum bisa diresmikan karena datanya berubah."),
    ).toBeVisible();

    stubApi(answers);
    await userEvent.click(within(nadia).getByRole("button", { name: "Resmikan" }));
    expect(await screen.findByText("Belum diresmikan. Coba lagi.")).toBeVisible();
    expect(screen.queryByText(/belum bisa diresmikan karena datanya berubah/)).toBeNull();
  });
});

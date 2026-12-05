import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { APPLICATION_ID, open, READY, stubApi } from "../../test/harness.tsx";

const AGREEMENT = "applicant/reregistration/agreement";

const page = {
  applicationId: APPLICATION_ID,
  childName: "Aisyah Putri",
  schoolKey: "smp",
  agreement: {
    id: "22222222-2222-4222-8222-222222222222",
    version: 3,
    savedAt: "2026-12-01T01:00:00.000Z",
    body: "Orang tua/wali mengikuti tata tertib sekolah.",
  },
  accepted: null,
};

describe("the agreement page", () => {
  it("puts the error under the name field, and focus on it, when the name is empty", async () => {
    stubApi({ ...READY, [AGREEMENT]: [{ body: page }] });
    open(`/ketentuan/${APPLICATION_ID}`);
    expect(await screen.findByText(page.agreement.body)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Setuju" }));
    const field = screen.getByRole("textbox", { name: "Nama lengkap orang tua/wali" });
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(/Ketik nama lengkap kamu untuk menyetujui/);
    expect(field).toHaveFocus();
  });

  it("shows the version a family agreed to, without the form", async () => {
    stubApi({
      ...READY,
      [AGREEMENT]: [
        {
          body: {
            ...page,
            accepted: {
              version: 2,
              typedName: "Siti Rahmawati",
              at: "2026-12-02T01:00:00.000Z",
              body: "Teks versi dua.",
            },
          },
        },
      ],
    });
    open(`/ketentuan/${APPLICATION_ID}`);
    expect(await screen.findByText("Teks versi dua.")).toBeVisible();
    expect(screen.getByText(/Versi 2, disetujui Siti Rahmawati/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Setuju" })).toBeNull();
  });
});

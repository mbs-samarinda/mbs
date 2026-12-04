import type { ApplicationDecision, DecisionBoard, DecisionRow } from "@mbs/api-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT,
  DASHBOARD,
  EMPTY_DASHBOARD,
  ME,
  ok,
  open,
  rpc,
  type Answer,
  SIGNED_IN,
  STAFF,
  stubApi,
} from "../../test/app.tsx";

const CHILD = "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21";
const FUTURE = "2099-12-15T01:00:00.000Z";
const PAST = "2020-12-15T01:00:00.000Z";

const ROW: DecisionRow = {
  applicationId: CHILD,
  childName: "Raka Aditya Pratama",
  registrationNumber: "SMP-0043",
  schoolKey: "smp",
  pastCycle: null,
  interviewedAt: "2026-12-02T00:30:00.000Z",
  noteCount: 0,
  latestNote: null,
  published: false,
};

const board = (publishAt: string): DecisionBoard => ({
  rows: [ROW],
  total: 1,
  counts: {
    undecided: 1,
    accepted: 0,
    notAccepted: 0,
    published: 0,
    emailed: 0,
    notInterviewed: 2,
  },
  publishAt,
  page: 1,
  pageSize: 50,
});

const OPENED: ApplicationDecision = {
  applicationId: CHILD,
  childName: ROW.childName,
  registrationNumber: ROW.registrationNumber,
  schoolKey: "smp",
  guardianName: "Siti Rahmawati",
  guardianPhone: "081234567890",
  schoolOfOrigin: "SD IT Cahaya Ummat",
  interview: { startsAt: ROW.interviewedAt!, interviewerName: "Hanafi Lubis", mode: "OFFLINE" },
  documents: { verified: 5, total: 5, fixes: 1 },
  screenedBy: "Agus Salim",
  screenedAt: "2026-11-30T02:15:00.000Z",
  notes: [],
  decisions: [],
  publishedAt: null,
  publishAt: FUTURE,
  canDecide: true,
};

const ACCEPTED = {
  decision: "ACCEPTED",
  by: "Siti Rahmah",
  at: "2026-12-03T01:00:00.000Z",
} as const;

/** Stubs the API and keeps every body sent to `decide`. */
function serve(
  opened: ApplicationDecision,
  publishAt = opened.publishAt,
  decided: Answer = ok({ published: false }),
) {
  stubApi({
    [ACCOUNT]: SIGNED_IN,
    [ME]: STAFF,
    [DASHBOARD]: ok(EMPTY_DASHBOARD),
    "/api/rpc/staff/decisions/list": ok(board(publishAt)),
    "/api/rpc/staff/decisions/open": ok(opened),
    "/api/rpc/staff/decisions/decide": decided,
  });
  const sent: unknown[] = [];
  const answer = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request =
      input instanceof Request ? input : new Request(new URL(input, location.origin), init);
    if (request.url.endsWith("/staff/decisions/decide")) {
      const body: unknown = await request.clone().json();
      sent.push(body);
    }
    return answer(input, init);
  };
  return sent;
}

async function openBoard() {
  open("/keputusan");
  await screen.findByRole("heading", { name: "Keputusan", level: 1 }, { timeout: 25_000 });
}

describe("Keputusan", () => {
  it("saves a first decision on click, before the publish time", async () => {
    const sent = serve(OPENED);
    await openBoard();

    expect(await screen.findByText(/Diumumkan/)).toHaveTextContent("hari");
    expect(screen.getByText(/2 lagi belum diwawancara/)).toBeVisible();
    await userEvent.click(await screen.findByRole("button", { name: "Diterima" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      json: { decision: "ACCEPTED", replaces: null, publishNow: false },
    });
  });

  it("asks before changing a decision, and sends the one it replaces", async () => {
    const sent = serve({ ...OPENED, decisions: [ACCEPTED] });
    await openBoard();

    await userEvent.click(await screen.findByRole("button", { name: "Tidak diterima" }));
    expect(screen.getByText("Ubah dari Diterima ke Tidak diterima?")).toBeVisible();
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Simpan perubahan" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ json: { decision: "NOT_ACCEPTED", replaces: "ACCEPTED" } });
  });

  it("says a decision after the publish time goes to the family at once", async () => {
    const sent = serve({ ...OPENED, publishAt: PAST }, PAST);
    await openBoard();

    await userEvent.click(await screen.findByRole("button", { name: "Diterima" }));
    expect(screen.getByText("Pengumuman sudah lewat")).toBeVisible();
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Simpan dan umumkan" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ json: { decision: "ACCEPTED", publishNow: true } });
  });

  it("keeps the refusal on screen when a colleague decided first", async () => {
    const sent = serve({ ...OPENED, decisions: [ACCEPTED] }, FUTURE, rpc(409, "CONFLICT"));
    await openBoard();

    await userEvent.click(await screen.findByRole("button", { name: "Tidak diterima" }));
    await userEvent.click(screen.getByRole("button", { name: "Simpan perubahan" }));

    expect(await screen.findByText(/baru saja diubah panitia lain/)).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Simpan perubahan" })).toBeNull();
  });

  it("locks a published decision with the reason", async () => {
    serve({ ...OPENED, decisions: [ACCEPTED], publishedAt: PAST, canDecide: false }, PAST);
    await openBoard();

    expect(
      await screen.findByText(
        "Keluarga sudah menerima hasilnya, jadi keputusan ini tidak bisa diubah lagi.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Tidak diterima" })).toBeNull();
    expect(screen.getByText(/0 keluarga sudah menerima email/)).toBeVisible();
  });

  it("shows a principal the decision with no way to change it", async () => {
    serve({ ...OPENED, decisions: [ACCEPTED], canDecide: false });
    await openBoard();

    expect(await screen.findByText(/Kepala sekolah hanya melihat/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Diterima" })).toBeNull();
  });
});

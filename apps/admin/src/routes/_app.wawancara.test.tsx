import type {
  ApplicationInterviews,
  BusySlot,
  InterviewDeskPage,
  InterviewDeskRow,
  Interviewer,
  ScheduleResult,
} from "@mbs/api-contract";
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

const CHILD = "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c21";
const OTHER = "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c22";
const LATE = "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c23";
const STAFF_ID = "00000000-0000-4000-8000-000000000001";

/** Tomorrow in Samarinda at `time`, the form's default day. */
function tomorrowAt(time: string) {
  const day = new Date(Date.now() + 8 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
  return new Date(`${day}T${time}:00+08:00`).toISOString();
}

const ROW: InterviewDeskRow = {
  applicationId: CHILD,
  childName: "Zahra Amelia Putri",
  registrationNumber: "SMP-0070",
  schoolKey: "smp",
  pastCycle: null,
  mode: "OFFLINE",
  waitingSince: "2026-11-30T08:00:00.000Z",
  missedBefore: false,
  interview: null,
};

const page = (rows: InterviewDeskRow[]): InterviewDeskPage => ({
  rows,
  total: rows.length,
  counts: { waiting: 1, today: 0, upcoming: 0, done: 0 },
  page: 1,
  pageSize: 50,
});

const OPENED: ApplicationInterviews = {
  applicationId: CHILD,
  childName: ROW.childName,
  registrationNumber: ROW.registrationNumber,
  schoolKey: "smp",
  guardianName: "Budi Santoso",
  guardianPhone: "+6281234567890",
  schoolOfOrigin: "SD Negeri 1 Samarinda",
  mode: "OFFLINE",
  stage: "INTERVIEW_PENDING",
  interviews: [],
  notes: [],
  canAct: true,
};

const BUSY: BusySlot = { applicationId: OTHER, startsAt: tomorrowAt("08:00"), childName: "Nadia" };
const LATE_BUSY: BusySlot = {
  applicationId: LATE,
  startsAt: tomorrowAt("08:15"),
  childName: "Raka",
};

const API = {
  [ACCOUNT]: SIGNED_IN,
  [ME]: STAFF,
  [DASHBOARD]: ok(EMPTY_DASHBOARD),
  "/api/rpc/staff/interviews/open": ok(OPENED),
  "/api/rpc/staff/interviews/interviewers": ok([
    { id: STAFF_ID, name: "Siti Rahmah", schoolKeys: ["smp"] },
  ] satisfies Interviewer[]),
  "/api/rpc/staff/interviews/busy": ok([BUSY]),
};

/**
 * The desk is split into its own chunk, compiled on first visit. Under a full
 * gate run that can take longer than the usual wait.
 */
async function openDesk(path: string) {
  open(path);
  await screen.findByRole("heading", { name: "Wawancara" }, { timeout: 25_000 });
}

describe("Wawancara", () => {
  it("says the schedule was not saved when a new clash appeared, and lists every clash", async () => {
    const refused: ScheduleResult = {
      saved: false,
      clashes: [
        { at: tomorrowAt("08:00"), with: BUSY },
        { at: tomorrowAt("08:00"), with: LATE_BUSY },
      ],
    };
    stubApi({
      ...API,
      "/api/rpc/staff/interviews/list": ok(page([ROW])),
      "/api/rpc/staff/interviews/schedule": ok(refused),
    });
    await openDesk("/wawancara");

    expect(await screen.findByText("Siti Rahmah sudah ada jadwal di jam itu")).toBeVisible();
    await userEvent.type(screen.getByRole("textbox", { name: "Tempat" }), "Ruang tamu");
    await userEvent.click(screen.getByRole("button", { name: "Tetap simpan" }));

    const warning = (
      await screen.findByText("Jadwal belum tersimpan karena ada bentrok baru")
    ).closest<HTMLElement>("[role=alert]")!;
    const lines = within(warning)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(lines).toEqual([
      expect.stringMatching(/08\.00 dengan Nadia$/),
      expect.stringMatching(/08\.15 dengan Raka \(baru\)$/),
    ]);
    expect(warning).not.toHaveTextContent("lagi");
  });

  it("names the calendar month in Indonesian", async () => {
    stubApi({ ...API, "/api/rpc/staff/interviews/list": ok(page([ROW])) });
    await openDesk("/wawancara");

    await userEvent.click(await screen.findByRole("button", { name: "Waktu, tanggal" }));
    const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(
      new Date(Date.now() + 86_400_000),
    );
    expect(await screen.findByRole("grid", { name: month })).toBeVisible();
  });

  it("keeps a space between the day and its count", async () => {
    const booked: InterviewDeskRow = {
      ...ROW,
      interview: {
        id: "0f2d7c3a-9a0e-4c55-8f1b-6a2e9d4b7c24",
        startsAt: tomorrowAt("08:00"),
        mode: "OFFLINE",
        interviewerName: "Siti Rahmah",
        place: "Ruang tamu",
        link: null,
        outcome: null,
      },
    };
    stubApi({ ...API, "/api/rpc/staff/interviews/list": ok(page([booked])) });
    await openDesk("/wawancara?tab=mendatang");

    expect(
      await screen.findByRole("heading", { name: /^Besok · \S+, \d+ \S+ 1 wawancara$/ }),
    ).toBeVisible();
  });
});

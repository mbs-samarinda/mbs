import { describe, expect, it } from "vitest";

import { interviewCalendar, type CalendarInterview } from "./calendar.ts";

const BASE: CalendarInterview = {
  applicationId: "0b9f5c8e-2c47-4a3e-9d55-0f6f1a2b3c4d",
  sequence: 1,
  startsAt: new Date("2026-12-03T08:30:00+08:00"),
  scheduledAt: new Date("2026-12-02T14:10:05+08:00"),
  mode: "OFFLINE",
  place: "Ruang tamu, Gedung A",
  link: null,
  message: null,
  childName: "Nadia Syarifah Putri",
  schoolKey: "smp",
  registrationNumber: "SMP-0042",
};

const unfold = (file: string) => file.replaceAll("\r\n ", "");
const field = (file: string, name: string) =>
  unfold(file)
    .split("\r\n")
    .find((line) => line.startsWith(`${name}:`))
    ?.slice(name.length + 1);

describe("interviewCalendar", () => {
  it("writes the Samarinda time as UTC, half an hour long", () => {
    const file = interviewCalendar(BASE);

    expect(field(file, "DTSTART")).toBe("20261203T003000Z");
    expect(field(file, "DTEND")).toBe("20261203T010000Z");
    expect(field(file, "DTSTAMP")).toBe("20261202T061005Z");
    expect(file).not.toContain("VTIMEZONE");
  });

  it("keeps one UID per application and counts reschedules in SEQUENCE", () => {
    const first = interviewCalendar(BASE);
    const third = interviewCalendar({ ...BASE, sequence: 3 });

    expect(field(third, "UID")).toBe(field(first, "UID"));
    expect(field(first, "SEQUENCE")).toBe("0");
    expect(field(third, "SEQUENCE")).toBe("2");
  });

  it("escapes text and ends every line with CRLF", () => {
    const file = interviewCalendar({ ...BASE, message: "Datang awal; bawa KK\nasli, ya" });

    expect(field(file, "LOCATION")).toBe("Ruang tamu\\, Gedung A");
    expect(field(file, "DESCRIPTION")).toContain("Datang awal\\; bawa KK\\nasli\\, ya");
    expect(file.replaceAll("\r\n", "")).not.toContain("\n");
    expect(file.endsWith("\r\n")).toBe(true);
  });

  it("folds long lines at 75 octets without splitting a character", () => {
    const link = `https://meet.example.id/${"ruang-wawancara-".repeat(8)}é`;
    const file = interviewCalendar({ ...BASE, mode: "ONLINE", place: null, link });

    for (const line of file.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(field(file, "URL")).toBe(link);
    expect(field(file, "LOCATION")).toBe(link);
  });
});

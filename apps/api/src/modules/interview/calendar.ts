import { INTERVIEW_MINUTES, type SchoolKey, SCHOOLS } from "@mbs/school-config";

export type CalendarInterview = {
  applicationId: string;
  sequence: number;
  startsAt: Date;
  scheduledAt: Date;
  mode: "OFFLINE" | "ONLINE";
  place: string | null;
  link: string | null;
  message: string | null;
  childName: string;
  schoolKey: SchoolKey;
  registrationNumber: string;
};

/**
 * One event per application, whatever its reschedules: the UID stays and
 * SEQUENCE grows, so a calendar that already holds it moves it instead of
 * adding another. Times are UTC, so no time zone block is needed and every
 * calendar shows the Samarinda time in its own zone.
 */
export function interviewCalendar(interview: CalendarInterview) {
  const school = SCHOOLS.find((entry) => entry.key === interview.schoolKey)!.name;
  const ends = new Date(interview.startsAt.getTime() + INTERVIEW_MINUTES * 60_000);
  const online = interview.mode === "ONLINE";
  const description = [
    school,
    `Nomor pendaftaran: ${interview.registrationNumber}`,
    ...(online && interview.link ? [`Tautan: ${interview.link}`] : []),
    ...(interview.message ? [interview.message] : []),
  ].join("\n");

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MBSS//PPDB//ID",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${interview.applicationId}@ppdb.mbss.sch.id`,
    `SEQUENCE:${interview.sequence - 1}`,
    `DTSTAMP:${utc(interview.scheduledAt)}`,
    `DTSTART:${utc(interview.startsAt)}`,
    `DTEND:${utc(ends)}`,
    `SUMMARY:${text(`Wawancara PPDB ${interview.childName}`)}`,
    `LOCATION:${text((online ? interview.link : interview.place) ?? "")}`,
    ...(online && interview.link ? [`URL:${interview.link}`] : []),
    `DESCRIPTION:${text(description)}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

function utc(date: Date) {
  return date
    .toISOString()
    .replaceAll(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** RFC 5545 section 3.3.11. */
function text(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll(/\r?\n/g, "\\n");
}

const encoder = new TextEncoder();

/** At most 75 octets a line, never splitting a character (RFC 5545 section 3.1). */
function fold(line: string) {
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + bytes > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += character;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

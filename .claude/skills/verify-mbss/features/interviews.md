# Interviews

The committee gives each screened child an interview time on the Wawancara desk, alone or many at once, and later records whether the child came. The family sees the time, the place or link and an optional message on its status page, and gets an email with a calendar file each time the time is set or changed. Notes stay with the committee.

## Sub-features

- **Desk.** `/wawancara` in the committee app, with four tabs: `Perlu dijadwalkan`, `Hari ini`, `Mendatang` and `Selesai`. A list on the left, the child on the right.
- **Schedule one.** The pane's form: date and time in WITA, interviewer, `Tempat` for tatap muka or `Tautan rapat` for daring, and a message for the family. Past days are greyed out, and a time already gone today shows `Jam itu sudah lewat` under the time. The server refuses a past time too (`IN_THE_PAST`).
- **Schedule many.** Tick two or more children. The form lays them out from a start time, `Jarak` apart, and previews each slot. A child someone else scheduled meanwhile is skipped and named in the notice, and its slot stays empty: the others keep the times the preview showed.
- **Interviewer list.** Only staff who cover the school of every picked child. A batch mixing schools nobody covers together shows `Tidak ada pewawancara yang memegang semua sekolah ini` under `Pewawancara`. The server refuses anyone else, for reschedule and for busy times too.
- **Clash.** An interviewer already busy within 30 minutes shows a warning, and the button reads `Tetap simpan`. Saving is still allowed.
- **Reschedule.** `Ubah jadwal` saves a new time. The history keeps the old one, struck through and marked `diganti`.
- **Attendance.** `Catat hasil` appears once the interview's start time has come (the server refuses earlier, `NOT_STARTED`), then `Hadir` or `Tidak hadir`, with an optional message the family reads. `Tidak hadir` sends the child back to `Perlu dijadwalkan`, marked as missed.
- **Notes.** `Catatan internal` in the pane. Saved notes never change and never reach the family.
- **Family card.** The status page at `INTERVIEW_SCHEDULED` shows day, time, mode, place or link, the message, and `Simpan ke kalender`.

## How to get to it (user POV)

- Committee: `Wawancara` in the sidebar, which carries how many children wait for a time.
- Family: the child's status page once a time is set, and the email.

## Driving it with drive.mjs

Preconditions:

- Baseline from the index and a staff `--state` from [Committee sign-in](./committee-sign-in.md).
- An open cycle with a fee: `node .claude/skills/verify-mbss/stack.mjs sim -- cycle open`. The simulator's path pays a fee, so `--fee 0` makes it fail.
- Children waiting for a time: `node .claude/skills/verify-mbss/stack.mjs sim -- --count 6 --to INTERVIEW_PENDING --school smp,smk,sma`. They have no interview mode, which the desk reads as tatap muka. `node .claude/skills/verify-mbss/stack.mjs sim -- apply <number> CHANGE_INTERVIEW_MODE` makes one daring.
- A family `--state`: sign in as the child's account. Its address is `select u.email from applications a join "user" u on u.id = a.created_by_user_id where a.registration_number = '<number>'`. Add `wait:4000` before the `code:` step, because the code can reach Mailpit a moment after the page asks for it.

- **Schedule one.** `drive --state $EVIDENCE/staff.json goto:$ADMIN_URL/wawancara "see:heading:Jadwalkan wawancara" "fill:textbox:Tempat Tulis tempatnya, supaya keluarga tahu harus datang ke mana.=Ruang tamu" ...`: field names include their hint, so read them from a `shot`'s `.aria.txt`. Without a place, `Simpan jadwal` shows the error under `Tempat`. A save shows `Jadwal tersimpan. Keluarga sudah dikirimi email.` and the desk opens the next child.
- **Schedule many.** `click:checkbox:Pilih <name>` for each, then `click:button:Mulai, tanggal`, `click:button:<Hari>, <d> Desember 2026` (the calendar names days in Indonesian, today starts with `Hari ini, `), `fill:textbox:Mulai, jam=09.00`, and `click:button:Simpan <n> jadwal`. A daring child without a link shows `Wawancara daring perlu tautan`.
- **Reschedule.** Open the child on `Hari ini` or `Mendatang`, `click:button:Ubah jadwal`, change the time, `click:button:Simpan jadwal`. The pane's `Riwayat jadwal` shows both rows. Two `interviews` rows exist and the first is unchanged.
- **Attendance and a note.** Schedule the child two minutes ahead and wait past that time, then reload the pane: `Catat hasil` is hidden before it. `fill:textbox:Catatan untuk panitia=...`, `click:button:Simpan catatan`, then `click:button:Catat hasil` and `click:button:Hadir`. The family's page reads `Menunggu pengumuman` with the message and not the note.
- **The calendar file.** Mailpit's API lists one attachment, `wawancara.ics`, on `Jadwal wawancara sudah dibuat` and `Jadwal wawancara berubah`. Its `DTSTART` is UTC (10.00 WITA is `T020000Z`), the `UID` stays per child and `SEQUENCE` grows by one per reschedule.
- **A hundred in a day.** POST the staff session's cookie to `$ADMIN_URL/api/rpc/staff/interviews/schedule` with `{"json":{"applicationIds":[...],"date":"<tomorrow>","time":"07:00","gapMinutes":5,"interviewerStaffId":"<id>","place":"...","link":"https://...","seenClashes":[]}}`. Five minutes apart they clash, so it answers `saved: false` with the clashes. Send it again with `seenClashes` set to that answer's `clashes`.

## Gotchas

- `Hari ini` also holds any earlier interview nobody recorded, marked `Sudah lewat, belum dicatat`, so a missed one never drops out of every tab.
- `node .claude/skills/verify-mbss/stack.mjs sim -- apply <number> SCHEDULE_INTERVIEW` moves the stage but writes no `interviews` row, so the desk and the family card do not show it. Schedule through the desk or the API.
- Rows written to the history tables cannot be edited. A fixture such as a very long name needs `select correct_history('<why>')` in the same transaction, on the throwaway database only.

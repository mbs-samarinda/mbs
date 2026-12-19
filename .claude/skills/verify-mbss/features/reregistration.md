# Registrasi ulang

An accepted family re-registers in three parts, in any order: the registrasi ulang fee, the registrasi ulang documents, and the school's agreement, which the guardian accepts by typing their name. The committee checks the fee and the documents on its existing desks as each arrives, and enrolls a child on the Daftar ulang board once all three are done. The family then sees a welcome with the school's own next steps.

## Sub-features

- **Family parts.** The status page lists `Biaya daftar ulang`, `Dokumen daftar ulang` and `Ketentuan sekolah`, each with its state. A part waiting on the family carries its button (`Bayar`, `Unggah dokumen`, `Baca dan setujui`, or `Kirim ulang bukti` / `Perbaiki dokumen` after a refusal, with the committee's note). The heading reads `Giliran kamu` only while a part waits on the family, names the part when only one does (`Setujui ketentuan sekolah`, `Tinggal satu bagian lagi.`), and reads `Giliran panitia` / `Panitia memeriksa daftar ulang` once everything is sent. While a part the school has not set up is all that is left, it reads `Giliran sekolah` / `Menunggu sekolah`.
- **Fee.** `/bayar/<id>` titled `Biaya daftar ulang`, the same transfer and upload as registration. Once sent it shows each proof and its state instead of the form, with the amount owed when the proof was sent, not today's fee.
- **Documents.** `/dokumen/<id>` titled `Dokumen daftar ulang`, without the interview choice. Only required documents make the part wait; a school asking only optional ones counts it as done. A school that lists none at all leaves the part `Belum ditetapkan` (`Sekolah belum menetapkan dokumennya.`, `Dokumen belum diatur` on the board) and enrolling waits. A required document listed after the family sent turns the committee's all-`Sesuai` check into a fix request naming it.
- **Agreement.** `/ketentuan/<id>`: the newest version and a name field. An empty name puts `Ketik nama lengkap kamu untuk menyetujui.` under the field. After accepting, the page shows the version the family agreed to, even after a newer one is saved. A family whose child was not accepted gets `Halaman tidak ditemukan`.
- **Withdraw.** `Batalkan pendaftaran` under the history asks first, then the stage is `WITHDRAWN` and the committee's history names the family as the actor.
- **Committee board.** `/daftar-ulang`, with `Daftar ulang` in the sidebar counting children ready to enroll. School chips, one row per child, a column per part. `Perlu dicek` and `N perlu dicek` link to the payment and document desks, which now hold registrasi ulang proofs (marked `Daftar ulang`, `Tagihan daftar ulang`) and documents (`N dokumen daftar ulang`). `Resmikan` per row, or tick ready children (`Pilih semua yang siap`) and `Resmikan N siswa`. A blocked `Resmikan` stays focusable and its description says what is missing, naming the school when a part is not set up. On a phone the reason shows under the button; on a wide screen with a mouse only on hover or focus. A check on Pembayaran or Dokumen, or an enroll, refreshes the board and the sidebar count in the same session. A child from an earlier cycle enrolled since the current cycle opened stays on the board and in the CSV.
- **Export.** `Unduh CSV · N siswa` downloads the school's enrolled children as UTF-8 with a byte order mark. NIK and phone are spaced in fours so a spreadsheet keeps them as text, and a cell starting like a formula gets a leading apostrophe. Each export writes an `audit_logs` row with `action = 'enrolled.exported'`, `entity_type = 'school'`, and the filter and row count in `metadata`.
- **Welcome.** On `ENROLLED` the status page shows `Selamat datang di <sekolah>`, the school's `Untuk yang sudah jadi siswa` message from the Periode screen's `Pesan untuk keluarga`, and the three parts as finished. The `enrolled` email carries the same message.

## How to get to it (user POV)

- Family: the child's status page after the acceptance is published, and the result email.
- Committee: `Daftar ulang` in the sidebar; `Pembayaran` and `Dokumen` for the checks.

## Driving it with drive.mjs

Preconditions:

- Baseline from the index, a staff `--state` from [Committee sign-in](./committee-sign-in.md), and a family `--state` as in [Interviews](./interviews.md).
- `node .claude/skills/verify-mbss/stack.mjs sim -- cycle open` sets a registrasi ulang fee of Rp2.500.000, a required `IJAZAH`, and an agreement for each school that has none.
- Accepted children with a real publish: `node .claude/skills/verify-mbss/stack.mjs sim -- --count 2 --to DECIDED --school smp`, then `update admission_cycles set registration_close_at = now() - interval '1 minute', result_publish_at = now() - interval '1 second' where status = 'OPEN'` (setup). Within one worker tick both are `REREGISTRATION`, with `reregistration_fee` and the `REREGISTRATION` requirement copied onto the application.
- `node .claude/skills/verify-mbss/stack.mjs sim -- --count 500 --to ENROLLED` walks every part (bare steps for the fee and documents, a real acceptance for the agreement) and enrolls. `node .claude/skills/verify-mbss/stack.mjs sim -- apply <number> UPLOAD_REREGISTRATION_PROOF` and the other part steps move one part.

- **Parts in any order.** `drive --width 375 --state $EVIDENCE/family.json goto:$ADMISSION_URL/status/<id> "click:link:Baca dan setujui" "see:heading:Ketentuan SMP Islam Terpadu Madina" "click:button:Setuju" "text:Ketik nama lengkap kamu untuk menyetujui." shot:name "fill:textbox:Nama lengkap orang tua/wali=Siti Rahmawati" "click:button:Setuju" "see:heading:Lengkapi daftar ulang"`. Then `goto:$ADMISSION_URL/dokumen/<id> "text:sudah diunggah" "upload:button:Pilih berkas=<png>" "click:button:Kirim dokumen"` and `goto:$ADMISSION_URL/bayar/<id> "see:heading:Biaya daftar ulang" "upload:button:Pilih berkas=<png>" "click:button:Kirim bukti" "see:heading:Panitia memeriksa daftar ulang"`.
- **Checks.** `drive --width 1440 --state $EVIDENCE/staff.json goto:$ADMIN_URL/daftar-ulang "click:link:Pembayaran: Perlu dicek" "text:Tagihan daftar ulang" "click:button:Setujui"`, then `goto:$ADMIN_URL/daftar-ulang "click:link:Dokumen: 1 perlu dicek" "see:button:Sesuai" "click:button:Sesuai" "click:button:Kirim hasil"`.
- **Enroll.** `goto:$ADMIN_URL/daftar-ulang "text:1 siap diresmikan" "click:button:Pilih semua yang siap" "click:button:Resmikan 1 siswa" "text:Jadi siswa"`. Mailpit holds `<anak> sudah resmi jadi siswa`. The family page shows `see:heading:Selamat datang di SMP Islam Terpadu Madina`.
- **Export.** POST `{"json":{"schoolKey":"smp"}}` with the staff cookie to `$ADMIN_URL/api/rpc/staff/reregistration/exportEnrolled`: `csv` starts with `﻿`, `rows` matches the board, and one `enrolled.exported` audit row appears per call.
- **Withdraw.** `"click:button:Batalkan pendaftaran" "see:alertdialog:Batalkan pendaftaran <anak>?" "click:button:Batalkan pendaftaran" "see:heading:Pendaftaran dibatalkan"`.
- **Not accepted.** A family whose child is not in `REREGISTRATION` or `ENROLLED`: `goto:$ADMISSION_URL/ketentuan/<id> "see:heading:Halaman tidak ditemukan"`.

## Gotchas

- `apply` and the walk write part steps with no `payments` or `application_documents` rows, so the board can read `0 perlu dicek` or `0 dari 1 sesuai` for those children and the desks have no file to open. Use the family pages for real files.
- The agreement step cannot be applied bare: its event points at an `agreement_acceptances` row, so the simulator accepts through the service.
- A fee the school had not set at publish is read from the cycle until it is set. With none, the fee part reads `Belum ditetapkan` and enrolling waits.
- A new agreement version is an insert, so it can be added by SQL on the throwaway database to test that an acceptance keeps pointing at its old version.
- Each `drive` call opens a fresh page: start every call with `goto:`.
- The API does not reload on a code change. After editing `apps/api`, run `node .claude/skills/verify-mbss/stack.mjs api-off` then `api-on`.
- The Periode screen refuses `Arsipkan` while any application of that cycle has not reached an end stage, and says how many. `node .claude/skills/verify-mbss/stack.mjs sim -- cycle ...` then leaves that cycle `CLOSED` and says so.

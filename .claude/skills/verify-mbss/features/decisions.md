# Decisions

The committee decides each interviewed child on the Keputusan board, Diterima or Tidak diterima, and can change it until the cycle's publish time. At that time the API's worker publishes every decision and emails each family. Before it the family sees only `Menunggu pengumuman` and the date; after it the result and the school's message. A principal reads the board and changes nothing.

## Sub-features

- **Board.** `/keputusan` in the committee app, with three tabs: `Belum diputuskan`, `Diterima` and `Tidak diterima`. The header counts undecided, decided and published, adds `N lagi belum diwawancara` for children still waiting for an interview, and gives the publish time with how long until it, or after it how many families received the email.
- **First decision.** Before the publish time, a click on `Diterima` or `Tidak diterima` saves at once. A green line names the child and the result. Opened from the sidebar, the pane then moves to the next undecided child; opened from a row, it stays on that child.
- **Change.** On a decided child, the other button shows `Ubah dari … ke …?` and `Simpan perubahan`. The history keeps both, the old one struck through and marked `diganti`. A screen that missed a colleague's change is refused with a plain line (`CONFLICT`).
- **Publish.** At `resultPublishAt` every `DECIDED` application moves to `REREGISTRATION` or `NOT_ACCEPTED` with a `PUBLISH_*` event from the `SYSTEM` actor and one result email per family. A second run writes nothing.
- **Late decision.** After the publish time, any click first shows `Pengumuman sudah lewat` and `Simpan dan umumkan`; saving publishes in the same transaction. The server refuses `publishNow: false` then (`PUBLISH_TIME_PASSED`).
- **Locked.** A published decision shows `Keluarga sudah menerima hasilnya, jadi keputusan ini tidak bisa diubah lagi.` and no buttons. The server answers `PUBLISHED`.
- **Principal.** The decision as text and `Kepala sekolah hanya melihat. Keputusan diambil panitia.` The server answers `FORBIDDEN`.
- **Family result.** Accepted: `Diterima di <sekolah>` with the three registrasi ulang parts (see [Registrasi ulang](./reregistration.md)), and `Pesan dari <sekolah>` from the cycle's `acceptedInstructions`. Not accepted: a grey `Tidak diterima` card ending in `hubungi panitia PPDB <sekolah>.`, then `rejectedInstructions` if set. Accepted with no message shows `Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB <sekolah>.`

## How to get to it (user POV)

- Committee: `Keputusan` in the sidebar, which carries how many wait for a decision.
- Family: the child's status page, and the result email.

## Driving it with drive.mjs

Preconditions:

- Baseline from the index and a staff `--state` from [Committee sign-in](./committee-sign-in.md). For the principal, make a second staff session and set its row's `role` to `PRINCIPAL` by SQL (setup, say so).
- An open cycle: `node .claude/skills/verify-mbss/stack.mjs sim -- cycle open`.
- Decided and undecided children: `node .claude/skills/verify-mbss/stack.mjs sim -- --count 8 --to DECIDED --school smp,smk,sma` (real `DECIDE` events, every fourth one `NOT_ACCEPTED`) and `node .claude/skills/verify-mbss/stack.mjs sim -- --count 6 --to INTERVIEWED --school smp,smk,sma`. Wait for the outbox to drain (`select count(*) from notifications where status = 'PENDING'`) before timing result emails, or the earlier emails queue ahead of them.
- School messages are set on the Periode screen's `Pesan untuk keluarga` panel, or by SQL on `school_admission_settings` (setup).
- A family `--state`: sign in as the child's account, as in [Interviews](./interviews.md).

- **First decision.** `drive --state $EVIDENCE/staff.json goto:$ADMIN_URL/keputusan "see:heading:Keputusan" click:button:Diterima "text:, tersimpan." shot:first`.
- **Change.** `"goto:$ADMIN_URL/keputusan?tab=diterima" "click:button:Tidak diterima" "text:Ubah dari Diterima ke Tidak diterima?" shot:ask "click:button:Simpan perubahan" "text:, tersimpan."`. Open that child on `Tidak diterima`: `Riwayat keputusan` lists both.
- **Hidden before publication.** Family page shows `see:heading:Menunggu pengumuman` with the date. POST `{"json":{"applicationId":"<id>"}}` with the family cookie to `$ADMISSION_URL/api/rpc/applicant/applications/get`: `stage` is `INTERVIEWED`, `schoolMessage` is null, and the body holds no `ACCEPTED` or `DECIDE`.
- **Publish.** `update admission_cycles set registration_close_at = now() - interval '1 minute', result_publish_at = date_trunc('minute', now()) + interval '2 minutes' where status = 'OPEN'` (setup; the schema needs closing before publishing). Then poll `$MAIL_URL/api/v1/messages` for subjects `Selamat, … diterima` and `Hasil pendaftaran`, and compare each `Created` with the publish time. Each `DECIDED` application now has one `PUBLISH_*` event and one `SENT` result notification.
- **Locked.** Open a published child: the lock line, no buttons. POST to `$ADMIN_URL/api/rpc/staff/decisions/decide` with the staff cookie answers `PUBLISHED`.
- **Late decision.** After the publish time, on `Belum diputuskan`: `click:button:Diterima "text:Pengumuman sudah lewat" "click:button:Simpan dan umumkan" "text:sudah diumumkan. Keluarga dikirimi email."`. The email follows within one outbox poll (5 s).
- **Family result.** `--width 360`, the status page: `see:heading:Diterima` with `Pesan dari …`, or `see:heading:Tidak diterima` with the message or the `hubungi panitia` line.
- **Five hundred.** `node .claude/skills/verify-mbss/stack.mjs sim -- --count 500 --to DECIDED`, drain the outbox, set the publish time as above, and wait for 500 result emails. At `dbd4b6f` on this machine: publishing started 2.7 s after the time and took 10.8 s, and the last email landed 25.3 s after it.

## Gotchas

- `ppdb-sim` writes no `interviews` rows, so the pane reads `Hadir, jadwalnya tidak tercatat` and the row has no interview time. Real interviews come from the Wawancara desk.
- `cycle open` moves the publish time back into the future, unless a result in the cycle is already published. Then the time stays where it was, because the API refuses to move it.
- The publish time is the application's own cycle's. A child carried over from an earlier cycle is past it, so deciding it publishes at once.
- A worst-case name needs `select correct_history('<why>')` in the same transaction, on the throwaway database only.

import { serverNow } from "@mbs/api-client/http";
import { ORPCError } from "@mbs/api-client/rpc";
import {
  COMMAND_PAYLOADS,
  type ApplicationInterviews,
  type BusySlot,
  type Clash,
  type InterviewDeskRow,
  type InterviewMode,
  type InterviewOutcome,
  type InterviewRecord,
  type InterviewTab,
  type SchoolKey,
} from "@mbs/api-contract";
import { INTERVIEW_MINUTES } from "@mbs/school-config";
import { formatTime, TIME_ZONE } from "@mbs/school-config/format";
import { Button, buttonVariants } from "@mbs/ui/components/button";
import { Checkbox } from "@mbs/ui/components/checkbox";
import { Input } from "@mbs/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@mbs/ui/components/native-select";
import { Textarea } from "@mbs/ui/components/textarea";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  AlertTriangleIcon,
  CalendarClockIcon,
  CalendarXIcon,
  CheckIcon,
  ClockIcon,
  InboxIcon,
  LockIcon,
  MessageCircleIcon,
  MonitorIcon,
  PhoneIcon,
  RotateCcwIcon,
  SchoolIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { chipClass, Field, SchoolMark, Tile } from "../committee-ui.tsx";
import { DateTime } from "../date-time.tsx";
import { formatCount, formatWaited, fromWita, toWita } from "../format.ts";
import {
  api,
  applicationInterviewsQuery,
  busyQuery,
  interviewDeskQuery,
  interviewersQuery,
} from "../staff.ts";

const TABS = [
  { key: "perlu", tab: "WAITING", label: "Perlu dijadwalkan", count: "waiting" },
  { key: "hari", tab: "TODAY", label: "Hari ini", count: "today" },
  { key: "mendatang", tab: "UPCOMING", label: "Mendatang", count: "upcoming" },
  { key: "selesai", tab: "DONE", label: "Selesai", count: "done" },
] as const satisfies readonly { key: string; tab: InterviewTab; label: string; count: string }[];

type TabKey = (typeof TABS)[number]["key"];
type DeskSearch = { tab?: TabKey | undefined; id?: string | undefined };

export const Route = createFileRoute("/_app/wawancara")({
  validateSearch: ({ tab, id }: Record<string, unknown>): DeskSearch => ({
    tab: TABS.find((entry) => entry.key === tab)?.key,
    id: typeof id === "string" ? id : undefined,
  }),
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: ({ context: { queryClient }, deps }) =>
    queryClient.ensureInfiniteQueryData(interviewDeskQuery(tabOf(deps.tab).tab)),
  head: () => ({ meta: [{ title: "Wawancara · Panitia PPDB" }] }),
  component: Desk,
});

function tabOf(key: TabKey | undefined) {
  return TABS.find((entry) => entry.key === key) ?? TABS[0];
}

const MESSAGE_MAX = COMMAND_PAYLOADS.RECORD_ATTENDED.shape.message.unwrap().maxLength!;
const NOTE_MAX = COMMAND_PAYLOADS.ADD_NOTE.shape.note.maxLength!;

function Desk() {
  const search = Route.useSearch();
  const current = tabOf(search.tab);
  const desk = useInfiniteQuery(interviewDeskQuery(current.tab));
  const rows = desk.data?.pages.flatMap((page) => page.rows) ?? [];
  const first = desk.data?.pages[0];
  const counts = first?.counts ?? { waiting: 0, today: 0, upcoming: 0, done: 0 };
  const open = search.id ?? rows[0]?.applicationId;
  const [picked, setPicked] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const bulk = current.key === "perlu" && picked.length > 1;
  const pickedRows = rows.filter((row) => picked.includes(row.applicationId));

  return (
    <div className="grid min-w-0 content-start">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border px-[min(2rem,5vw)] py-4">
        <div className="grid gap-1">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
            Wawancara
          </h1>
          <p className="text-sm text-pretty text-muted-foreground tabular-nums">
            {formatCount(counts.waiting)} perlu dijadwalkan, {formatCount(counts.today)} wawancara
            hari ini
          </p>
        </div>
      </div>
      <nav
        aria-label="Daftar wawancara"
        className="flex flex-wrap gap-1 border-b border-border px-[min(2rem,5vw)] py-2"
      >
        {TABS.map((entry) => (
          <Link
            key={entry.key}
            to="/wawancara"
            search={entry.key === "perlu" ? {} : { tab: entry.key }}
            aria-current={entry.key === current.key ? "page" : undefined}
            onClick={() => {
              setPicked([]);
              setNotice(null);
            }}
            className={cn(chipClass(entry.key === current.key), "tabular-nums")}
          >
            {entry.label}{" "}
            <span
              className={cn(
                "text-muted-foreground",
                entry.key === current.key && "text-foreground/70",
              )}
            >
              {formatCount(counts[entry.count])}
            </span>
          </Link>
        ))}
      </nav>
      {notice && (
        <output className="block border-b border-border bg-success-tint px-[min(2rem,5vw)] py-2 text-sm text-success">
          {notice}
        </output>
      )}

      {open === undefined ? (
        <Empty tab={current.key} />
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] lg:h-[calc(100dvh-8.5rem)] lg:grid-cols-[21rem_minmax(0,1fr)]">
          <div className="min-w-0 border-border max-lg:border-b lg:min-h-0 lg:overflow-y-auto lg:border-r">
            {current.key === "perlu" ? (
              <WaitingList
                rows={rows}
                openId={open}
                picked={picked}
                onPick={(id, on) =>
                  setPicked((old) => (on ? [...old, id] : old.filter((each) => each !== id)))
                }
                onClear={() => setPicked([])}
              />
            ) : (
              <DayList rows={rows} openId={open} tab={current.key} more={desk.hasNextPage} />
            )}
            {desk.hasNextPage && (
              <div className="grid justify-items-center gap-1 border-b border-border px-4 py-4">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={desk.isFetchingNextPage}
                  onClick={() => void desk.fetchNextPage()}
                >
                  {desk.isFetchingNextPage ? "Memuat…" : "Tampilkan 50 lagi"}
                </Button>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatCount(rows.length)} dari {formatCount(first?.total ?? 0)}
                </span>
              </div>
            )}
          </div>
          {bulk ? (
            <div className="grid min-w-0 content-start gap-5 p-[min(2rem,5vw)] lg:min-h-0 lg:overflow-y-auto">
              <ScheduleForm
                key={picked.join()}
                targets={pickedRows}
                onSaved={(message) => {
                  setPicked([]);
                  setNotice(message);
                }}
              />
            </div>
          ) : (
            <Pane key={open} applicationId={open} onSaved={setNotice} />
          )}
        </div>
      )}
    </div>
  );
}

const EMPTY: Record<TabKey, { title: string; body: string }> = {
  perlu: {
    title: "Tidak ada yang menunggu jadwal",
    body: "Begitu panitia meloloskan berkas, pendaftarnya muncul di sini untuk dijadwalkan.",
  },
  hari: {
    title: "Tidak ada wawancara hari ini",
    body: "Jadwal yang jatuh hari ini muncul di sini, urut dari jam paling pagi.",
  },
  mendatang: {
    title: "Belum ada jadwal mendatang",
    body: "Jadwalkan pendaftar dari tab Perlu dijadwalkan.",
  },
  selesai: {
    title: "Belum ada wawancara selesai",
    body: "Setelah kamu mencatat hadir atau tidak hadir, wawancaranya pindah ke sini.",
  },
};

function Empty({ tab }: { tab: TabKey }) {
  const { title, body } = EMPTY[tab];
  return (
    <div className="grid place-items-center gap-3 p-[min(2rem,5vw)] py-20 text-center">
      <InboxIcon aria-hidden className="size-8 text-muted-foreground" />
      <div className="grid gap-1">
        <p className="font-medium">{title}</p>
        <p className="max-w-[46ch] text-sm text-pretty text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}

const MODE_LABEL: Record<InterviewMode, string> = { OFFLINE: "Tatap muka", ONLINE: "Daring" };
const MODE_ICON: Record<InterviewMode, LucideIcon> = { OFFLINE: SchoolIcon, ONLINE: MonitorIcon };

function ModeTag({ mode }: { mode: InterviewMode }) {
  const Icon = MODE_ICON[mode];
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {MODE_LABEL[mode]}
    </span>
  );
}

/** Families who never chose are interviewed at the school, as the server schedules them. */
const modeOf = (mode: InterviewMode | null) => mode ?? "OFFLINE";

function WaitingList({
  rows,
  openId,
  picked,
  onPick,
  onClear,
}: {
  rows: InterviewDeskRow[];
  openId: string;
  picked: string[];
  onPick: (id: string, on: boolean) => void;
  onClear: () => void;
}) {
  return (
    <>
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start">
        {rows.map((row) => {
          const open = row.applicationId === openId && picked.length < 2;
          return (
            <li
              key={row.applicationId}
              className={cn(
                "flex min-w-0 items-start gap-3 border-b border-border px-4 py-3 hover:bg-muted/50",
                open && "bg-muted hover:bg-muted",
              )}
            >
              <Checkbox
                className="mt-1"
                aria-label={`Pilih ${row.childName}`}
                checked={picked.includes(row.applicationId)}
                onCheckedChange={(on) => onPick(row.applicationId, on)}
              />
              <Link
                to="/wawancara"
                search={{ id: row.applicationId }}
                aria-current={open ? "true" : undefined}
                className="grid min-w-0 flex-1 gap-0.5"
              >
                <span className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate font-medium" title={row.childName}>
                    {row.childName}
                  </span>
                  <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                    {formatWaited(row.waitingSince)}
                  </span>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                  <span className="tabular-nums">{row.registrationNumber}</span>
                  <SchoolMark school={row.schoolKey} />
                  <ModeTag mode={modeOf(row.mode)} />
                  {row.pastCycle && (
                    <span className="min-w-0 truncate" title={row.pastCycle}>
                      {row.pastCycle}
                    </span>
                  )}
                </span>
                {row.missedBefore && (
                  <span className="flex items-center gap-1.5 text-sm text-warning">
                    <RotateCcwIcon aria-hidden className="size-3.5 shrink-0" />
                    Tidak hadir sebelumnya, perlu jadwal baru
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      {picked.length > 0 && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-background px-4 py-3 text-sm">
          <span className="tabular-nums">
            {picked.length === 1
              ? "1 dipilih. Pilih satu lagi untuk menjadwalkan sekaligus."
              : `${formatCount(picked.length)} dipilih, dijadwalkan sekaligus`}
          </span>
          <Button variant="ghost" size="sm" onClick={onClear}>
            Batal pilih
          </Button>
        </div>
      )}
    </>
  );
}

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE });
const longDay = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
});
const clock = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const timeOf = (iso: string) => clock.format(new Date(iso));

/** "Hari ini · Kamis, 3 Desember", so the committee never counts days itself. */
function dayHeading(iso: string) {
  const now = serverNow();
  const days = Math.round(
    (Date.parse(dayKey.format(new Date(iso))) - Date.parse(dayKey.format(now))) / 86_400_000,
  );
  const named = { [-1]: "Kemarin", 0: "Hari ini", 1: "Besok" }[days];
  const full = longDay.format(new Date(iso));
  return named ? `${named} · ${full}` : full;
}

function byDay(rows: InterviewDeskRow[]) {
  const groups: { day: string; rows: InterviewDeskRow[] }[] = [];
  for (const row of rows) {
    if (!row.interview) continue;
    const day = dayKey.format(new Date(row.interview.startsAt));
    const last = groups.at(-1);
    if (last?.day === day) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}

/** The last day may go on past the page, so its count would be too low. */
function DayList({
  rows,
  openId,
  tab,
  more,
}: {
  rows: InterviewDeskRow[];
  openId: string;
  tab: TabKey;
  more: boolean;
}) {
  const days = byDay(rows);
  return days.map(({ day, rows: dayRows }, index) => (
    <section key={day} className="grid min-w-0">
      <h2 className="sticky top-0 z-10 border-b border-border bg-muted px-4 py-2 text-sm font-semibold">
        {dayHeading(dayRows[0]!.interview!.startsAt)}
        {!(more && index === days.length - 1) && (
          <>
            {" "}
            <span className="ml-1 font-normal text-muted-foreground tabular-nums">
              {formatCount(dayRows.length)} wawancara
            </span>
          </>
        )}
      </h2>
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
        {dayRows.map((row) => (
          <li key={row.interview!.id} className="min-w-0">
            <SlotRow row={row} open={row.applicationId === openId} tab={tab} />
          </li>
        ))}
      </ul>
    </section>
  ));
}

function SlotRow({ row, open, tab }: { row: InterviewDeskRow; open: boolean; tab: TabKey }) {
  const interview = row.interview!;
  const overdue =
    interview.outcome === null && Date.parse(interview.startsAt) < serverNow().getTime();
  return (
    <Link
      to="/wawancara"
      search={{ tab, id: row.applicationId }}
      aria-current={open ? "true" : undefined}
      className={cn(
        "grid min-w-0 grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-3 border-b border-border px-4 py-3 hover:bg-muted/50",
        open && "border-l-2 border-l-primary bg-muted pl-[calc(1rem-2px)] hover:bg-muted",
      )}
    >
      <span className="pt-0.5 font-semibold tabular-nums">{timeOf(interview.startsAt)}</span>
      <span className="grid min-w-0 gap-1">
        <span className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-medium" title={row.childName}>
            {row.childName}
          </span>
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
            {row.registrationNumber}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
          <SchoolMark school={row.schoolKey} />
          <ModeTag mode={interview.mode} />
          {interview.interviewerName && (
            <span className="min-w-0 truncate" title={interview.interviewerName}>
              {interview.interviewerName}
            </span>
          )}
        </span>
        <span className="line-clamp-2 min-w-0 text-sm wrap-anywhere text-muted-foreground">
          {interview.mode === "ONLINE" ? interview.link : interview.place}
        </span>
        <Outcome outcome={interview.outcome} overdue={overdue} />
      </span>
    </Link>
  );
}

function Outcome({ outcome, overdue }: { outcome: InterviewOutcome | null; overdue: boolean }) {
  if (outcome === "ATTENDED") {
    return (
      <span className="flex items-center gap-1.5 text-sm text-success">
        <CheckIcon aria-hidden className="size-3.5 shrink-0" /> Hadir
      </span>
    );
  }
  if (outcome === "NO_SHOW") {
    return (
      <span className="flex items-center gap-1.5 text-sm text-warning">
        <CalendarXIcon aria-hidden className="size-3.5 shrink-0" /> Tidak hadir
      </span>
    );
  }
  if (!overdue) return null;
  return (
    <span className="flex items-center gap-1.5 text-sm text-warning">
      <ClockIcon aria-hidden className="size-3.5 shrink-0" /> Sudah lewat, belum dicatat
    </span>
  );
}

function Pane({
  applicationId,
  onSaved,
}: {
  applicationId: string;
  onSaved: (message: string) => void;
}) {
  const { data, isPending, isError } = useQuery(applicationInterviewsQuery(applicationId));
  const { visitor } = Route.useRouteContext();
  const [view, setView] = useState<"lihat" | "catat" | "ubah">("lihat");

  if (isError) {
    return (
      <div className="grid justify-items-start gap-3 p-[min(2rem,5vw)]">
        <p className="text-sm text-pretty">Pendaftar ini tidak ada di daftar kamu.</p>
        <Link
          to="/wawancara"
          search={{}}
          className="text-sm font-medium underline underline-offset-4"
        >
          Buka yang perlu dijadwalkan
        </Link>
      </div>
    );
  }
  if (isPending) {
    return <div className="p-[min(2rem,5vw)] text-sm text-muted-foreground">Memuat…</div>;
  }

  const live =
    data.stage === "INTERVIEW_SCHEDULED"
      ? data.interviews.find((row) => !row.replaced && row.outcome === null)
      : undefined;
  const phone = data.guardianPhone.replace(/\D/g, "");
  const canNote = visitor.kind === "staff" && visitor.staff.role !== "PRINCIPAL";

  return (
    <div className="grid min-w-0 content-start gap-5 p-[min(2rem,5vw)] lg:min-h-0 lg:overflow-y-auto">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2.5">
          <Tile name={data.childName} school={data.schoolKey} />
          <span className="grid min-w-0">
            <Link
              to="/pendaftar/$applicationId"
              params={{ applicationId }}
              className="min-w-0 truncate font-medium hover:underline"
              title={data.childName}
            >
              {data.childName}
            </Link>
            <span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              <span className="shrink-0 tabular-nums">{data.registrationNumber}</span>
              <SchoolMark school={data.schoolKey} />
            </span>
          </span>
        </span>
        <div className="flex flex-wrap gap-2">
          <a
            href={`https://wa.me/${phone}`}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <MessageCircleIcon aria-hidden /> WhatsApp wali
          </a>
          <a
            href={`tel:${data.guardianPhone}`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <PhoneIcon aria-hidden /> Telepon
          </a>
        </div>
      </div>
      <dl className="grid gap-1.5 text-sm">
        <Prop term="Wali">
          {data.guardianName} · <span className="tabular-nums">{data.guardianPhone}</span>
        </Prop>
        <Prop term="Sekolah asal">{data.schoolOfOrigin}</Prop>
        <Prop term="Cara wawancara">
          <ModeTag mode={modeOf(data.mode)} />{" "}
          <span className="text-muted-foreground">
            · {data.mode ? "pilihan keluarga" : "keluarga belum memilih"}
          </span>
        </Prop>
      </dl>
      {data.interviews.length > 0 && (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Riwayat jadwal</h2>
          <History interviews={data.interviews} />
        </section>
      )}
      {data.canAct && data.stage === "INTERVIEW_PENDING" && (
        <div className="border-t border-border pt-5">
          <ScheduleForm targets={[data]} onSaved={onSaved} />
        </div>
      )}
      {data.canAct && live && (
        <div className="border-t border-border pt-5">
          {view === "ubah" ? (
            <ScheduleForm
              targets={[data]}
              replaces={live}
              onSaved={(message) => {
                setView("lihat");
                onSaved(message);
              }}
              onCancel={() => setView("lihat")}
            />
          ) : view === "catat" ? (
            <RecordForm
              interview={live}
              onDone={(message) => {
                setView("lihat");
                onSaved(message);
              }}
              onCancel={() => setView("lihat")}
            />
          ) : (
            <Booked
              interview={live}
              onRecord={() => setView("catat")}
              onChange={() => setView("ubah")}
            />
          )}
        </div>
      )}
      <Notes data={data} canAdd={canNote && data.canAct} />
    </div>
  );
}

function Prop({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

function History({ interviews }: { interviews: InterviewRecord[] }) {
  return (
    <ol className="grid gap-1.5 text-sm">
      {interviews.map((row) => (
        <li key={row.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span
            className={cn("tabular-nums", row.replaced && "text-muted-foreground line-through")}
          >
            {dayHeading(row.startsAt).replace(/^.* · /, "")} {timeOf(row.startsAt)}
          </span>
          {row.interviewerName && (
            <span className="text-muted-foreground">{row.interviewerName}</span>
          )}
          <span
            className={cn(
              "text-xs",
              row.outcome === "NO_SHOW" && "text-warning",
              row.outcome === "ATTENDED" && "text-success",
              row.outcome === null && "text-muted-foreground",
            )}
          >
            {row.replaced
              ? "diganti"
              : row.outcome === "ATTENDED"
                ? "hadir"
                : row.outcome === "NO_SHOW"
                  ? "tidak hadir"
                  : "terjadwal"}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Booked({
  interview,
  onRecord,
  onChange,
}: {
  interview: InterviewRecord;
  onRecord: () => void;
  onChange: () => void;
}) {
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <p className="font-semibold tabular-nums">
          {dayHeading(interview.startsAt)} · {formatTime(interview.startsAt)}
        </p>
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          <ModeTag mode={interview.mode} />
          {interview.interviewerName && <span>{interview.interviewerName}</span>}
        </p>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {interview.mode === "ONLINE" ? interview.link : interview.place}
        </p>
        {interview.message && (
          <p className="text-sm text-pretty wrap-anywhere text-muted-foreground">
            Pesan ke keluarga: {interview.message}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {Date.parse(interview.startsAt) <= serverNow().getTime() && (
          <Button size="sm" onClick={onRecord}>
            <CheckIcon aria-hidden /> Catat hasil
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onChange}>
          <CalendarClockIcon aria-hidden /> Ubah jadwal
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Ubah jadwal menyimpan jadwal baru. Yang lama tetap ada di riwayat.
      </p>
    </div>
  );
}

function useInvalidateInterviews() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["interviews"] }),
      queryClient.invalidateQueries({ queryKey: ["applications"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
    ]);
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex min-w-0 items-start gap-2.5 rounded-md bg-warning-tint px-3 py-2.5 text-sm text-pretty text-warning"
    >
      <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 gap-1">{children}</div>
    </div>
  );
}

type Target = {
  applicationId: string;
  childName: string;
  mode: InterviewMode | null;
  schoolKey: SchoolKey;
};

const GAPS = [30, 45, 60] as const;

const near = (a: string, b: string) =>
  Math.abs(Date.parse(a) - Date.parse(b)) < INTERVIEW_MINUTES * 60_000;

function tomorrow() {
  return dayKey.format(new Date(serverNow().getTime() + 86_400_000));
}

const shortDay = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
});

const clashKey = (clash: Clash) => `${Date.parse(clash.at)}/${Date.parse(clash.with.startsAt)}`;

/** Two new slots can hit the same booked time, so it is listed once. "Baru" only helps beside clashes already shown. */
function refusedLines(refused: { clash: Clash; fresh: boolean }[]) {
  const lines = new Map<string, boolean>();
  for (const { clash, fresh } of refused) {
    const line = clashLine(clash.with);
    lines.set(line, (lines.get(line) ?? true) && fresh);
  }
  const anySeen = [...lines.values()].some((fresh) => !fresh);
  return [...lines].map(([line, fresh]) => ({ line, fresh: anySeen && fresh }));
}

function clashLine(slot: BusySlot) {
  return `${shortDay.format(new Date(slot.startsAt))} ${timeOf(slot.startsAt)} dengan ${slot.childName ?? "pendaftar sekolah lain"}`;
}

/**
 * One form for one child, many at once, and a reschedule. Many children take
 * slots one after another from the start time, each `gap` minutes apart.
 */
function ScheduleForm({
  targets,
  replaces,
  onSaved,
  onCancel,
}: {
  targets: Target[];
  replaces?: InterviewRecord;
  onSaved: (message: string) => void;
  onCancel?: () => void;
}) {
  const invalidate = useInvalidateInterviews();
  const { visitor } = Route.useRouteContext();
  const interviewers = useQuery(interviewersQuery);
  const self = visitor.kind === "staff" ? visitor.staff.id : "";
  const [when, setWhen] = useState(() =>
    replaces ? toWita(replaces.startsAt) : { day: tomorrow(), time: "08.00" },
  );
  const [chosen, setChosen] = useState<string | null>(replaces?.interviewerStaffId ?? null);
  const [gap, setGap] = useState<number>(30);
  const [place, setPlace] = useState(replaces?.place ?? "");
  const [link, setLink] = useState(replaces?.link ?? "");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<
    Partial<Record<"when" | "interviewer" | "place" | "link" | "form", string | undefined>>
  >({});
  const [refused, setRefused] = useState<{ clash: Clash; fresh: boolean }[] | null>(null);

  const list = (interviewers.data ?? []).filter((each) =>
    targets.every((target) => each.schoolKeys.includes(target.schoolKey)),
  );
  const offered = (id: string | null) => id !== null && list.some((each) => each.id === id);
  const interviewerId = offered(chosen) ? chosen! : offered(self) ? self : (list[0]?.id ?? "");
  const interviewerName = list.find((each) => each.id === interviewerId)?.name ?? "Pewawancara ini";
  const start = fromWita(when.day, when.time);
  const past = start !== null && Date.parse(start) < serverNow().getTime();
  const busy = useQuery({
    ...busyQuery(interviewerId, when.day),
    enabled: interviewerId !== "" && /^\d{4}-\d{2}-\d{2}$/.test(when.day),
  });

  const many = targets.length > 1;
  const online = targets.filter((target) => modeOf(target.mode) === "ONLINE");
  const offline = targets.filter((target) => modeOf(target.mode) === "OFFLINE");
  const ids = new Set(targets.map((target) => target.applicationId));
  const slots = targets.map((target, index) => ({
    target,
    at: start ? new Date(Date.parse(start) + index * gap * 60_000).toISOString() : null,
  }));
  const clashesOf = (at: string | null) =>
    at === null
      ? []
      : (busy.data ?? []).filter(
          (slot) => !(slot.applicationId && ids.has(slot.applicationId)) && near(at, slot.startsAt),
        );
  const shownClashes =
    refused?.map(({ clash }) => clash) ??
    slots.flatMap(({ at }) =>
      at === null ? [] : clashesOf(at).map((slot) => ({ at, with: slot })),
    );

  const save = useMutation({
    mutationFn: async (seen: Clash[]) => {
      const time = start ? toWita(start).time.replace(".", ":") : "";
      const common = {
        date: when.day,
        time,
        interviewerStaffId: interviewerId,
        ...(offline.length > 0 && place.trim() ? { place: place.trim() } : {}),
        ...(online.length > 0 && link.trim() ? { link: link.trim() } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
        seenClashes: seen.map((clash) => ({
          at: clash.at,
          with: { startsAt: clash.with.startsAt },
        })),
      };
      return replaces
        ? api.staff.interviews.reschedule({ interviewId: replaces.id, ...common })
        : api.staff.interviews.schedule({
            applicationIds: targets.map((target) => target.applicationId),
            gapMinutes: gap,
            ...common,
          });
    },
    onSuccess: async (result, seen) => {
      if (!result.saved) {
        const shown = new Set(seen.map(clashKey));
        setRefused(result.clashes.map((clash) => ({ clash, fresh: !shown.has(clashKey(clash)) })));
        return;
      }
      await invalidate();
      const skipped = targets.filter((target) => result.skipped.includes(target.applicationId));
      onSaved(
        replaces
          ? "Jadwal baru tersimpan. Keluarga sudah dikirimi email."
          : result.scheduled === 0
            ? `${namesOf(skipped)} sudah tidak menunggu jadwal, jadi tidak ada yang disimpan.`
            : [
                result.scheduled === 1
                  ? "Jadwal tersimpan. Keluarga sudah dikirimi email."
                  : `${formatCount(result.scheduled)} jadwal tersimpan. Tiap keluarga sudah dikirimi email.`,
                skipped.length > 0 &&
                  `${namesOf(skipped)} dilewati karena sudah tidak menunggu jadwal. Jam yang lain tetap seperti di daftar.`,
              ]
                .filter(Boolean)
                .join(" "),
      );
    },
    onError: (error) => {
      if (error instanceof ORPCError && error.code === "NEEDS_WHERE") {
        const data: unknown = error.data;
        const wantsLink =
          typeof data === "object" && data !== null && "field" in data && data.field === "link";
        // The family changed its mode after this list loaded, so the field may not be on screen yet.
        if (wantsLink ? online.length === 0 : offline.length === 0) {
          void invalidate();
          setErrors({ form: "Cara wawancara keluarga baru saja berubah. Periksa lagi isiannya." });
          return;
        }
        setErrors(wantsLink ? { link: LINK_MISSING } : { place: PLACE_MISSING });
        return;
      }
      if (error instanceof ORPCError && error.code === "IN_THE_PAST") {
        setErrors({ when: TIME_PASSED });
        return;
      }
      setErrors({
        form:
          error instanceof ORPCError && error.code === "ALREADY_HANDLED"
            ? "Jadwal ini sudah diubah staf lain. Tutup form ini untuk melihat yang terbaru."
            : "Jadwal belum tersimpan. Coba lagi.",
      });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: typeof errors = {};
    if (!start) found.when = "Pilih tanggal, lalu tulis jam seperti 08.00.";
    else if (past) found.when = TIME_PASSED;
    if (!interviewerId) found.interviewer = NO_INTERVIEWER;
    if (offline.length > 0 && !place.trim()) found.place = PLACE_MISSING;
    if (online.length > 0 && !link.trim()) found.link = LINK_MISSING;
    else if (online.length > 0 && !/^https?:\/\/\S+$/i.test(link.trim())) {
      found.link = "Tulis tautan lengkap, mulai dengan https://";
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    save.mutate(shownClashes);
  };

  const firstClash = shownClashes[0]?.with;

  return (
    <form noValidate className="grid min-w-0 content-start gap-4" onSubmit={submit}>
      <div className="grid gap-1">
        <h2 className="font-medium">
          {replaces
            ? "Ubah jadwal"
            : many
              ? `${formatCount(targets.length)} pendaftar dijadwalkan sekaligus`
              : "Jadwalkan wawancara"}
        </h2>
        {many && (
          <p className="text-sm text-pretty text-muted-foreground">
            {formatCount(offline.length)} tatap muka, {formatCount(online.length)} daring, sesuai
            pilihan keluarga.
          </p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <DateTime
          label={many ? "Mulai" : "Waktu"}
          hint="Waktu Samarinda (WITA)."
          error={errors.when ?? (past ? TIME_PASSED : undefined)}
          earliestDay={dayKey.format(serverNow())}
          value={when}
          onChange={(value) => {
            setWhen(value);
            setErrors((old) => ({ ...old, when: undefined }));
            setRefused(null);
          }}
        />
        <Field
          label="Pewawancara"
          hint={`Satu wawancara dihitung ${INTERVIEW_MINUTES} menit.`}
          error={
            errors.interviewer ??
            (interviewers.isSuccess && list.length === 0 ? NO_INTERVIEWER : undefined)
          }
        >
          <NativeSelect
            className="w-full"
            value={interviewerId}
            onChange={(event) => {
              setChosen(event.target.value);
              setErrors((old) => ({ ...old, interviewer: undefined }));
              setRefused(null);
            }}
          >
            {list.map((each) => (
              <NativeSelectOption key={each.id} value={each.id}>
                {each.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {many && (
          <Field label="Jarak" hint="Dari satu wawancara ke berikutnya.">
            <NativeSelect
              className="w-full"
              value={String(gap)}
              onChange={(event) => {
                setGap(Number(event.target.value));
                setRefused(null);
              }}
            >
              {GAPS.map((minutes) => (
                <NativeSelectOption key={minutes} value={String(minutes)}>
                  {minutes} menit
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
      </div>

      {refused ? (
        <Warning>
          <p className="font-medium">Jadwal belum tersimpan karena ada bentrok baru</p>
          <ul className="grid gap-0.5">
            {refusedLines(refused).map(({ line, fresh }) => (
              <li key={line} className="wrap-anywhere">
                {line}
                {fresh && " (baru)"}
              </li>
            ))}
          </ul>
          <p>Ganti jam atau pewawancara, atau tetap simpan kalau memang disengaja.</p>
        </Warning>
      ) : (
        firstClash && (
          <Warning>
            <p className="font-medium">{interviewerName} sudah ada jadwal di jam itu</p>
            <p className="wrap-anywhere">
              {clashLine(firstClash)}
              {shownClashes.length > 1 && `, dan ${formatCount(shownClashes.length - 1)} lagi`}.
              Ganti jam atau pewawancara, atau tetap simpan kalau memang disengaja.
            </p>
          </Warning>
        )
      )}

      {offline.length > 0 && (
        <Field
          label="Tempat"
          hint={many ? `Untuk ${formatCount(offline.length)} yang tatap muka.` : undefined}
          error={errors.place}
        >
          <Input
            value={place}
            maxLength={300}
            aria-invalid={errors.place ? true : undefined}
            onChange={(event) => setPlace(event.target.value)}
          />
        </Field>
      )}
      {online.length > 0 && (
        <Field
          label="Tautan rapat"
          hint={
            many
              ? `Untuk ${formatCount(online.length)} yang daring. Ikut di email dan halaman keluarga.`
              : "Ikut di email dan halaman keluarga."
          }
          error={errors.link}
        >
          <Input
            value={link}
            type="url"
            inputMode="url"
            maxLength={1000}
            placeholder="https://"
            aria-invalid={errors.link ? true : undefined}
            onChange={(event) => setLink(event.target.value)}
          />
        </Field>
      )}
      <Field label="Pesan untuk keluarga" hint="Boleh kosong. Keluarga membaca pesan ini.">
        <Textarea
          rows={2}
          maxLength={MESSAGE_MAX}
          value={message}
          placeholder="Misalnya: datang 15 menit lebih awal."
          onChange={(event) => setMessage(event.target.value)}
        />
      </Field>

      {many && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Jadwal yang akan tersimpan</h3>
          <ol className="grid rounded-md border border-border">
            {slots.slice(0, 8).map(({ target, at }) => {
              const hit = clashesOf(at).length > 0;
              return (
                <li
                  key={target.applicationId}
                  className={cn(
                    "flex min-w-0 items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0",
                    hit && "bg-warning-tint text-warning",
                  )}
                >
                  <span className="w-12 shrink-0 font-semibold tabular-nums">
                    {at ? timeOf(at) : "–"}
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={target.childName}>
                    {target.childName}
                  </span>
                  {hit ? (
                    <span className="shrink-0 text-xs">bentrok</span>
                  ) : (
                    <span className="shrink-0 text-muted-foreground">
                      <ModeTag mode={modeOf(target.mode)} />
                    </span>
                  )}
                </li>
              );
            })}
            {slots.length > 8 && (
              <li className="px-3 py-2 text-sm text-muted-foreground">
                dan {formatCount(slots.length - 8)} lagi
                {slots.at(-1)?.at && (
                  <>
                    {" "}
                    sampai <span className="tabular-nums">{timeOf(slots.at(-1)!.at!)}</span>
                  </>
                )}
              </li>
            )}
          </ol>
        </div>
      )}

      {errors.form && (
        <p role="alert" className="text-sm text-destructive">
          {errors.form}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={save.isPending} focusableWhenDisabled>
          {save.isPending
            ? "Menyimpan…"
            : firstClash
              ? "Tetap simpan"
              : many
                ? `Simpan ${formatCount(targets.length)} jadwal`
                : "Simpan jadwal"}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Batal
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          {replaces
            ? "Keluarga dapat email bahwa jadwalnya berubah."
            : "Keluarga langsung dapat email."}
        </span>
      </div>
    </form>
  );
}

const PLACE_MISSING = "Tulis tempatnya, supaya keluarga tahu harus datang ke mana.";
const LINK_MISSING =
  "Wawancara daring perlu tautan. Tanpa tautan, keluarga tidak tahu harus ke mana.";
const TIME_PASSED = "Jam itu sudah lewat. Pilih jam lain.";
const NO_INTERVIEWER =
  "Tidak ada pewawancara yang memegang semua sekolah ini. Pilih pendaftar dari satu sekolah saja.";

function namesOf(targets: Target[]) {
  const names = targets.slice(0, 3).map((target) => target.childName);
  const rest = targets.length - names.length;
  return rest > 0 ? `${names.join(", ")}, dan ${formatCount(rest)} lagi` : names.join(", ");
}

const RECORD_REFUSED: Partial<Record<string, string>> = {
  NOT_STARTED: "Wawancara ini belum mulai. Catat hasilnya setelah jamnya tiba.",
  ALREADY_HANDLED: "Wawancara ini sudah dicatat atau jadwalnya sudah diubah staf lain.",
  CONFLICT: "Wawancara ini sudah dicatat atau jadwalnya sudah diubah staf lain.",
};

function RecordForm({
  interview,
  onDone,
  onCancel,
}: {
  interview: InterviewRecord;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const invalidate = useInvalidateInterviews();
  const [message, setMessage] = useState("");
  // One key per answer, so a retry of Hadir is never read as a change to Tidak hadir.
  const [keys] = useState(() => ({
    ATTENDED: crypto.randomUUID(),
    NO_SHOW: crypto.randomUUID(),
  }));
  const record = useMutation({
    mutationFn: (outcome: InterviewOutcome) =>
      api.staff.interviews.recordOutcome({
        interviewId: interview.id,
        outcome,
        ...(message.trim() ? { message: message.trim() } : {}),
        idempotencyKey: keys[outcome],
      }),
    onError: (error) => {
      if (error instanceof ORPCError && ["ALREADY_HANDLED", "CONFLICT"].includes(error.code)) {
        void invalidate();
      }
    },
    onSuccess: async (_, outcome) => {
      await invalidate();
      onDone(
        outcome === "ATTENDED"
          ? "Tercatat hadir."
          : "Tercatat tidak hadir. Pendaftar ini kembali ke Perlu dijadwalkan.",
      );
    },
  });

  return (
    <div className="grid min-w-0 content-start gap-4">
      <div className="grid gap-0.5">
        <h2 className="font-medium">Kehadiran</h2>
        <p className="text-xs text-muted-foreground tabular-nums">
          Jadwal {dayHeading(interview.startsAt).replace(" · ", ", ")}{" "}
          {formatTime(interview.startsAt)}
        </p>
      </div>
      <Field label="Pesan untuk keluarga" hint="Boleh kosong. Hanya ini yang dibaca keluarga.">
        <Textarea
          rows={2}
          maxLength={MESSAGE_MAX}
          value={message}
          placeholder="Misalnya: terima kasih sudah datang tepat waktu."
          onChange={(event) => setMessage(event.target.value)}
        />
      </Field>
      {record.isError && (
        <p role="alert" className="text-sm text-destructive">
          {(record.error instanceof ORPCError && RECORD_REFUSED[record.error.code]) ||
            "Belum tercatat. Coba lagi."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={record.isPending}
          focusableWhenDisabled
          onClick={() => record.mutate("ATTENDED")}
        >
          <CheckIcon aria-hidden /> Hadir
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={record.isPending}
          focusableWhenDisabled
          onClick={() => record.mutate("NO_SHOW")}
        >
          <XIcon aria-hidden /> Tidak hadir
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Batal
        </Button>
      </div>
      <p className="text-xs text-pretty text-muted-foreground">
        Tidak hadir mengembalikan pendaftar ini ke Perlu dijadwalkan.
      </p>
    </div>
  );
}

function Notes({ data, canAdd }: { data: ApplicationInterviews; canAdd: boolean }) {
  const invalidate = useInvalidateInterviews();
  const [note, setNote] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const add = useMutation({
    mutationFn: () =>
      api.staff.applications.addNote({
        applicationId: data.applicationId,
        note: note.trim(),
        idempotencyKey,
      }),
    onSuccess: async () => {
      setNote("");
      setIdempotencyKey(crypto.randomUUID());
      await invalidate();
    },
  });
  if (!canAdd && data.notes.length === 0) return null;

  return (
    <section className="grid gap-2 border-t border-border pt-5">
      <h2 className="text-sm font-medium">Catatan internal</h2>
      {data.notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">Belum ada catatan.</p>
      ) : (
        <ol className="grid gap-3">
          {data.notes.map((entry) => (
            <li
              key={`${entry.at}${entry.text}`}
              className="grid gap-1 rounded-md bg-warning-tint px-3 py-2.5"
            >
              <p className="text-sm text-pretty wrap-anywhere whitespace-pre-line text-warning">
                {entry.text}
              </p>
              <p className="text-xs text-warning/80 tabular-nums">
                {entry.author ?? "Panitia"} · {dayHeading(entry.at).replace(" · ", ", ")}{" "}
                {timeOf(entry.at)}
              </p>
            </li>
          ))}
        </ol>
      )}
      {canAdd && (
        <form
          className="grid gap-2 rounded-md border border-border p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring"
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim()) add.mutate();
          }}
        >
          <Textarea
            aria-label="Catatan untuk panitia"
            placeholder="Tulis catatan untuk panitia…"
            rows={3}
            maxLength={NOTE_MAX}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="min-h-16 resize-none border-0 bg-transparent p-0 outline-none focus-visible:outline-none dark:bg-transparent"
          />
          {add.isError && (
            <p role="alert" className="text-sm text-destructive">
              Catatan belum tersimpan. Coba lagi.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <LockIcon aria-hidden className="size-3 shrink-0" /> Keluarga tidak melihat catatan.
              Catatan yang tersimpan tidak bisa diubah.
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={add.isPending || !note.trim()}
              focusableWhenDisabled
            >
              {add.isPending ? "Menyimpan…" : "Simpan catatan"}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

import { serverNow } from "@mbs/api-client/http";
import { ORPCError } from "@mbs/api-client/rpc";
import type {
  ApplicationDecision,
  Decision,
  DecisionBoard,
  DecisionRow,
  DecisionTab,
} from "@mbs/api-contract";
import { TIME_ZONE } from "@mbs/school-config/format";
import { Button } from "@mbs/ui/components/button";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  AlertTriangleIcon,
  CheckIcon,
  EyeIcon,
  InboxIcon,
  LockIcon,
  MegaphoneIcon,
  MonitorIcon,
  SchoolIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { chipClass, SchoolMark, Tile } from "../committee-ui.tsx";
import { formatCount } from "../format.ts";
import { api, applicationDecisionQuery, decisionBoardQuery } from "../staff.ts";

const TABS = [
  { key: "belum", tab: "UNDECIDED", label: "Belum diputuskan", count: "undecided" },
  { key: "diterima", tab: "ACCEPTED", label: "Diterima", count: "accepted" },
  { key: "tidak", tab: "NOT_ACCEPTED", label: "Tidak diterima", count: "notAccepted" },
] as const satisfies readonly {
  key: string;
  tab: DecisionTab;
  label: string;
  count: keyof DecisionBoard["counts"];
}[];

type TabKey = (typeof TABS)[number]["key"];
type BoardSearch = { tab?: TabKey | undefined; id?: string | undefined };

export const Route = createFileRoute("/_app/keputusan")({
  validateSearch: ({ tab, id }: Record<string, unknown>): BoardSearch => ({
    tab: TABS.find((entry) => entry.key === tab)?.key,
    id: typeof id === "string" ? id : undefined,
  }),
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: ({ context: { queryClient }, deps }) =>
    queryClient.ensureInfiniteQueryData(decisionBoardQuery(tabOf(deps.tab).tab)),
  head: () => ({ meta: [{ title: "Keputusan · Panitia PPDB" }] }),
  component: Board,
});

function tabOf(key: TabKey | undefined) {
  return TABS.find((entry) => entry.key === key) ?? TABS[0];
}

const LABEL: Record<Decision, string> = { ACCEPTED: "Diterima", NOT_ACCEPTED: "Tidak diterima" };
const ICON: Record<Decision, LucideIcon> = { ACCEPTED: CheckIcon, NOT_ACCEPTED: XIcon };

const clock = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayMonth = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
});
const longDay = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const shortWhen = (iso: string) =>
  `${dayMonth.format(new Date(iso))} ${clock.format(new Date(iso))}`;
const longWhen = (iso: string) =>
  `${longDay.format(new Date(iso))}, ${clock.format(new Date(iso))} WITA`;

function untilPublish(publishAt: string) {
  const minutes = Math.max(1, Math.ceil((Date.parse(publishAt) - serverNow().getTime()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days} hari ${hours} jam lagi`;
  if (hours > 0) return `${hours} jam ${minutes % 60} menit lagi`;
  return `${minutes} menit lagi`;
}

const hasPassed = (iso: string) => Date.parse(iso) <= serverNow().getTime();

function Board() {
  const search = Route.useSearch();
  const current = tabOf(search.tab);
  const board = useInfiniteQuery(decisionBoardQuery(current.tab));
  const rows = board.data?.pages.flatMap((page) => page.rows) ?? [];
  const first = board.data?.pages[0];
  const counts = first?.counts;
  const open = search.id ?? rows[0]?.applicationId;
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="grid min-w-0 content-start">
      <div className="grid gap-2 border-b border-border px-[min(2rem,5vw)] py-4">
        <div className="grid gap-1">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
            Keputusan
          </h1>
          {counts && (
            <p className="text-sm text-pretty text-muted-foreground tabular-nums">
              {`${formatCount(counts.undecided)} belum diputuskan, ${formatCount(counts.accepted + counts.notAccepted)} sudah diputuskan, ${formatCount(counts.published)} diumumkan`}
              {counts.notInterviewed > 0 &&
                ` · ${formatCount(counts.notInterviewed)} lagi belum diwawancara`}
            </p>
          )}
        </div>
        {first?.publishAt && (
          <PublishLine publishAt={first.publishAt} emailed={first.counts.emailed} />
        )}
      </div>
      <nav
        aria-label="Daftar keputusan"
        className="flex flex-wrap gap-1 border-b border-border px-[min(2rem,5vw)] py-2"
      >
        {TABS.map((entry) => (
          <Link
            key={entry.key}
            to="/keputusan"
            search={entry.key === "belum" ? {} : { tab: entry.key }}
            aria-current={entry.key === current.key ? "page" : undefined}
            onClick={() => setNotice(null)}
            className={cn(chipClass(entry.key === current.key), "tabular-nums")}
          >
            {entry.label}{" "}
            <span
              className={cn(
                "text-muted-foreground",
                entry.key === current.key && "text-foreground/70",
              )}
            >
              {formatCount(counts?.[entry.count] ?? 0)}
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
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] lg:h-[calc(100dvh-10.75rem)] lg:grid-cols-[22rem_minmax(0,1fr)]">
          <div className="min-w-0 border-border max-lg:max-h-[24rem] max-lg:overflow-y-auto max-lg:border-b lg:min-h-0 lg:overflow-y-auto lg:border-r">
            <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start">
              {rows.map((row) => (
                <BoardRow
                  key={row.applicationId}
                  row={row}
                  tab={current.key}
                  open={row.applicationId === open}
                />
              ))}
            </ul>
            {board.hasNextPage && (
              <div className="grid justify-items-center gap-1 border-b border-border px-4 py-4">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={board.isFetchingNextPage}
                  onClick={() => void board.fetchNextPage()}
                >
                  {board.isFetchingNextPage ? "Memuat…" : "Tampilkan 50 lagi"}
                </Button>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatCount(rows.length)} dari {formatCount(first?.total ?? 0)}
                </span>
              </div>
            )}
          </div>
          <Pane key={open} applicationId={open} onSaved={setNotice} />
        </div>
      )}
    </div>
  );
}

function PublishLine({ publishAt, emailed }: { publishAt: string; emailed: number }) {
  const passed = hasPassed(publishAt);
  const Icon = passed ? LockIcon : MegaphoneIcon;
  return (
    <p className="flex min-w-0 items-start gap-2 text-sm text-pretty">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        {passed ? "Sudah diumumkan" : "Diumumkan"}{" "}
        <span className="font-medium">{longWhen(publishAt)}</span>{" "}
        <span className="text-muted-foreground tabular-nums">
          ·{" "}
          {passed
            ? `${formatCount(emailed)} keluarga sudah menerima email`
            : untilPublish(publishAt)}
        </span>
      </span>
    </p>
  );
}

const EMPTY: Record<TabKey, { title: string; body: string }> = {
  belum: {
    title: "Tidak ada yang menunggu keputusan",
    body: "Begitu wawancara dicatat hadir, pendaftarnya muncul di sini.",
  },
  diterima: {
    title: "Belum ada yang diterima",
    body: "Pendaftar yang kamu terima muncul di sini.",
  },
  tidak: {
    title: "Belum ada yang tidak diterima",
    body: "Pendaftar yang tidak kamu terima muncul di sini.",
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

function BoardRow({ row, tab, open }: { row: DecisionRow; tab: TabKey; open: boolean }) {
  return (
    <li className="min-w-0 border-b border-border">
      <Link
        to="/keputusan"
        search={{ ...(tab === "belum" ? {} : { tab }), id: row.applicationId }}
        aria-current={open ? "true" : undefined}
        className={cn(
          "grid min-w-0 gap-0.5 px-4 py-3 hover:bg-muted/50",
          open && "border-l-2 border-l-primary bg-muted pl-[calc(1rem-2px)] hover:bg-muted",
        )}
      >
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
          {row.interviewedAt && (
            <span className="tabular-nums">Wawancara {shortWhen(row.interviewedAt)}</span>
          )}
          {row.noteCount > 0 && (
            <span className="tabular-nums">{formatCount(row.noteCount)} catatan</span>
          )}
          {row.pastCycle && (
            <span className="min-w-0 truncate" title={row.pastCycle}>
              {row.pastCycle}
            </span>
          )}
          {row.published && (
            <span className="inline-flex items-center gap-1">
              <LockIcon aria-hidden className="size-3.5" /> Diumumkan
            </span>
          )}
        </span>
        {row.latestNote && (
          <span className="line-clamp-1 text-sm wrap-anywhere text-muted-foreground">
            {row.latestNote}
          </span>
        )}
      </Link>
    </li>
  );
}

function Pane({
  applicationId,
  onSaved,
}: {
  applicationId: string;
  onSaved: (message: string) => void;
}) {
  const { data, isPending, isError } = useQuery(applicationDecisionQuery(applicationId));

  if (isError) {
    return (
      <div className="grid justify-items-start gap-3 p-[min(2rem,5vw)]">
        <p className="text-sm text-pretty">Pendaftar ini tidak ada di daftar kamu.</p>
        <Link
          to="/keputusan"
          search={{}}
          className="text-sm font-medium underline underline-offset-4"
        >
          Buka yang belum diputuskan
        </Link>
      </div>
    );
  }
  if (isPending) {
    return <div className="p-[min(2rem,5vw)] text-sm text-muted-foreground">Memuat…</div>;
  }

  return (
    <div className="grid min-w-0 content-start gap-5 p-[min(2rem,5vw)] lg:min-h-0 lg:overflow-y-auto">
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
      <Facts data={data} />
      <section className="grid gap-3 border-t border-border pt-5">
        <h2 className="font-medium">Keputusan</h2>
        <DecisionArea data={data} onSaved={onSaved} />
      </section>
      <History data={data} />
    </div>
  );
}

function Facts({ data }: { data: ApplicationDecision }) {
  const { interview, documents } = data;
  const ModeIcon = interview?.mode === "ONLINE" ? MonitorIcon : SchoolIcon;
  return (
    <div className="grid min-w-0 gap-4">
      <dl className="grid gap-1.5 text-sm">
        <Prop term="Wawancara">
          {interview ? (
            <span className="inline-flex flex-wrap items-center gap-x-2">
              <span className="inline-flex items-center gap-1 text-success">
                <CheckIcon aria-hidden className="size-3.5" /> Hadir
              </span>
              <span className="tabular-nums">{shortWhen(interview.startsAt)}</span>
              {interview.interviewerName && (
                <span className="text-muted-foreground">· {interview.interviewerName}</span>
              )}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                · <ModeIcon aria-hidden className="size-3.5" />
                {interview.mode === "ONLINE" ? "Daring" : "Tatap muka"}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">Hadir, jadwalnya tidak tercatat</span>
          )}
        </Prop>
        <Prop term="Dokumen">
          <span className="tabular-nums">
            {formatCount(documents.verified)} dari {formatCount(documents.total)} terverifikasi
          </span>
          {documents.fixes > 0 && (
            <span className="text-muted-foreground">
              {" "}
              · {formatCount(documents.fixes)} sempat diperbaiki
            </span>
          )}
        </Prop>
        <Prop term="Seleksi berkas">
          Lolos
          {data.screenedAt && (
            <span className="text-muted-foreground">
              {" "}
              · {data.screenedBy ? `${data.screenedBy}, ` : ""}
              <span className="tabular-nums">{shortWhen(data.screenedAt)}</span>
            </span>
          )}
        </Prop>
        <Prop term="Sekolah asal">{data.schoolOfOrigin}</Prop>
        <Prop term="Wali">
          {data.guardianName} · <span className="tabular-nums">{data.guardianPhone}</span>
        </Prop>
      </dl>
      <section className="grid gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          Catatan internal
          <span className="font-normal text-muted-foreground tabular-nums">
            {formatCount(data.notes.length)}
          </span>
        </h3>
        {data.notes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Tidak ada catatan.</p>
        ) : (
          <ol className="grid gap-2">
            {data.notes.map((note) => (
              <li
                key={`${note.at}${note.text}`}
                className="grid gap-0.5 rounded-md bg-warning-tint px-3 py-2"
              >
                <p className="text-sm text-pretty wrap-anywhere whitespace-pre-line text-warning">
                  {note.text}
                </p>
                <p className="text-xs text-warning/80 tabular-nums">
                  {note.author ?? "Panitia"} · {shortWhen(note.at)}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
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

const codeOf = (error: unknown) => (error instanceof ORPCError ? error.code : null);

const REFUSED: Partial<Record<string, string>> = {
  CONFLICT:
    "Keputusan ini baru saja diubah panitia lain. Lihat yang terbaru di riwayat, lalu pilih lagi.",
  ALREADY_HANDLED:
    "Pendaftar ini sudah tidak menunggu keputusan, misalnya karena keluarga membatalkannya.",
  FORBIDDEN: "Akun kamu hanya bisa melihat keputusan.",
};

/**
 * A first decision before the publish time saves on click. A change, or any
 * decision once the publish time has passed, asks first: the second tells the
 * family at once.
 */
function DecisionArea({
  data,
  onSaved,
}: {
  data: ApplicationDecision;
  onSaved: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const current = data.decisions[0];
  const [pending, setPending] = useState<Decision | null>(null);
  const [late, setLate] = useState(() => hasPassed(data.publishAt));
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const save = useMutation({
    mutationFn: (decision: Decision) =>
      api.staff.decisions.decide({
        applicationId: data.applicationId,
        decision,
        replaces: current?.decision ?? null,
        publishNow: late,
        idempotencyKey,
      }),
    onSuccess: async ({ published }, decision) => {
      setIdempotencyKey(crypto.randomUUID());
      onSaved(
        published
          ? `${data.childName}: ${LABEL[decision]}, sudah diumumkan. Keluarga dikirimi email.`
          : `${data.childName}: ${LABEL[decision]}, tersimpan.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["decisions"] });
      await queryClient.invalidateQueries({ queryKey: ["applications"] });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      await queryClient.invalidateQueries({ queryKey: ["reregistration"] });
    },
    onError: async (error, decision) => {
      const code = codeOf(error);
      if (code === "PUBLISH_TIME_PASSED") {
        setLate(true);
        setPending(decision);
      }
      if (code === "PUBLISHED" || code === "CONFLICT" || code === "ALREADY_HANDLED") {
        setPending(null);
        setIdempotencyKey(crypto.randomUUID());
        await queryClient.invalidateQueries({ queryKey: ["decisions"] });
      }
    },
  });

  if (data.publishedAt && current)
    return <Locked decision={current.decision} at={data.publishedAt} />;
  if (!data.canDecide) {
    return (
      <div className="grid gap-1.5">
        <OutcomeText decision={current?.decision} className="font-medium" />
        {current && (
          <p className="text-sm text-muted-foreground">
            {current.by ?? "Panitia"} ·{" "}
            <span className="tabular-nums">{shortWhen(current.at)}</span>
          </p>
        )}
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <EyeIcon aria-hidden className="size-3.5 shrink-0" /> Kepala sekolah hanya melihat.
          Keputusan diambil panitia.
        </p>
      </div>
    );
  }

  const choose = (decision: Decision) => {
    save.reset();
    if (decision === current?.decision) return setPending(null);
    if (!current && !late && !hasPassed(data.publishAt)) return save.mutate(decision);
    if (hasPassed(data.publishAt)) setLate(true);
    setPending(decision);
  };
  const shown = pending ?? (save.isPending ? save.variables : undefined) ?? current?.decision;
  const refused = save.isError ? codeOf(save.error) : null;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <fieldset className="flex max-w-sm min-w-0 gap-1.5">
        <legend className="sr-only">Keputusan</legend>
        {(["ACCEPTED", "NOT_ACCEPTED"] as const).map((decision) => (
          <Choice
            key={decision}
            decision={decision}
            on={shown === decision}
            disabled={save.isPending}
            onClick={() => choose(decision)}
          />
        ))}
      </fieldset>
      {pending && current && !late && (
        <Notice>
          <p className="font-medium">
            Ubah dari {LABEL[current.decision]} ke {LABEL[pending]}?
          </p>
          <p>Keputusan lama tetap ada di riwayat. Keluarga hanya melihat yang terakhir.</p>
        </Notice>
      )}
      {pending && late && (
        <Notice>
          <p className="font-medium">Pengumuman sudah lewat</p>
          <p>Keputusan ini langsung diumumkan. Keluarga menerima email begitu kamu menyimpannya.</p>
        </Notice>
      )}
      {refused && refused !== "PUBLISH_TIME_PASSED" && (
        <p role="alert" className="text-sm text-pretty text-destructive">
          {REFUSED[refused] ?? "Keputusan belum tersimpan. Coba lagi."}
        </p>
      )}
      {pending ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={save.isPending}
            focusableWhenDisabled
            onClick={() =>
              save.mutate(pending, {
                onSuccess: () => setPending(null),
              })
            }
          >
            {save.isPending ? "Menyimpan…" : late ? "Simpan dan umumkan" : "Simpan perubahan"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              save.reset();
              setPending(null);
            }}
          >
            Batal
          </Button>
        </div>
      ) : (
        <p className="text-xs text-pretty text-muted-foreground">
          {current
            ? "Masih bisa diubah sampai pengumuman. Perubahan tercatat di riwayat."
            : late
              ? "Pengumuman sudah lewat, jadi keputusan ini langsung diumumkan setelah kamu konfirmasi."
              : `Tersimpan begitu dipilih. Keluarga melihat hasilnya ${shortWhen(data.publishAt)} WITA.`}
        </p>
      )}
    </div>
  );
}

/** Colour only repeats the label and the icon, so the choice never rests on colour alone. */
function Choice({
  decision,
  on,
  disabled,
  onClick,
}: {
  decision: Decision;
  on: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const Icon = ICON[decision];
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md border border-border px-3 text-[0.8rem] font-medium whitespace-nowrap hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60",
        on &&
          decision === "ACCEPTED" &&
          "border-success bg-success-tint text-success ring-1 ring-success hover:bg-success-tint",
        on &&
          decision === "NOT_ACCEPTED" &&
          "border-foreground bg-muted text-foreground ring-1 ring-foreground hover:bg-muted",
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      {LABEL[decision]}
    </button>
  );
}

function OutcomeText({
  decision,
  className,
}: {
  decision: Decision | undefined;
  className?: string;
}) {
  if (!decision) {
    return <span className={cn("text-muted-foreground", className)}>Belum diputuskan</span>;
  }
  const Icon = ICON[decision];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5",
        decision === "ACCEPTED" ? "text-success" : "text-foreground",
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {LABEL[decision]}
    </span>
  );
}

function Locked({ decision, at }: { decision: Decision; at: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 rounded-md bg-muted px-3 py-2.5 text-sm text-pretty">
      <LockIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 gap-1">
        <p>
          <span className="font-medium">{LABEL[decision]}</span>, sudah diumumkan{" "}
          <span className="tabular-nums">{shortWhen(at)}</span>.
        </p>
        <p className="text-muted-foreground">
          Keluarga sudah menerima hasilnya, jadi keputusan ini tidak bisa diubah lagi.
        </p>
      </div>
    </div>
  );
}

/** Said before saving, never after: the family may read the result the moment it is saved. */
function Notice({ children }: { children: ReactNode }) {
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

function History({ data }: { data: ApplicationDecision }) {
  if (data.decisions.length === 0) return null;
  return (
    <section className="grid gap-1.5">
      <h3 className="text-sm font-medium">Riwayat keputusan</h3>
      <ol className="grid gap-1 text-sm">
        {data.decisions.map((row, index) => (
          <li key={row.at} className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
            <span className={cn(index > 0 && "text-muted-foreground line-through")}>
              {LABEL[row.decision]}
            </span>
            <span className="text-muted-foreground">
              {row.by ?? "Panitia"} · <span className="tabular-nums">{shortWhen(row.at)}</span>
            </span>
            {index > 0 && <span className="text-xs text-muted-foreground">diganti</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

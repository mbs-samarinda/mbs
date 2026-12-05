import {
  partsMissing,
  type PartState,
  type ReregistrationBoard,
  type ReregistrationPart,
  type ReregistrationRow,
} from "@mbs/api-contract";
import { isSchoolKey, SCHOOL_KEYS, type SchoolKey } from "@mbs/school-config";
import { formatDayAndMonth } from "@mbs/school-config/format";
import { Button } from "@mbs/ui/components/button";
import { Checkbox } from "@mbs/ui/components/checkbox";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { AlertCircleIcon, CheckIcon, DownloadIcon, InboxIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { chipClass, schoolMarkClass, schoolShortName } from "../committee-ui.tsx";
import { formatCount } from "../format.ts";
import { api, reregistrationBoardQuery } from "../staff.ts";

type BoardSearch = { sekolah?: SchoolKey | undefined };

export const Route = createFileRoute("/_app/daftar-ulang")({
  validateSearch: ({ sekolah }: Record<string, unknown>): BoardSearch => ({
    sekolah: typeof sekolah === "string" && isSchoolKey(sekolah) ? sekolah : undefined,
  }),
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(reregistrationBoardQuery),
  head: () => ({ meta: [{ title: "Daftar ulang · Panitia PPDB" }] }),
  component: Board,
});

const PARTS: { part: ReregistrationPart; label: string }[] = [
  { part: "PAYMENT", label: "Pembayaran" },
  { part: "DOCUMENTS", label: "Dokumen" },
  { part: "AGREEMENT", label: "Ketentuan" },
];

/** What stops enrolling, in the words a staff member would fix it by. */
const MISSING: Record<ReregistrationPart, string> = {
  PAYMENT: "pembayaran belum sesuai",
  DOCUMENTS: "dokumen belum semua sesuai",
  AGREEMENT: "ketentuan belum disetujui keluarga",
};

const NOT_SET: Record<ReregistrationPart, string> = {
  PAYMENT: "biaya belum diatur sekolah",
  DOCUMENTS: "dokumen belum diatur sekolah",
  AGREEMENT: "ketentuan belum ditulis sekolah",
};

const list = new Intl.ListFormat("id-ID", { type: "conjunction" });

const ready = (row: ReregistrationRow) =>
  row.enrolledAt === null && partsMissing(row.parts).length === 0;

function Board() {
  const { data: board } = useSuspenseQuery(reregistrationBoardQuery);
  const search = Route.useSearch();
  const school =
    board.schools.find((one) => one.schoolKey === search.sekolah) ??
    board.schools.find((one) => one.accepted > 0) ??
    board.schools[0];
  const rows = board.rows.filter((row) => row.schoolKey === school?.schoolKey);

  return (
    <div className="grid min-w-0 content-start">
      <div className="grid gap-1 border-b border-border px-[min(2rem,5vw)] py-4">
        <h1 className="text-2xl font-semibold">Daftar ulang</h1>
        {school && (
          <p className="text-sm text-pretty text-muted-foreground tabular-nums">
            {formatCount(school.accepted)} diterima, {formatCount(school.enrolled)} sudah jadi siswa
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-[min(2rem,5vw)] py-2">
        <nav aria-label="Sekolah" className="flex flex-wrap gap-1">
          {SCHOOL_KEYS.filter((key) => board.schools.some((one) => one.schoolKey === key)).map(
            (key) => {
              const counts = board.schools.find((one) => one.schoolKey === key)!;
              return (
                <Link
                  key={key}
                  to="/daftar-ulang"
                  search={{ sekolah: key }}
                  aria-current={key === school?.schoolKey ? "page" : undefined}
                  className={cn(
                    chipClass(key === school?.schoolKey),
                    "inline-flex min-h-9 items-center gap-1.5 tabular-nums",
                  )}
                >
                  <span aria-hidden className={cn("size-2 rounded-[2px]", schoolMarkClass(key))} />
                  {schoolShortName(key)}{" "}
                  <span className="text-muted-foreground">{formatCount(counts.accepted)}</span>
                </Link>
              );
            },
          )}
        </nav>
        {school && <Export schoolKey={school.schoolKey} count={school.enrolled} />}
      </div>
      {rows.length === 0 ? (
        <p className="px-[min(2rem,5vw)] py-8 text-pretty text-muted-foreground">
          Belum ada anak yang diterima di sekolah ini.
        </p>
      ) : (
        <Table key={school?.schoolKey} rows={rows} board={board} />
      )}
    </div>
  );
}

function Export({ schoolKey, count }: { schoolKey: SchoolKey; count: number }) {
  const download = useMutation({
    mutationFn: () => api.staff.reregistration.exportEnrolled({ schoolKey }),
    onSuccess: ({ csv, fileName }) => {
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      // Safari cancels a download whose address is revoked in the same tick.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {download.isError && (
        <span role="alert" className="text-sm text-destructive">
          Belum terunduh. Coba lagi.
        </span>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={count === 0 || download.isPending}
        focusableWhenDisabled
        onClick={() => download.mutate()}
      >
        <DownloadIcon aria-hidden /> Unduh CSV · {formatCount(count)} siswa
      </Button>
    </div>
  );
}

function Table({ rows, board }: { rows: ReregistrationRow[]; board: ReregistrationBoard }) {
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState(0);
  const readyRows = rows.filter(ready);
  const chosen = readyRows.filter((row) => picked.has(row.applicationId));

  const enroll = useMutation({
    mutationFn: (applicationIds: string[]) =>
      api.staff.reregistration.enroll({ applicationIds, idempotencyKey: crypto.randomUUID() }),
    onMutate: () => setRefused(0),
    onSuccess: async (result) => {
      setPicked(new Set());
      setRefused(result.refused.length);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: reregistrationBoardQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["applications"] }),
      ]);
    },
  });
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  return (
    <>
      {board.canEnroll && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/50 px-[min(2rem,5vw)] py-2 text-sm">
          <span className="tabular-nums">
            {formatCount(readyRows.length)} siap diresmikan, {formatCount(chosen.length)} dipilih
          </span>
          {readyRows.length > chosen.length && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPicked(new Set(readyRows.map((row) => row.applicationId)))}
            >
              Pilih semua yang siap
            </Button>
          )}
          <Button
            size="sm"
            disabled={chosen.length === 0 || enroll.isPending}
            focusableWhenDisabled
            onClick={() => enroll.mutate(chosen.map((row) => row.applicationId))}
          >
            <CheckIcon aria-hidden /> Resmikan {formatCount(chosen.length)} siswa
          </Button>
          {enroll.isError && (
            <span role="alert" className="text-destructive">
              Belum diresmikan. Coba lagi.
            </span>
          )}
          {refused > 0 && (
            <output className="text-warning">
              {formatCount(refused)} anak belum bisa diresmikan karena datanya berubah.
            </output>
          )}
        </div>
      )}
      {/* Wide: one row per child. Narrow: the same rows stack, never scroll sideways. */}
      <ul className="grid min-w-0 text-sm">
        {/* Each cell names its part itself, so the header is only for eyes. */}
        <li
          aria-hidden
          className="grid grid-cols-[2rem_minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_8.5rem] items-center gap-3 border-b border-border px-[min(2rem,5vw)] py-2 text-xs text-muted-foreground max-lg:hidden"
        >
          <span />
          <span>Anak</span>
          {PARTS.map(({ part, label }) => (
            <span key={part}>{label}</span>
          ))}
        </li>
        {rows.map((row) => (
          <Row
            key={row.applicationId}
            row={row}
            canEnroll={board.canEnroll}
            picked={picked.has(row.applicationId)}
            onPick={(on) => toggle(row.applicationId, on)}
            onEnroll={() => enroll.mutate([row.applicationId])}
            pending={enroll.isPending}
          />
        ))}
      </ul>
    </>
  );
}

function Row({
  row,
  canEnroll,
  picked,
  onPick,
  onEnroll,
  pending,
}: {
  row: ReregistrationRow;
  canEnroll: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onEnroll: () => void;
  pending: boolean;
}) {
  const missing = partsMissing(row.parts).map((part) =>
    row.parts[part] === "UNAVAILABLE" ? NOT_SET[part] : MISSING[part],
  );
  const whyId = `belum-${row.applicationId}`;
  return (
    <li className="grid grid-cols-[2rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 border-b border-border px-[min(2rem,5vw)] py-2.5 lg:grid-cols-[2rem_minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_8.5rem] lg:items-center">
      <span className="pt-0.5 lg:pt-0">
        {canEnroll && row.enrolledAt === null && (
          <Checkbox
            aria-label={`Pilih ${row.childName}`}
            checked={picked}
            disabled={missing.length > 0}
            onCheckedChange={(on) => onPick(on)}
          />
        )}
      </span>
      <span className="grid min-w-0">
        <Link
          to="/pendaftar/$applicationId"
          params={{ applicationId: row.applicationId }}
          className="font-medium wrap-anywhere hover:underline lg:truncate"
          title={row.childName}
        >
          {row.childName}
        </Link>
        <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">
          {row.registrationNumber} · Wali {row.guardianName}
          {row.pastCycle && ` · ${row.pastCycle}`}
        </span>
      </span>
      {PARTS.map(({ part, label }) => (
        <span key={part} className="col-start-2 min-w-0 lg:col-start-auto">
          <PartCell row={row} part={part} label={label} />
        </span>
      ))}
      <span className="col-start-2 grid gap-1 lg:col-start-auto lg:justify-items-end">
        {row.enrolledAt ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CheckIcon aria-hidden className="size-3.5" /> Jadi siswa
          </span>
        ) : (
          canEnroll && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={missing.length > 0 || pending}
                focusableWhenDisabled
                aria-describedby={missing.length > 0 ? whyId : undefined}
                className="peer w-fit disabled:pointer-events-auto data-disabled:pointer-events-auto"
                onClick={onEnroll}
              >
                Resmikan
              </Button>
              {missing.length > 0 && (
                // Hover-only on a wide screen with a mouse, where every row showing
                // it would crowd the table. A finger cannot hover, so elsewhere it stays.
                <span
                  id={whyId}
                  className="text-xs text-pretty text-muted-foreground lg:max-w-48 lg:text-right lg:pointer-fine:hidden lg:pointer-fine:peer-hover:block lg:pointer-fine:peer-focus-visible:block"
                >
                  Belum bisa: {list.format(missing)}.
                </span>
              )}
            </>
          )
        )}
      </span>
    </li>
  );
}

/** A part waiting for a check links to the desk that checks it. */
function PartCell({
  row,
  part,
  label,
}: {
  row: ReregistrationRow;
  part: ReregistrationPart;
  label: string;
}) {
  const state = row.parts[part];
  const content = (
    <>
      <span className="text-muted-foreground lg:sr-only">{label}:</span>
      <Mark state={state}>{partText(part, row)}</Mark>
    </>
  );
  const link = "inline-flex flex-wrap gap-x-1.5 font-medium underline underline-offset-4";
  if (state === "SENT" && part === "PAYMENT" && row.waitingPaymentId) {
    return (
      <Link to="/pembayaran" search={{ bukti: row.waitingPaymentId }} className={link}>
        {content}
      </Link>
    );
  }
  if (state === "SENT" && part === "DOCUMENTS") {
    return (
      <Link to="/dokumen" search={{ berkas: row.applicationId }} className={link}>
        {content}
      </Link>
    );
  }
  return (
    <span className="grid gap-0.5">
      <span className="inline-flex flex-wrap gap-x-1.5">{content}</span>
      {part === "AGREEMENT" && row.accepted && (
        <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">
          {row.accepted.typedName} · versi {row.accepted.version} ·{" "}
          {formatDayAndMonth(row.accepted.at)}
        </span>
      )}
    </span>
  );
}

function partText(part: ReregistrationPart, { parts, documents }: ReregistrationRow) {
  const state = parts[part];
  if (part === "AGREEMENT") {
    if (state === "DONE") return "Disetujui";
    return state === "UNAVAILABLE" ? "Ketentuan belum ditulis" : "Belum disetujui";
  }
  if (part === "DOCUMENTS") {
    if (state === "SENT") return `${formatCount(documents.waiting)} perlu dicek`;
    if (state === "DONE") {
      return documents.asked === 0
        ? "Tidak diminta"
        : `${formatCount(documents.verified)} dari ${formatCount(documents.asked)} sesuai`;
    }
    if (state === "UNAVAILABLE") return "Dokumen belum diatur";
    return state === "RETURNED" ? "Menunggu perbaikan" : "Belum dikirim";
  }
  return {
    DUE: "Belum dikirim",
    SENT: "Perlu dicek",
    RETURNED: "Menunggu bukti baru",
    DONE: "Sesuai",
    UNAVAILABLE: "Biaya belum diatur",
  }[state];
}

/** An icon beside every state, so none is told by color alone. */
function Mark({ state, children }: { state: PartState; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1",
        state === "DONE" && "text-success",
        state === "SENT" && "text-warning",
      )}
    >
      {state === "DONE" && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
      {state === "SENT" && <InboxIcon aria-hidden className="size-3.5 shrink-0" />}
      {state === "RETURNED" && <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />}
      {(state === "DUE" || state === "UNAVAILABLE") && (
        <span
          aria-hidden
          className="size-3.5 shrink-0 rounded-full border border-dashed border-current"
        />
      )}
      {children}
    </span>
  );
}

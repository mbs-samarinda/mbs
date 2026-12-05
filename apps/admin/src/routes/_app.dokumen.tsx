import { ORPCError } from "@mbs/api-client/rpc";
import {
  COMMAND_PAYLOADS,
  type ApplicationToReview,
  type DocumentDecision,
  type DocumentToReview,
  type WaitingApplication,
} from "@mbs/api-contract";
import { DOCUMENT_LABELS } from "@mbs/school-config";
import { Button } from "@mbs/ui/components/button";
import { Textarea } from "@mbs/ui/components/textarea";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import {
  CheckIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ImageIcon,
  InboxIcon,
  InfoIcon,
  MessageCircleIcon,
  MonitorIcon,
  RotateCwIcon,
  SchoolIcon,
  UndoIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { SchoolMark } from "../committee-ui.tsx";
import { formatBytes, formatCount, formatShortDateTime, formatWaited } from "../format.ts";
import { api, applicationDocumentsQuery, waitingDocumentsQuery } from "../staff.ts";

const REASON_MAX = COMMAND_PAYLOADS.REQUEST_DOCUMENT_FIX.shape.reason.maxLength!;

type DeskSearch = { berkas?: string | undefined };

export const Route = createFileRoute("/_app/dokumen")({
  validateSearch: ({ berkas }: Record<string, unknown>): DeskSearch => ({
    berkas: typeof berkas === "string" ? berkas : undefined,
  }),
  loader: ({ context: { queryClient } }) =>
    queryClient.ensureInfiniteQueryData(waitingDocumentsQuery),
  head: () => ({ meta: [{ title: "Dokumen · Panitia PPDB" }] }),
  component: Desk,
});

function Desk() {
  const { berkas } = Route.useSearch();
  const queue = useInfiniteQuery(waitingDocumentsQuery);
  const rows = queue.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = queue.data?.pages[0]?.total ?? 0;
  const carried = queue.data?.pages[0]?.carried ?? 0;
  const open = berkas ?? rows[0]?.applicationId;
  const screening = queue.data?.pages[0]?.screening ?? 0;
  const toCheck = total - screening;
  const oldest = rows[0];

  return (
    <div className="grid min-w-0 content-start">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border px-[min(2rem,5vw)] py-4">
        <div className="grid gap-1">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
            Dokumen
          </h1>
          <p className="text-sm text-pretty text-muted-foreground tabular-nums">
            {total === 0
              ? "Tidak ada yang menunggu"
              : [
                  `${formatCount(toCheck)} berkas menunggu dicek`,
                  screening > 0 && `${formatCount(screening)} menunggu seleksi`,
                  carried > 0 && `${formatCount(carried)} dari periode lalu`,
                  oldest && `yang paling lama ${formatWaited(oldest.waitingSince)}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
          </p>
        </div>
      </div>

      {open === undefined ? (
        <NothingToCheck />
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] lg:h-[calc(100dvh-5.5rem)] lg:grid-cols-[21rem_minmax(0,1fr)]">
          <Queue
            rows={rows}
            total={total}
            openId={open}
            more={queue.hasNextPage ? () => void queue.fetchNextPage() : null}
            loading={queue.isFetchingNextPage}
          />
          <Pane key={open} applicationId={open} />
        </div>
      )}
    </div>
  );
}

function NothingToCheck() {
  return (
    <div className="grid place-items-center gap-3 p-[min(2rem,5vw)] py-24 text-center">
      <InboxIcon aria-hidden className="size-8 text-muted-foreground" />
      <div className="grid gap-1">
        <p className="font-medium">Tidak ada berkas yang menunggu</p>
        <p className="text-sm text-pretty text-muted-foreground">
          Begitu keluarga mengirim dokumen, berkasnya muncul di sini.
        </p>
      </div>
    </div>
  );
}

function Queue({
  rows,
  total,
  openId,
  more,
  loading,
}: {
  rows: WaitingApplication[];
  total: number;
  openId: string;
  more: (() => void) | null;
  loading: boolean;
}) {
  return (
    <div className="min-w-0 border-border max-lg:border-b lg:min-h-0 lg:overflow-y-auto lg:border-r">
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start">
        {rows.map((row) => (
          <li key={row.applicationId} className="min-w-0">
            <Link
              to="/dokumen"
              search={{ berkas: row.applicationId }}
              aria-current={row.applicationId === openId ? "true" : undefined}
              className={cn(
                "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 border-b border-border px-4 py-3 hover:bg-muted/50",
                row.applicationId === openId && "bg-muted",
              )}
            >
              <span className="min-w-0 truncate font-medium" title={row.childName}>
                {row.childName}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                <SchoolMark school={row.schoolKey} />
                <span className="tabular-nums">{row.registrationNumber}</span>
                <span className="tabular-nums">{formatWaited(row.waitingSince)}</span>
                {row.pastCycle && (
                  <span className="min-w-0 truncate" title={row.pastCycle}>
                    {row.pastCycle}
                  </span>
                )}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {row.stage === "SCREENING"
                  ? "Siap diseleksi"
                  : `${formatCount(row.documentCount)} dokumen${row.stage === "REREGISTRATION" ? " daftar ulang" : ""}`}
              </span>
            </Link>
          </li>
        ))}
        {more && (
          <li className="grid justify-items-center gap-1 border-b border-border px-4 py-4">
            <Button variant="outline" size="sm" disabled={loading} onClick={more}>
              {loading ? "Memuat…" : "Tampilkan 50 lagi"}
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatCount(rows.length)} dari {formatCount(total)}
            </span>
          </li>
        )}
      </ul>
    </div>
  );
}

/** What the staff member has marked in this sitting. Nothing is sent until "Kirim hasil". */
type Marks = Record<string, { decision: DocumentDecision; reason?: string }>;

/** What the keys can do right now. An absent one is a key that does nothing. */
type Keys = {
  verify?: (() => void) | undefined;
  ask?: (() => void) | undefined;
  step?: ((by: number) => void) | undefined;
  send?: (() => void) | undefined;
};

/**
 * One document after another all day, so the whole review works from the home
 * row. A single letter never fires from inside the reason box, and the only
 * shortcut that sends anything needs Ctrl.
 */
function Shortcuts(keys: Keys) {
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        latest.current.send?.();
        return;
      }
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
      const act: Record<string, (() => void) | undefined> = {
        s: latest.current.verify,
        p: latest.current.ask,
        j: () => latest.current.step?.(1),
        k: () => latest.current.step?.(-1),
      };
      const run = act[event.key.toLowerCase()];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}

function KeyHint({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground">
      {children}
    </kbd>
  );
}

function KeyHints() {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        <KeyHint>S</KeyHint> sesuai
      </span>
      <span className="flex items-center gap-1">
        <KeyHint>P</KeyHint> minta perbaikan
      </span>
      <span className="flex items-center gap-1">
        <KeyHint>J</KeyHint>
        <KeyHint>K</KeyHint> dokumen lain
      </span>
      <span className="flex items-center gap-1">
        <KeyHint>Ctrl</KeyHint>
        <KeyHint>Enter</KeyHint> kirim hasil
      </span>
    </p>
  );
}

function Pane({ applicationId }: { applicationId: string }) {
  const {
    data: review,
    isPending,
    isError,
    isStale,
    refetch,
  } = useQuery(applicationDocumentsQuery(applicationId));
  const [marks, setMarks] = useState<Marks>({});
  const [openType, setOpenType] = useState<string | null>(null);
  // The keys act on the same things the buttons do, so what they can do lives
  // here rather than inside each button.
  const [asking, setAsking] = useState(false);
  // Which document has shown, not whether one has: a PDF must be opened before
  // it can be marked, and moving to it must not inherit the last one's unlock.
  const [shownId, setShownId] = useState<string | null>(null);
  const reasonId = useId();
  const sender = useRef<(() => void) | null>(null);
  const register = useCallback((run: (() => void) | null) => {
    sender.current = run;
  }, []);

  if (isError) {
    return (
      <div className="grid justify-items-start gap-3 p-[min(2rem,5vw)]">
        <Notice>Berkas ini tidak ada lagi. Mungkin staf lain sudah menanganinya.</Notice>
        <Link
          to="/dokumen"
          search={{}}
          className="text-sm font-medium underline underline-offset-4"
        >
          Buka berkas yang menunggu
        </Link>
      </div>
    );
  }
  if (isPending || !review) {
    return <div className="p-[min(2rem,5vw)] text-sm text-muted-foreground">Memuat berkas…</div>;
  }

  const undecided = review.documents.filter(
    (document) => document.decision === null && !marks[document.documentId],
  );
  const current =
    review.documents.find((document) => document.type === openType) ??
    undecided[0] ??
    review.documents.at(-1);

  // A half-written reason belongs to the document it was about.
  const open = (type: string) => {
    setOpenType(type);
    setAsking(false);
  };
  const shown = current !== undefined && shownId === current.documentId;
  const decided = current && (current.decision ?? marks[current.documentId]?.decision);
  const keys: Keys = {
    verify:
      current && review.canDecide && !decided && shown
        ? () => setMarks((old) => ({ ...old, [current.documentId]: { decision: "VERIFIED" } }))
        : undefined,
    ask:
      current && review.canDecide && !decided
        ? () => {
            setAsking(true);
            // The box the key just opened is where the typing goes.
            requestAnimationFrame(() => globalThis.document.getElementById(reasonId)?.focus());
          }
        : undefined,
    step: (by: number) => {
      const at = review.documents.findIndex((row) => row.type === current?.type);
      const stepped = review.documents[at + by];
      if (stepped) open(stepped.type);
    },
    send: () => sender.current?.(),
  };

  return (
    <div className="grid min-w-0 content-start gap-4 p-[min(2rem,5vw)] lg:min-h-0 lg:overflow-y-auto">
      <Shortcuts {...keys} />
      <div className="grid min-w-0 gap-1">
        <h2 className="line-clamp-2 text-lg font-semibold wrap-anywhere" title={review.childName}>
          <Link
            to="/pendaftar/$applicationId"
            params={{ applicationId: review.applicationId }}
            className="hover:underline"
          >
            {review.childName}
          </Link>
        </h2>
        <p className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          <SchoolMark school={review.schoolKey} />
          <span className="tabular-nums">{review.registrationNumber}</span>
          {/* Secondary: a guardian's full name is on the child's page, and
              wrapping it here pushed the whole review off the screen. */}
          <span className="min-w-0 flex-1 basis-40 truncate" title={review.guardianName}>
            Wali {review.guardianName}
          </span>
        </p>
      </div>

      {review.stage === "SCREENING" ? (
        <Screening review={review} />
      ) : current === undefined ? (
        <Notice>Keluarga ini belum mengunggah satu dokumen pun.</Notice>
      ) : (
        <>
          <nav
            aria-label="Dokumen"
            className="flex min-w-0 flex-wrap gap-1 border-y border-border py-2"
          >
            {review.documents.map((document) => {
              const mark = marks[document.documentId]?.decision ?? document.decision;
              return (
                <button
                  key={document.documentId}
                  type="button"
                  aria-current={document.type === current.type ? "page" : undefined}
                  onClick={() => open(document.type)}
                  className={cn(
                    "flex max-w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-muted",
                    document.type === current.type && "bg-muted font-medium text-foreground",
                    mark && document.type !== current.type && "bg-muted/40",
                  )}
                >
                  <span className="min-w-0 truncate">{DOCUMENT_LABELS[document.type]}</span>
                  {mark && <MarkChip mark={mark} />}
                </button>
              );
            })}
          </nav>
          <Document
            key={current.documentId}
            review={review}
            document={current}
            asking={asking}
            setAsking={setAsking}
            reasonId={reasonId}
            shown={shown}
            setShown={(value) => setShownId(value ? current.documentId : null)}
            mark={marks[current.documentId]}
            setMark={(mark) =>
              setMarks((old) =>
                mark === null
                  ? Object.fromEntries(
                      Object.entries(old).filter(([id]) => id !== current.documentId),
                    )
                  : { ...old, [current.documentId]: mark },
              )
            }
            refresh={async () => (isStale ? ((await refetch()).data ?? review) : review)}
          />
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-border pt-3">
            <SendResult review={review} marks={marks} register={register} />
            {review.stage !== "REREGISTRATION" && (
              <div className="sm:ml-auto">
                <ModeLine mode={review.interviewMode} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const MARK_TEXT: Record<DocumentDecision, string> = {
  VERIFIED: "Sesuai",
  NEEDS_FIX: "Perlu diperbaiki",
};

function MarkChip({ mark, big = false }: { mark: DocumentDecision; big?: boolean }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-sm",
        big && "font-medium",
        mark === "VERIFIED" ? "text-success" : "text-warning",
      )}
    >
      {mark === "VERIFIED" ? (
        <CheckIcon aria-hidden className="size-4 shrink-0" />
      ) : (
        <UndoIcon aria-hidden className="size-4 shrink-0" />
      )}
      {MARK_TEXT[mark]}
    </span>
  );
}

function FileMeta({ document }: { document: DocumentToReview }) {
  const pdf = document.file.contentType === "application/pdf";
  const Icon = pdf ? FileTextIcon : ImageIcon;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{pdf ? "PDF" : "Gambar"}</span>
      <span className="shrink-0 tabular-nums" title={formatShortDateTime(document.sentAt)}>
        · {formatBytes(document.file.byteSize)}
        {document.attempt > 1 ? ` · unggahan ke-${document.attempt}` : ""}
      </span>
    </p>
  );
}

/** What the family was asked to fix, kept next to the file that replaced it. */
function EarlierFix({ document }: { document: DocumentToReview }) {
  if (!document.previous) return null;
  return (
    <div className="grid gap-1 border-l-2 border-border pl-3">
      <p className="text-xs font-medium text-muted-foreground">
        Unggahan ke-{document.previous.attempt}, diminta diperbaiki{" "}
        {formatWaited(document.previous.requestedAt)} lalu:
      </p>
      <p className="line-clamp-4 max-w-prose text-sm text-pretty wrap-anywhere whitespace-pre-line">
        {document.previous.reason}
      </p>
    </div>
  );
}

function Document({
  review,
  document,
  asking,
  setAsking,
  reasonId,
  shown,
  setShown,
  mark,
  setMark,
  refresh,
}: {
  review: ApplicationToReview;
  document: DocumentToReview;
  asking: boolean;
  setAsking: (asking: boolean) => void;
  reasonId: string;
  shown: boolean;
  setShown: (shown: boolean) => void;
  mark: Marks[string] | undefined;
  setMark: (mark: Marks[string] | null) => void;
  refresh: () => Promise<ApplicationToReview>;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
        <div className="grid min-w-0">
          <span className="text-xs text-muted-foreground">Dokumen</span>
          <span className="text-lg font-semibold wrap-anywhere">
            {DOCUMENT_LABELS[document.type]}
            {!document.required && (
              <span className="pl-2 text-sm font-normal text-muted-foreground"> opsional</span>
            )}
          </span>
        </div>
        <div className="min-w-0 sm:ml-auto">
          <Actions
            review={review}
            document={document}
            asking={asking}
            setAsking={setAsking}
            reasonId={reasonId}
            mark={mark}
            setMark={setMark}
            canVerify={shown}
          />
        </div>
      </div>
      <EarlierFix document={document} />
      <FileMeta document={document} />
      <KeyHints />
      <Viewer
        document={document}
        onShown={setShown}
        refresh={async () => {
          const fresh = await refresh();
          return (
            fresh.documents.find((row) => row.documentId === document.documentId)?.url ??
            document.url
          );
        }}
      />
    </>
  );
}

function Actions({
  review,
  document,
  asking,
  setAsking,
  reasonId,
  mark,
  setMark,
  canVerify,
}: {
  review: ApplicationToReview;
  document: DocumentToReview;
  asking: boolean;
  setAsking: (asking: boolean) => void;
  reasonId: string;
  mark: Marks[string] | undefined;
  setMark: (mark: Marks[string] | null) => void;
  canVerify: boolean;
}) {
  const [reason, setReason] = useState("");

  if (!review.canDecide) {
    return <Notice>Kamu bisa membaca berkas ini, tapi tidak memutuskannya.</Notice>;
  }
  if (document.decision) {
    return (
      <div className="grid justify-items-start gap-1">
        <MarkChip mark={document.decision} big />
        {document.reason && (
          <p className="line-clamp-2 max-w-prose text-sm text-pretty whitespace-pre-line text-muted-foreground">
            {document.reason}
          </p>
        )}
      </div>
    );
  }
  if (asking) {
    return (
      <div className="grid gap-2">
        <div className="grid gap-1.5 text-sm">
          <label htmlFor={reasonId} className="font-medium">
            Alasan untuk keluarga
          </label>
          <Textarea
            id={reasonId}
            rows={3}
            value={reason}
            maxLength={REASON_MAX}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Contoh: Kartu Keluarga terpotong di bagian bawah, jadi nama anak tidak terbaca. Foto ulang seluruh halaman."
            className="field-sizing-content max-h-48 min-h-20 resize-none overflow-y-auto"
          />
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <MessageCircleIcon aria-hidden className="size-3 shrink-0" /> Keluarga membaca ini.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={reason.trim().length === 0}
            focusableWhenDisabled
            onClick={() => {
              setMark({ decision: "NEEDS_FIX", reason: reason.trim() });
              setAsking(false);
            }}
          >
            Simpan permintaan
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAsking(false)}>
            Batal
          </Button>
        </div>
      </div>
    );
  }
  // A decided document shows its decision, not two buttons one of which looks
  // pressed. Undecided shows two actions of equal weight.
  if (mark) {
    return (
      <div className="grid justify-items-start gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <MarkChip mark={mark.decision} big />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setReason(mark.reason ?? "");
              setMark(null);
            }}
          >
            Ubah
          </Button>
        </div>
        {mark.reason && (
          <p className="line-clamp-2 max-w-prose text-sm text-pretty whitespace-pre-line text-muted-foreground">
            {mark.reason}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="grid justify-items-start gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!canVerify}
          focusableWhenDisabled
          onClick={() => setMark({ decision: "VERIFIED" })}
        >
          <CheckIcon aria-hidden /> Sesuai
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
          <UndoIcon aria-hidden /> Minta perbaikan
        </Button>
      </div>
      {!canVerify && (
        <p className="text-xs text-pretty text-muted-foreground">
          {document.file.contentType === "application/pdf"
            ? "Berkasnya belum tampil, jadi Sesuai dikunci. Buka berkasnya dulu."
            : "Berkasnya belum tampil, jadi Sesuai dikunci."}
        </p>
      )}
    </div>
  );
}

/**
 * The one action that leaves the review. Any fix goes back to the family
 * together; all-sesuai moves the application to screening.
 */
function SendResult({
  review,
  marks,
  register,
}: {
  review: ApplicationToReview;
  marks: Marks;
  /** So Ctrl+Enter sends exactly what the button sends, under the same rules. */
  register: (run: (() => void) | null) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [key, setKey] = useState(() => crypto.randomUUID());

  const pending = review.documents.filter((document) => document.decision === null);
  const left = pending.filter((document) => !marks[document.documentId]).length;
  const fixes = pending.filter((document) => marks[document.documentId]?.decision === "NEEDS_FIX");

  const send = useMutation({
    mutationFn: () =>
      api.staff.documents.sendResult({
        applicationId: review.applicationId,
        marks: pending.map((document) => {
          const mark = marks[document.documentId]!;
          return {
            documentId: document.documentId,
            decision: mark.decision,
            ...(mark.reason === undefined ? {} : { reason: mark.reason }),
          };
        }),
        idempotencyKey: key,
      }),
    onSuccess: () => next(queryClient, navigate, review.applicationId),
    onError: (error) => {
      if (!isHandled(error)) setKey(crypto.randomUUID());
    },
  });

  const ready = left === 0 && !send.isPending && pending.length > 0 && !isHandled(send.error);
  useEffect(() => {
    register(ready ? () => send.mutate() : null);
  }, [ready, register, send]);

  if (isHandled(send.error)) {
    return (
      <div className="grid gap-2">
        <Notice>Berkas ini sudah ditangani staf lain.</Notice>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void next(queryClient, navigate, review.applicationId)}
        >
          Buka berkas berikutnya
        </Button>
      </div>
    );
  }
  if (pending.length === 0) {
    return <Notice>Setiap dokumen sudah diputuskan.</Notice>;
  }
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={!ready} focusableWhenDisabled onClick={() => send.mutate()}>
          {send.isPending ? "Mengirim…" : "Kirim hasil"}
        </Button>
        <span className="text-sm text-pretty text-muted-foreground tabular-nums">
          {left > 0
            ? `Sisa ${formatCount(left)} dokumen belum diputuskan.`
            : fixes.length > 0
              ? `${formatCount(fixes.length)} dokumen dibuka lagi untuk keluarga, sisanya sudah aman.`
              : review.stage === "REREGISTRATION"
                ? "Semuanya sesuai, dokumen daftar ulang selesai."
                : "Semuanya sesuai, berkas lanjut ke seleksi."}
        </span>
      </div>
      {send.isError && <Failed />}
    </div>
  );
}

/** Screening is one decision, taken after every document is verified. */
function Screening({ review }: { review: ApplicationToReview }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const reasonId = useId();
  const [stopping, setStopping] = useState(false);
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());

  const screen = useMutation({
    mutationFn: (input: { decision: "ADVANCE" | "STOP"; reason?: string }) =>
      api.staff.documents.screen({
        applicationId: review.applicationId,
        idempotencyKey: key,
        ...input,
      }),
    onSuccess: () => next(queryClient, navigate, review.applicationId),
    onError: (error) => {
      if (!isHandled(error)) setKey(crypto.randomUUID());
    },
  });

  const line = `Semua ${formatCount(review.documents.length)} dokumen sudah sesuai. Satu keputusan, dan keluarga langsung dikabari.`;

  if (!review.canDecide) {
    return <Notice>Kamu bisa membaca berkas ini, tapi tidak memutuskannya.</Notice>;
  }
  if (isHandled(screen.error)) {
    return (
      <div className="grid justify-items-start gap-2">
        <Notice>Berkas ini sudah diseleksi staf lain.</Notice>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void next(queryClient, navigate, review.applicationId)}
        >
          Buka berkas berikutnya
        </Button>
      </div>
    );
  }
  return (
    <section className="grid gap-3 rounded-lg border border-border p-4">
      <div className="grid gap-1">
        <h2 className="font-semibold">Seleksi berkas</h2>
        <p className="text-sm text-pretty text-muted-foreground">{line}</p>
      </div>
      <ModeLine mode={review.interviewMode} />
      {stopping ? (
        <>
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={reasonId} className="font-medium">
              Alasan untuk keluarga
            </label>
            <Textarea
              id={reasonId}
              rows={3}
              value={reason}
              maxLength={REASON_MAX}
              onChange={(event) => {
                setReason(event.target.value);
                setKey(crypto.randomUUID());
              }}
              placeholder="Contoh: Kursi di jurusan yang kamu pilih tahun ini sudah penuh."
              className="field-sizing-content max-h-48 min-h-20 resize-none overflow-y-auto"
            />
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <MessageCircleIcon aria-hidden className="size-3 shrink-0" /> Keluarga membaca ini.
          </p>
          {screen.isError && <Failed />}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="destructive"
              size="sm"
              disabled={reason.trim().length === 0 || screen.isPending}
              focusableWhenDisabled
              onClick={() => screen.mutate({ decision: "STOP", reason: reason.trim() })}
            >
              {screen.isPending ? "Menghentikan…" : "Hentikan pendaftaran"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setStopping(false)}>
              Batal
            </Button>
          </div>
        </>
      ) : (
        <>
          {screen.isError && <Failed />}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={screen.isPending}
              focusableWhenDisabled
              onClick={() => screen.mutate({ decision: "ADVANCE" })}
            >
              {screen.isPending ? "Meneruskan…" : "Lanjut ke wawancara"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setStopping(true)}>
              Hentikan di sini
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function ModeLine({ mode }: { mode: ApplicationToReview["interviewMode"] }) {
  if (!mode) return null;
  const Icon = mode === "ONLINE" ? MonitorIcon : SchoolIcon;
  return (
    <p className="flex items-center gap-2 text-sm">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      Wawancara {mode === "ONLINE" ? "lewat video call" : "di sekolah"}
    </p>
  );
}

/**
 * The handled application leaves the queue here, not when the server answers.
 * Otherwise the desk re-opens it in the frame between the decision and the
 * refetch, and opening one records a staff view that nobody made.
 */
async function next(
  queryClient: ReturnType<typeof useQueryClient>,
  navigate: ReturnType<typeof useNavigate>,
  applicationId: string,
) {
  queryClient.setQueryData(
    waitingDocumentsQuery.queryKey,
    (old) =>
      old && {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          rows: page.rows.filter((row) => row.applicationId !== applicationId),
        })),
      },
  );
  await navigate({ to: "/dokumen", search: {}, replace: true });
  queryClient.removeQueries({ queryKey: ["documents", "review", applicationId] });
  await queryClient.invalidateQueries({ queryKey: ["documents", "waiting"] });
  await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  await queryClient.invalidateQueries({ queryKey: ["reregistration"] });
}

function isHandled(error: unknown) {
  return error instanceof ORPCError && error.code === "ALREADY_HANDLED";
}

function Notice({ children }: { children: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-md bg-info-tint p-3 text-sm text-pretty text-info">
      <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p>{children}</p>
    </div>
  );
}

function Failed() {
  return <p className="text-xs text-pretty text-destructive">Belum tersimpan. Coba lagi.</p>;
}

function Viewer({
  document,
  onShown,
  refresh,
}: {
  document: DocumentToReview;
  onShown: (shown: boolean) => void;
  refresh: () => Promise<string>;
}) {
  const [zoom, setZoom] = useState(1);
  const [turn, setTurn] = useState(0);
  const [failed, setFailed] = useState(false);

  if (document.file.contentType === "application/pdf" || failed) {
    return (
      <OpenFile
        document={document}
        onShown={onShown}
        refresh={refresh}
        note={failed ? "Gambarnya tidak bisa ditampilkan di sini." : "PDF"}
      />
    );
  }
  return (
    <div className="relative grid min-w-0">
      <div className="absolute top-2 right-2 z-10 flex gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Perkecil"
          onClick={() => setZoom(Math.max(1, zoom - 0.5))}
        >
          <ZoomOutIcon aria-hidden />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Perbesar"
          onClick={() => setZoom(Math.min(4, zoom + 0.5))}
        >
          <ZoomInIcon aria-hidden />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Putar"
          onClick={() => setTurn((turn + 90) % 360)}
        >
          <RotateCwIcon aria-hidden />
        </Button>
      </div>
      <div className="grid max-h-[30rem] min-w-0 place-items-center overflow-auto rounded-md border border-border bg-muted/40 p-3">
        <img
          data-document
          src={document.url}
          alt={DOCUMENT_LABELS[document.type]}
          onLoad={() => onShown(true)}
          onError={() => {
            setFailed(true);
            onShown(false);
          }}
          style={{ transform: `rotate(${turn}deg) scale(${zoom})` }}
          className="max-h-[28rem] w-auto rounded-md bg-white transition-transform"
        />
      </div>
    </div>
  );
}

/** A PDF, the way Pembayaran shows one: a file card and a new tab. */
function OpenFile({
  document,
  onShown,
  refresh,
  note,
}: {
  document: DocumentToReview;
  onShown: (shown: boolean) => void;
  refresh: () => Promise<string>;
  note: string;
}) {
  return (
    <div className="grid min-w-0 place-items-center gap-3 rounded-md border border-border bg-muted/40 p-12 text-center">
      <FileTextIcon aria-hidden className="size-8 shrink-0 text-muted-foreground" />
      <div className="grid min-w-0 gap-0.5">
        <p className="text-sm font-medium wrap-anywhere">{DOCUMENT_LABELS[document.type]}</p>
        <p className="text-xs text-pretty text-muted-foreground tabular-nums">
          {formatBytes(document.file.byteSize)} · {note}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          // A link signed minutes ago may already be dead, and a 403 in the
          // other tab must not be what unlocks Sesuai.
          void refresh().then((url) => {
            window.open(url, "_blank", "noopener");
            onShown(true);
          });
        }}
      >
        <ExternalLinkIcon aria-hidden /> Buka berkas
      </Button>
    </div>
  );
}

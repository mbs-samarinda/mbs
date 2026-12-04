import { ORPCError } from "@mbs/api-client/rpc";
import {
  REREGISTRATION_PARTS,
  type FamilyApplication,
  type FamilyCommand,
  type FamilyInterview,
  type FamilyReregistration,
  type PartState,
  type ReregistrationPart,
} from "@mbs/api-contract";
import { finishedMilestones } from "@mbs/school-config";
import { formatDate, formatDateTime, formatDayOfWeek, formatTime } from "@mbs/school-config/format";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@mbs/ui/components/alert-dialog";
import { buttonVariants } from "@mbs/ui/components/button";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CalendarPlusIcon,
  CheckIcon,
  ChevronRightIcon,
  FileTextIcon,
  MonitorIcon,
  SchoolIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { api, applicationQuery, applicationsQuery, paymentQuery } from "../api.ts";
import { useDraft } from "../draft.ts";
import { formatBytes, formatFee, schoolName } from "../format.ts";
import {
  EVENT_TITLES,
  newestMove,
  PART_TITLES,
  partStateText,
  reregistrationCopy,
  STAGE_COPY,
  TURNS,
  waitsOnFamily,
} from "../stage-copy.ts";
import { ApplicationHeader, NextStep, Road } from "../status-parts.tsx";

/** The stages where the interview is still ahead, so the chosen way still matters. */
const WAITING_FOR_INTERVIEW = new Set<FamilyApplication["stage"]>([
  "DOCUMENTS_REVIEW",
  "SCREENING",
  "INTERVIEW_PENDING",
]);

/** Where a published result leaves the application, and so where the school's message shows. */
const RESULT_STAGES = new Set<FamilyApplication["stage"]>(["REREGISTRATION", "NOT_ACCEPTED"]);

/** Set when the form was sent before its last edits, so the page can say what became of them. */
type StatusSearch = { ubahan?: "tertinggal" | "tersimpan" | undefined };

export const Route = createFileRoute("/_app/status/$applicationId")({
  validateSearch: ({ ubahan }: Record<string, unknown>): StatusSearch => ({
    ubahan: ubahan === "tertinggal" || ubahan === "tersimpan" ? ubahan : undefined,
  }),
  loader: async ({ context: { queryClient, account }, params }) => {
    try {
      await queryClient.ensureQueryData(applicationQuery(account.id, params.applicationId));
    } catch (error) {
      // Not theirs, not there and not an id at all are the same answer.
      if (error instanceof ORPCError && ["NOT_FOUND", "BAD_REQUEST"].includes(error.code)) {
        throw notFound();
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: "Status pendaftaran · Madina Boarding School" }] }),
  component: Status,
});

function Status() {
  const { account } = Route.useRouteContext();
  const { applicationId } = Route.useParams();
  const { ubahan } = Route.useSearch();
  const { draft } = useDraft(account.id);
  const { data: application } = useSuspenseQuery({
    ...applicationQuery(account.id, applicationId),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const { turn, title, next } = STAGE_COPY[application.stage];
  const newest = newestMove(application);
  if (application.stage === "ENROLLED") return <Welcome application={application} />;
  const reregistration =
    application.stage === "REREGISTRATION" && application.reregistration
      ? application.reregistration
      : null;
  const heading = reregistration
    ? reregistrationCopy(reregistration.parts, application)
    : { turn, title, body: next(application) };
  return (
    <>
      <Link
        to="/"
        className="-mb-4 inline-flex min-h-11 items-center gap-1.5 justify-self-start text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        Semua pendaftaran
      </Link>
      <ApplicationHeader application={application} />
      {ubahan === "tertinggal" && <EditsNotSent />}
      {ubahan === "tersimpan" && draft && <EditsKept />}
      <NextStep
        turn={TURNS[heading.turn]}
        title={heading.title}
        muted={application.stage === "NOT_ACCEPTED"}
      >
        <p className="text-pretty">{heading.body}</p>
        {newest?.reason && !reregistration && <Reason>{newest.reason}</Reason>}
        {application.stage === "PAYMENT_DUE" && application.registrationFee > 0 && (
          <Link
            to="/bayar/$applicationId"
            params={{ applicationId }}
            className={cn(buttonVariants({ size: "touch" }), "mt-3 w-full justify-center")}
          >
            Bayar
          </Link>
        )}
        {application.stage === "INTERVIEW_SCHEDULED" && application.interview && (
          <Interview interview={application.interview} />
        )}
        {application.stage === "PAYMENT_REVIEW" && (
          <SentProof accountId={account.id} applicationId={applicationId} />
        )}
        {application.stage === "DOCUMENTS_DUE" && (
          <Link
            to="/dokumen/$applicationId"
            params={{ applicationId }}
            className={cn(buttonVariants({ size: "touch" }), "mt-3 w-full justify-center")}
          >
            {newest?.command === "REQUEST_DOCUMENT_FIX" ? "Perbaiki dokumen" : "Unggah dokumen"}
          </Link>
        )}
      </NextStep>
      {reregistration && <Parts application={application} reregistration={reregistration} />}
      {RESULT_STAGES.has(application.stage) && (
        <SchoolMessage
          text={application.schoolMessage}
          school={schoolName(application.schoolKey)}
        />
      )}
      {application.interviewMode && WAITING_FOR_INTERVIEW.has(application.stage) && (
        <p className="text-sm text-muted-foreground">
          Wawancara:{" "}
          {application.interviewMode === "ONLINE" ? "lewat video call" : "datang ke sekolah"}
        </p>
      )}
      <Road
        stage={application.stage}
        finished={finishedMilestones(application.events, {
          registrationFee: application.registrationFee,
        })}
      />
      <History events={application.events} />
      {application.stage === "REREGISTRATION" && <Withdraw application={application} />}
    </>
  );
}

const PART_ROUTES = {
  PAYMENT: "/bayar/$applicationId",
  DOCUMENTS: "/dokumen/$applicationId",
  AGREEMENT: "/ketentuan/$applicationId",
} as const satisfies Record<ReregistrationPart, string>;

const PART_ACTIONS: Record<ReregistrationPart, { DUE: string; RETURNED: string }> = {
  PAYMENT: { DUE: "Bayar", RETURNED: "Kirim ulang bukti" },
  DOCUMENTS: { DUE: "Unggah dokumen", RETURNED: "Perbaiki dokumen" },
  AGREEMENT: { DUE: "Baca dan setujui", RETURNED: "Baca dan setujui" },
};

/** What sent a part back, so the row can say it beside the button. */
const SENT_BACK: Partial<Record<ReregistrationPart, FamilyCommand>> = {
  PAYMENT: "REJECT_REREGISTRATION_PAYMENT",
  DOCUMENTS: "REQUEST_REREGISTRATION_FIX",
};

/** One row per part. A part waiting on the family carries its button; the rest say where they stand. */
function Parts({
  application,
  reregistration,
}: {
  application: FamilyApplication;
  reregistration: FamilyReregistration;
}) {
  const { parts } = reregistration;
  const first = REREGISTRATION_PARTS.find((part) => waitsOnFamily(parts[part]));
  return (
    <section className="grid gap-1">
      <h2 className="pb-2 font-semibold">Daftar ulang</h2>
      <ol className="grid">
        {REREGISTRATION_PARTS.map((part) => {
          const state = parts[part];
          const mine = waitsOnFamily(state);
          const sentBack = SENT_BACK[part];
          const reason =
            state === "RETURNED" && sentBack
              ? application.events.findLast((event) => event.command === sentBack)?.reason
              : null;
          const target = { to: PART_ROUTES[part], params: { applicationId: application.id } };
          return (
            <li
              key={part}
              className="grid gap-2 border-b border-border py-3.5 first:pt-0 last:border-b-0"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className={cn("min-w-0 wrap-anywhere", mine && "font-semibold")}>
                  {PART_TITLES[part]}
                </h3>
                <StateMark state={state}>{partStateText(part, state)}</StateMark>
              </div>
              <p className="text-sm text-pretty wrap-anywhere text-muted-foreground">
                {partDetail(part, reregistration)}
              </p>
              {reason && <Reason>{reason}</Reason>}
              {mine ? (
                <Link
                  {...target}
                  className={cn(
                    buttonVariants({
                      size: "touch",
                      variant: part === first ? "default" : "outline",
                    }),
                    "justify-center",
                  )}
                >
                  {PART_ACTIONS[part][state]}
                </Link>
              ) : (
                canLook(part, reregistration) && (
                  <Link
                    {...target}
                    aria-label={`Lihat ${PART_TITLES[part].toLowerCase()}`}
                    className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
                  >
                    Lihat <ChevronRightIcon aria-hidden className="size-4" />
                  </Link>
                )
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A part has something to open once anything was sent, or when the text is there to read. */
function canLook(part: ReregistrationPart, { parts, fee, agreement }: FamilyReregistration) {
  const state = parts[part];
  if (state === "UNAVAILABLE") return false;
  if (part === "PAYMENT") return fee !== 0;
  // The document page only takes uploads, so there is nothing to open once they are sent.
  if (part === "DOCUMENTS") return false;
  return agreement !== null;
}

function partDetail(part: ReregistrationPart, reregistration: FamilyReregistration) {
  const { fee, proofSentAt, documentsRequired, agreement, accepted } = reregistration;
  if (part === "PAYMENT") {
    if (fee === null) return "Sekolah belum menetapkan biayanya.";
    if (fee === 0) return "Tidak ada biaya daftar ulang di sekolah ini.";
    return proofSentAt
      ? `${formatFee(fee)} · bukti dikirim ${formatDateTime(proofSentAt)}`
      : `${formatFee(fee)}, transfer ke rekening sekolah`;
  }
  if (part === "DOCUMENTS") {
    if (reregistration.parts.DOCUMENTS === "UNAVAILABLE") {
      return "Sekolah belum menetapkan dokumennya.";
    }
    if (documentsRequired > 0) return `${documentsRequired} dokumen wajib`;
    return reregistration.parts.DOCUMENTS === "DONE"
      ? "Sekolah tidak meminta dokumen tambahan."
      : "Dokumen tambahan, kalau ada";
  }
  if (accepted) {
    return `Disetujui ${accepted.typedName}, ${formatDateTime(accepted.at)} · versi ${accepted.version}`;
  }
  return agreement
    ? `Versi ${agreement.version}, diperbarui ${formatDate(agreement.savedAt)}`
    : "Sekolah belum menuliskan ketentuannya.";
}

/** The same parts once enrolled, said as finished. */
function doneDetail(part: ReregistrationPart, reregistration: FamilyReregistration) {
  const { fee, documentsRequired } = reregistration;
  if (part === "PAYMENT") return fee ? `${formatFee(fee)}, lunas` : "Tidak ada biaya";
  if (part === "DOCUMENTS") {
    return documentsRequired > 0 ? `${documentsRequired} dokumen sudah dicek` : "Tidak diminta";
  }
  return partDetail(part, reregistration);
}

/** The document pages' marks: a tick for done, a warning for a fix. */
function StateMark({ state, children }: { state: PartState; children: ReactNode }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1.5 text-sm",
        state === "DONE" && "text-success",
        state === "RETURNED" && "text-warning",
        (state === "DUE" || state === "UNAVAILABLE") && "text-muted-foreground",
      )}
    >
      {state === "DONE" && <CheckIcon aria-hidden className="size-4 shrink-0" />}
      {state === "RETURNED" && <AlertCircleIcon aria-hidden className="size-4 shrink-0" />}
      {children}
    </span>
  );
}

function Withdraw({ application }: { application: FamilyApplication }) {
  const { account } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const withdraw = useMutation({
    mutationFn: () =>
      api.applicant.applications.withdraw({ applicationId: application.id, idempotencyKey: key }),
    onSuccess: async () => {
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: applicationsQuery(account.id).queryKey });
    },
  });
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger className="min-h-11 justify-self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
        Batalkan pendaftaran
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Batalkan pendaftaran {application.childName}?</AlertDialogTitle>
          <AlertDialogDescription>
            {application.childName} tidak akan jadi siswa {schoolName(application.schoolKey)}.
            Pembatalan tidak bisa diurungkan, dan biaya yang sudah dibayar mengikuti ketentuan
            sekolah.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {withdraw.isError && (
          <p role="alert" className="text-sm text-destructive">
            Pembatalan belum terkirim. Coba lagi.
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Jangan batalkan</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={withdraw.isPending}
            onClick={() => withdraw.mutate()}
          >
            Batalkan pendaftaran
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The end of the road: the school's own next steps, and what was done to get here. */
function Welcome({ application }: { application: FamilyApplication }) {
  const school = schoolName(application.schoolKey);
  const enrolledAt = application.events.findLast(
    (event) => event.command === "CONFIRM_ENROLLMENT",
  )?.at;
  const done = application.reregistration;
  return (
    <>
      <Link
        to="/"
        className="-mb-4 inline-flex min-h-11 items-center gap-1.5 justify-self-start text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        Semua pendaftaran
      </Link>
      <ApplicationHeader application={application} />
      <section className="grid gap-1.5 rounded-xl bg-success-tint p-[min(1.25rem,6vw)] wrap-anywhere">
        <p className="text-sm font-medium text-success">{TURNS.NOBODY}</p>
        <h2 className="text-lg font-semibold text-balance">Selamat datang di {school}</h2>
        <p className="text-pretty">
          {application.childName} resmi menjadi siswa
          {enrolledAt ? ` sejak ${formatDate(enrolledAt)}` : ""}.
        </p>
      </section>
      {application.schoolMessage ? (
        <section className="grid gap-2 wrap-anywhere">
          <h2 className="font-semibold">Langkah berikutnya dari {school}</h2>
          <p className="text-pretty whitespace-pre-line">{application.schoolMessage}</p>
        </section>
      ) : (
        <p className="text-pretty text-muted-foreground">
          Sekolah akan mengabari langkah berikutnya. Kalau ada yang ingin kamu tanyakan, hubungi
          panitia PPDB {school}.
        </p>
      )}
      {done && (
        <dl className="grid gap-2 border-t border-border pt-6 text-sm">
          {REREGISTRATION_PARTS.map((part) => (
            <div key={part} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-2">
              <dt className="text-muted-foreground">{PART_TITLES[part]}</dt>
              <dd className="wrap-anywhere">{doneDetail(part, done)}</dd>
            </div>
          ))}
        </dl>
      )}
      <Road
        stage={application.stage}
        finished={finishedMilestones(application.events, {
          registrationFee: application.registrationFee,
        })}
      />
      <History events={application.events} />
    </>
  );
}

/** The school's own words. Left empty by the school, the family is still told who to ask. */
function SchoolMessage({ text, school }: { text: string | null; school: string }) {
  if (!text) {
    return (
      <p className="text-pretty text-muted-foreground">
        Kalau ada yang ingin kamu tanyakan, hubungi panitia PPDB {school}.
      </p>
    );
  }
  return (
    <section className="grid gap-2 wrap-anywhere">
      <h2 className="font-semibold">Pesan dari {school}</h2>
      <p className="text-pretty whitespace-pre-line">{text}</p>
    </section>
  );
}

function SentProof({ accountId, applicationId }: { accountId: string; applicationId: string }) {
  const { data } = useQuery(paymentQuery(accountId, applicationId));
  const [failed, setFailed] = useState(false);
  const attempt = data?.attempts[0];
  if (!attempt) return null;

  const caption = `Dikirim ${formatDateTime(attempt.sentAt)}`;
  const image = attempt.file.contentType.startsWith("image/") && !failed;
  return (
    <div className="mt-2 grid min-w-0 gap-2">
      {image ? (
        <div className="flex min-w-0 items-center gap-3">
          <img
            src={attempt.url}
            alt="Bukti transfer yang kamu kirim"
            onError={() => setFailed(true)}
            className="h-20 w-16 shrink-0 rounded-lg border border-border bg-white object-contain"
          />
          <p className="min-w-0 text-sm text-muted-foreground">{caption}</p>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border px-3 py-2.5">
            <FileTextIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">Bukti transfer</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatBytes(attempt.file.byteSize)}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{caption}</p>
        </>
      )}
    </div>
  );
}

function Interview({ interview }: { interview: FamilyInterview }) {
  const online = interview.mode === "ONLINE";
  return (
    <>
      <dl className="mt-3 grid gap-2.5 text-pretty">
        <Line term="Hari">
          <span className="font-semibold">{formatDayOfWeek(interview.startsAt)}</span>
        </Line>
        <Line term="Jam">
          <span className="font-semibold tabular-nums">{formatTime(interview.startsAt)}</span>
        </Line>
        <Line term="Cara">
          <span className="inline-flex items-center gap-1.5">
            {online ? (
              <MonitorIcon aria-hidden className="size-4 shrink-0" />
            ) : (
              <SchoolIcon aria-hidden className="size-4 shrink-0" />
            )}
            {online ? "Daring, lewat video call" : "Datang ke sekolah"}
          </span>
        </Line>
        {online && interview.link ? (
          <Line term="Tautan">
            <a
              href={interview.link}
              target="_blank"
              rel="noreferrer"
              className="font-medium wrap-anywhere underline underline-offset-4"
            >
              {interview.link}
            </a>
          </Line>
        ) : (
          <Line term="Tempat">
            <span className="wrap-anywhere">{interview.place}</span>
          </Line>
        )}
      </dl>
      {interview.message && (
        <p className="mt-3 text-pretty wrap-anywhere whitespace-pre-line">{interview.message}</p>
      )}
      <a
        href={`data:text/calendar;charset=utf-8,${encodeURIComponent(interview.calendar)}`}
        download="wawancara.ics"
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-info/30 px-4 font-medium hover:bg-info/5"
      >
        <CalendarPlusIcon aria-hidden className="size-4 shrink-0" />
        Simpan ke kalender
      </a>
    </>
  );
}

function Line({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-info/80">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

const NOTICE =
  "grid gap-1 rounded-xl bg-warning-tint p-[min(1.25rem,6vw)] text-pretty text-warning";

function EditsNotSent() {
  return (
    <p className={NOTICE}>
      Pendaftaran ini sudah terkirim sebelum isiannya kamu ubah, jadi ubahan itu tidak ikut
      terkirim. Kalau ada data yang perlu diperbaiki, hubungi panitia.
    </p>
  );
}

function EditsKept() {
  return (
    <div className={NOTICE}>
      <p>
        Pendaftaran ini sudah terkirim lebih dulu. Isian yang baru belum terkirim dan masih ada di
        perangkat ini. Kalau anaknya sama, jangan kirim lagi. Hubungi panitia untuk memperbaiki
        datanya.
      </p>
      <Link
        to="/daftar"
        className="inline-flex min-h-11 items-center justify-self-start font-medium underline underline-offset-4"
      >
        Lanjutkan isian
      </Link>
    </div>
  );
}

function Reason({ children }: { children: string }) {
  return <p className="text-sm text-pretty whitespace-pre-line">Catatan panitia: {children}</p>;
}

function History({ events }: Pick<FamilyApplication, "events">) {
  return (
    <section className="grid gap-4 border-t border-border pt-6">
      <h2 className="font-semibold">Riwayat</h2>
      <ol className="grid gap-4">
        {events.toReversed().map(({ command, actor, at, reason }) => {
          const title = EVENT_TITLES[command];
          return (
            <li key={`${at} ${command}`} className="grid gap-0.5 wrap-anywhere">
              <p className="font-medium">{typeof title === "string" ? title : title(actor)}</p>
              {reason && <Reason>{reason}</Reason>}
              <time dateTime={at} className="text-sm text-muted-foreground tabular-nums">
                {formatDateTime(at)}
              </time>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

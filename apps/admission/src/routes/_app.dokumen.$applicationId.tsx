import { ORPCError } from "@mbs/api-client/rpc";
import type { DocumentsPage, FamilyDocument, InterviewMode } from "@mbs/api-contract";
import { DOCUMENT_LABELS, DOCUMENT_MAX_BYTES } from "@mbs/school-config";
import { Button } from "@mbs/ui/components/button";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CameraIcon,
  CheckIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ImageIcon,
  MonitorIcon,
  SchoolIcon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { api, documentsQuery } from "../api.ts";
import { DOCUMENT_EXAMPLES } from "../document-examples.ts";
import { formatBytes, formatList } from "../format.ts";
import { BAD_TYPE, prepare, putToBucket, TOO_BIG, type ChosenFile } from "../upload.ts";

export const Route = createFileRoute("/_app/dokumen/$applicationId")({
  loader: async ({ context: { queryClient, account }, params }) => {
    try {
      await queryClient.ensureQueryData(documentsQuery(account.id, params.applicationId));
    } catch (error) {
      if (error instanceof ORPCError && ["NOT_FOUND", "BAD_REQUEST"].includes(error.code)) {
        throw notFound();
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: "Dokumen · Madina Boarding School" }] }),
  component: Documents,
});

const label = (document: FamilyDocument) => DOCUMENT_LABELS[document.type];

/** "Kartu Keluarga dan Akta kelahiran", the way the list reads out loud. */
const nameList = (documents: readonly FamilyDocument[]) => formatList(documents.map(label));

const isDone = (document: FamilyDocument) =>
  document.state === "SAVED" || document.state === "SENT" || document.state === "VERIFIED";

function Documents() {
  const { account } = Route.useRouteContext();
  const { applicationId } = Route.useParams();
  const navigate = useNavigate();
  const { data: page } = useSuspenseQuery({
    ...documentsQuery(account.id, applicationId),
    refetchOnMount: "always",
  });

  useEffect(() => {
    if (!page.canSend) {
      void navigate({ to: "/status/$applicationId", params: { applicationId }, replace: true });
    }
  }, [page.canSend, applicationId, navigate]);

  const toFix = page.documents.filter((document) => document.reopened);
  const fixing = toFix.length > 0;
  // While fixing, the page is only about the reopened documents: the rest are
  // settled and the interview mode was chosen before the first submit.
  const queue = fixing ? toFix : page.documents;
  const sent = page.documents.filter(isDone).length;

  return (
    <>
      <Link
        to="/status/$applicationId"
        params={{ applicationId }}
        className="-mb-4 inline-flex min-h-11 items-center gap-1.5 justify-self-start text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        Status pendaftaran
      </Link>
      <div className="grid gap-1">
        <h1 tabIndex={-1} className="text-xl font-semibold outline-none">
          {page.round === "REREGISTRATION" ? "Dokumen daftar ulang" : "Dokumen"}
        </h1>
        {/* Two lines at most: a 200-character name pushed the first document
            off a 320 px screen. */}
        <p
          className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground"
          title={page.childName}
        >
          {page.childName}
        </p>
        <p className="text-sm text-muted-foreground tabular-nums">
          Nomor pendaftaran{" "}
          <span className="font-medium text-foreground">{page.registrationNumber}</span>
        </p>
      </div>
      <p className="text-pretty text-muted-foreground tabular-nums">
        {fixing
          ? `${queue.length} dokumen perlu diperbaiki. Yang lain sudah aman.`
          : `${sent} dari ${page.documents.length} sudah diunggah. Tiap unggahan langsung tersimpan.`}
      </p>

      <Queue page={page} queue={queue} accountId={account.id} />

      {!fixing && page.round === "REGISTRATION" && (
        <div className="grid gap-3 border-b border-border pb-5">
          <ModePick page={page} accountId={account.id} />
        </div>
      )}
      <Send page={page} queue={queue} fixing={fixing} accountId={account.id} />
    </>
  );
}

function Queue({
  page,
  queue,
  accountId,
}: {
  page: DocumentsPage;
  queue: FamilyDocument[];
  accountId: string;
}) {
  // One document is open at a time: the first that still needs something.
  const first = queue.find((document) => !isDone(document))?.type ?? queue.at(-1)?.type;
  const [opened, setOpened] = useState<string | null>(null);
  const current = queue.some((document) => document.type === opened) ? opened : first;

  return (
    <ol className="grid">
      {queue.map((document, index) => {
        const open = document.type === current;
        return (
          <li
            key={document.type}
            className={cn("grid gap-3 border-b border-border py-4 first:pt-0", !open && "py-3")}
          >
            <button
              type="button"
              onClick={() => setOpened(document.type)}
              aria-expanded={open}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-left"
            >
              <span
                className={cn("wrap-anywhere", open ? "font-semibold" : "text-muted-foreground")}
              >
                <span className="pr-2 text-muted-foreground tabular-nums">{index + 1}.</span>
                {label(document)}
                {!document.required && (
                  <span className="pl-2 text-sm font-normal text-muted-foreground"> opsional</span>
                )}
              </span>
              <StateMark document={document} />
            </button>
            {open && (
              <>
                {/* After the re-upload the note is on the earlier file, and the
                    family still needs to read what it was asked to change. */}
                {(document.reason ?? document.previous?.reason) && (
                  <Reason text={document.reason ?? document.previous!.reason} />
                )}
                {document.reopened && document.previous && (
                  <p className="text-sm text-muted-foreground">
                    Yang kamu kirim sebelumnya tetap kami simpan.
                  </p>
                )}
                <Preview key={document.url ?? "none"} document={document} />
                <Picker page={page} document={document} accountId={accountId} />
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const STATE_TEXT: Record<FamilyDocument["state"], string> = {
  MISSING: "Belum ada",
  SAVED: "Tersimpan",
  SENT: "Menunggu dicek",
  NEEDS_FIX: "Perlu diperbaiki",
  VERIFIED: "Sudah dicek",
};

function StateMark({ document }: { document: FamilyDocument }) {
  const { state } = document;
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-sm",
        state === "VERIFIED" && "text-success",
        state === "NEEDS_FIX" && "text-warning",
        state === "MISSING" && "text-muted-foreground",
      )}
    >
      {state === "VERIFIED" && <CheckIcon aria-hidden className="size-4 shrink-0" />}
      {state === "NEEDS_FIX" && <AlertCircleIcon aria-hidden className="size-4 shrink-0" />}
      {STATE_TEXT[state]}
    </span>
  );
}

/** The committee's words, so the family reads the same sentence the staff wrote. */
function Reason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 180;
  return (
    <div className="grid justify-items-start gap-1">
      <p className={cn("text-pretty whitespace-pre-line", long && !open && "line-clamp-4")}>
        Catatan panitia: {text}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="min-h-11 text-sm font-medium underline underline-offset-4"
        >
          {open ? "Ringkas lagi" : "Selengkapnya"}
        </button>
      )}
    </div>
  );
}

function FileLine({ document }: { document: FamilyDocument }) {
  if (!document.file) return null;
  const pdf = document.file.contentType === "application/pdf";
  const Icon = pdf ? FileTextIcon : ImageIcon;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{pdf ? "Berkas PDF" : "Foto"}</span>
      <span className="shrink-0 tabular-nums">· {formatBytes(document.file.byteSize)}</span>
    </p>
  );
}

/**
 * What the family is looking at. With a file, that is their own upload; with
 * nothing yet, a drawn example of the document. Showing the example next to a
 * real file read as the file they sent.
 */
function Preview({ document }: { document: FamilyDocument }) {
  const [failed, setFailed] = useState(false);

  if (!document.file || !document.url) {
    return (
      <div className="grid gap-2">
        <img
          src={DOCUMENT_EXAMPLES[document.type]}
          alt={`Contoh ${label(document)}`}
          className="h-28 w-full rounded-lg border border-border bg-muted/40 object-cover object-top"
        />
        <p className="text-sm text-pretty text-muted-foreground">
          Contohnya seperti ini. Pastikan keempat sudutnya kelihatan dan tulisannya terbaca.
        </p>
      </div>
    );
  }
  if (document.file.contentType === "application/pdf" || failed) {
    return (
      <div className="grid min-w-0 gap-1">
        <FileLine document={document} />
        <a
          href={document.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm font-medium underline underline-offset-4"
        >
          Lihat berkas yang kamu kirim
          <ExternalLinkIcon aria-hidden className="size-4 shrink-0" />
        </a>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <img
        src={document.url}
        alt={`Berkas ${label(document)} yang kamu kirim`}
        onError={() => setFailed(true)}
        className="h-40 w-full rounded-lg border border-border bg-muted/40 object-cover object-top"
      />
      <FileLine document={document} />
    </div>
  );
}

const UPLOAD_HINT = `Foto atau PDF. Paling besar ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB.`;

function Picker({
  page,
  document,
  accountId,
}: {
  page: DocumentsPage;
  document: FamilyDocument;
  accountId: string;
}) {
  const queryClient = useQueryClient();
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: async (file: ChosenFile) => {
      const signed = await api.applicant.documents.beginUpload({
        applicationId: page.applicationId,
        type: document.type,
        contentType: file.contentType,
        byteSize: file.byteSize,
        sha256: file.sha256,
      });
      await putToBucket(signed.uploadUrl, file);
      await api.applicant.documents.save({
        applicationId: page.applicationId,
        type: document.type,
        token: signed.token,
      });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["documents", accountId, page.applicationId] }),
  });

  async function choose(input: HTMLInputElement) {
    const file = input.files?.[0];
    // Cleared straight away, or picking the same file again after a failure
    // fires no change event and the button looks dead.
    input.value = "";
    if (!file) return;
    setProblem(null);
    const ready = await prepare(file, DOCUMENT_MAX_BYTES);
    if (ready === TOO_BIG) {
      setProblem(`Berkasnya lebih dari ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB. Coba foto ulang.`);
      return;
    }
    if (ready === BAD_TYPE) {
      setProblem("Kirim foto atau PDF saja.");
      return;
    }
    send.mutate(ready);
  }

  const busy = send.isPending;
  return (
    <div className="grid gap-2">
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        onChange={(event) => void choose(event.target)}
      />
      <input
        ref={picker}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
        className="sr-only"
        onChange={(event) => void choose(event.target)}
      />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          variant="outline"
          size="touch"
          disabled={busy}
          focusableWhenDisabled
          className="flex-1 justify-center"
          onClick={() => camera.current?.click()}
        >
          <CameraIcon aria-hidden /> Ambil foto
        </Button>
        <Button
          variant="outline"
          size="touch"
          disabled={busy}
          focusableWhenDisabled
          className="flex-1 justify-center"
          onClick={() => picker.current?.click()}
        >
          <UploadIcon aria-hidden /> Pilih berkas
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{busy ? "Mengunggah…" : UPLOAD_HINT}</p>
      {problem && <p className="text-sm text-pretty text-destructive">{problem}</p>}
      {send.isError && (
        <p className="text-sm text-pretty text-destructive">Belum tersimpan. Coba unggah lagi.</p>
      )}
    </div>
  );
}

const MODES = [
  {
    key: "OFFLINE" as const,
    icon: SchoolIcon,
    title: "Datang ke sekolah",
    hint: "Di kampus Madina, Samarinda",
  },
  {
    key: "ONLINE" as const,
    icon: MonitorIcon,
    title: "Lewat video call",
    hint: "Tautannya kami kirim lewat email",
  },
];

function ModePick({ page, accountId }: { page: DocumentsPage; accountId: string }) {
  const queryClient = useQueryClient();
  const name = useId();
  const choose = useMutation({
    mutationFn: (mode: InterviewMode) =>
      api.applicant.documents.chooseInterviewMode({
        applicationId: page.applicationId,
        mode,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["documents", accountId, page.applicationId] }),
  });

  return (
    <fieldset className="grid gap-2">
      <legend className="pb-2 font-semibold">Kamu mau wawancara dengan cara apa?</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {MODES.map(({ key, icon: Icon, title, hint }) => (
          <label
            key={key}
            className={cn(
              "grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-xl border p-3.5 has-focus-visible:ring-2 has-focus-visible:ring-ring",
              page.interviewMode === key ? "border-primary bg-primary/5" : "border-border",
            )}
          >
            <input
              type="radio"
              name={name}
              checked={page.interviewMode === key}
              onChange={() => choose.mutate(key)}
              className="mt-1 size-4 accent-[var(--color-primary)]"
            />
            <span className="flex items-center gap-2 font-medium">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {title}
            </span>
            <span className="col-start-2 text-sm text-pretty text-muted-foreground">{hint}</span>
          </label>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Kamu masih bisa mengubahnya sampai berkas dikirim.
      </p>
      {choose.isError && (
        <p className="text-sm text-pretty text-destructive">Belum tersimpan. Coba pilih lagi.</p>
      )}
    </fieldset>
  );
}

/** The one Submit. Everything above it is already saved; this moves the stage. */
function Send({
  page,
  queue,
  fixing,
  accountId,
}: {
  page: DocumentsPage;
  queue: FamilyDocument[];
  fixing: boolean;
  accountId: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tried, setTried] = useState(false);

  const gaps = queue.filter(
    (document) =>
      document.state === "NEEDS_FIX" || (document.required && document.state === "MISSING"),
  );
  const ready =
    gaps.length === 0 && (page.round === "REREGISTRATION" || page.interviewMode !== null);
  const left = queue.filter(
    (document) => document.required && !isDone(document) && document.state !== "NEEDS_FIX",
  ).length;

  const submit = useMutation({
    mutationFn: () =>
      api.applicant.documents.submit({
        applicationId: page.applicationId,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["applications", accountId] }),
        queryClient.invalidateQueries({ queryKey: ["documents", accountId, page.applicationId] }),
      ]);
      await navigate({
        to: "/status/$applicationId",
        params: { applicationId: page.applicationId },
      });
    },
    onError: () =>
      void queryClient.invalidateQueries({
        queryKey: ["documents", accountId, page.applicationId],
      }),
  });

  return (
    <>
      {/* Only the good news. What is still missing is said once, by the bar below. */}
      {!fixing && left === 0 && (
        <p className="text-sm text-muted-foreground">Semua dokumen wajib sudah ada.</p>
      )}
      <div className="sticky bottom-0 -mx-[min(1.25rem,6vw)] grid gap-2 border-t border-border bg-background px-[min(1.25rem,6vw)] pt-3 pb-4">
        {tried && !ready && (
          <p role="alert" className="flex items-start gap-2 text-sm text-pretty text-destructive">
            <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {gaps.length === 0
                ? "Pilih dulu cara wawancaranya."
                : gaps.length === 1
                  ? `${nameList(gaps)} belum diunggah.`
                  : `Masih kurang ${gaps.length} dokumen: ${nameList(gaps)}.`}
            </span>
          </p>
        )}
        {!tried && !ready && (
          <p className="text-sm text-muted-foreground">
            {gaps.length === 0
              ? "Pilih dulu cara wawancaranya."
              : fixing
                ? `Unggah ulang ${nameList(gaps)} dulu.`
                : `Masih kurang ${gaps.length === 1 ? nameList(gaps) : `${gaps.length} dokumen wajib`}.`}
          </p>
        )}
        {submit.isError && (
          <p className="text-sm text-pretty text-destructive">Belum terkirim. Coba lagi.</p>
        )}
        <Button
          size="touch"
          disabled={submit.isPending}
          className="w-full justify-center"
          onClick={() => {
            setTried(true);
            if (ready) submit.mutate();
          }}
        >
          {submit.isPending ? "Mengirim…" : fixing ? "Kirim perbaikan" : "Kirim dokumen"}
        </Button>
      </div>
    </>
  );
}

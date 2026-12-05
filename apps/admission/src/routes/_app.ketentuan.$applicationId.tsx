import { ORPCError } from "@mbs/api-client/rpc";
import { AcceptAgreementInput, type AgreementPage } from "@mbs/api-contract";
import { formatDate, formatDateTime } from "@mbs/school-config/format";
import { Button } from "@mbs/ui/components/button";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { agreementQuery, api } from "../api.ts";
import { TextField } from "../field.tsx";
import { schoolName } from "../format.ts";

export const Route = createFileRoute("/_app/ketentuan/$applicationId")({
  loader: async ({ context: { queryClient, account }, params }) => {
    try {
      await queryClient.ensureQueryData(agreementQuery(account.id, params.applicationId));
    } catch (error) {
      // A child that was not accepted has no agreement, the same as one that is not theirs.
      if (error instanceof ORPCError && ["NOT_FOUND", "BAD_REQUEST"].includes(error.code)) {
        throw notFound();
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: "Ketentuan sekolah · Madina Boarding School" }] }),
  component: Agreement,
});

function Agreement() {
  const { account } = Route.useRouteContext();
  const { applicationId } = Route.useParams();
  const { data: page } = useSuspenseQuery({
    ...agreementQuery(account.id, applicationId),
    refetchOnMount: "always",
  });
  const school = schoolName(page.schoolKey);
  const shown = page.accepted ?? page.agreement;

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
        <h1 tabIndex={-1} className="text-xl font-semibold text-balance outline-none">
          Ketentuan {school}
        </h1>
        {page.accepted ? (
          <p className="text-sm text-pretty wrap-anywhere text-muted-foreground">
            Versi {page.accepted.version}, disetujui {page.accepted.typedName},{" "}
            {formatDateTime(page.accepted.at)}
          </p>
        ) : (
          page.agreement && (
            <p className="text-sm text-muted-foreground">
              Versi {page.agreement.version}, diperbarui {formatDate(page.agreement.savedAt)}
            </p>
          )
        )}
      </div>
      {shown ? (
        <p className="text-pretty wrap-anywhere whitespace-pre-line">{shown.body}</p>
      ) : (
        <p className="text-pretty text-muted-foreground">
          Sekolah belum menuliskan ketentuannya. Kalau lama, hubungi panitia PPDB {school}.
        </p>
      )}
      {!page.accepted && page.agreement && (
        <div className="sticky bottom-0 -mx-[min(1.25rem,6vw)] border-t border-border bg-background px-[min(1.25rem,6vw)] pt-3 pb-4">
          <Accept page={page} agreementVersionId={page.agreement.id} accountId={account.id} />
        </div>
      )}
    </>
  );
}

const NAME_FIELD = AcceptAgreementInput.shape.typedName;

function Accept({
  page,
  agreementVersionId,
  accountId,
}: {
  page: AgreementPage;
  agreementVersionId: string;
  accountId: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [key] = useState(() => crypto.randomUUID());
  const toStatus = () =>
    navigate({ to: "/status/$applicationId", params: { applicationId: page.applicationId } });

  const accept = useMutation({
    mutationFn: (typedName: string) =>
      api.applicant.reregistration.accept({
        applicationId: page.applicationId,
        agreementVersionId,
        typedName,
        idempotencyKey: key,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["applications", accountId] });
      await queryClient.invalidateQueries({ queryKey: ["agreement", accountId] });
      await toStatus();
    },
    onError: async (failure) => {
      if (failure instanceof ORPCError && failure.code === "ALREADY_HANDLED") {
        await queryClient.invalidateQueries({ queryKey: ["applications", accountId] });
        await toStatus();
        return;
      }
      if (failure instanceof ORPCError && failure.code === "AGREEMENT_CHANGED") {
        await queryClient.invalidateQueries({ queryKey: ["agreement", accountId] });
      }
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = NAME_FIELD.safeParse(name);
    if (!parsed.success) {
      // Rendered first, so the field is read out with its error when it takes focus.
      flushSync(() => setError(parsed.error.issues[0]?.message));
      document.getElementById("guardian")?.focus();
      return;
    }
    setError(undefined);
    accept.mutate(parsed.data);
  }

  const changed = accept.error instanceof ORPCError && accept.error.code === "AGREEMENT_CHANGED";
  return (
    <form noValidate onSubmit={submit} className="grid gap-3">
      <TextField
        field="guardian"
        label="Nama lengkap orang tua/wali"
        hint="Dengan mengetik nama, kamu menyetujui ketentuan di atas."
        error={error}
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="name"
      />
      {changed && (
        <p role="alert" className="text-sm text-pretty text-warning">
          Ketentuannya baru saja diperbarui. Baca versi yang baru di atas, lalu setujui lagi.
        </p>
      )}
      {accept.isError && !changed && (
        <p role="alert" className="text-sm text-pretty text-destructive">
          Persetujuan belum terkirim. Coba lagi.
        </p>
      )}
      <Button
        type="submit"
        size="touch"
        disabled={accept.isPending}
        className="w-full justify-center"
      >
        {accept.isPending ? "Mengirim…" : "Setuju"}
      </Button>
    </form>
  );
}

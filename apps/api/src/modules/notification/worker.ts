import { randomUUID } from "node:crypto";

import { createSessionConnection, type Database, type SessionConnection } from "@mbs/db";
import { SIGN_IN_CODE_TEMPLATE } from "@mbs/school-config";
import type { FastifyBaseLogger } from "fastify";

import { SendError, SMTP_TIMEOUT_MS, type Mailer, type OutgoingEmail } from "./email.ts";
import {
  attachmentsFor,
  claimNext,
  failAbandonedCodes,
  insertSignInCodeNotification,
  recordFailure,
  recordSent,
  undoClaim,
  type NotificationRow,
} from "./outbox.ts";
import { TEMPLATES, type RenderedEmail } from "./templates.ts";

export const RETRY_MINUTES = [1, 5, 30, 120, 720] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const LEASE_SECONDS = (6 * SMTP_TIMEOUT_MS) / 1000;

export const WORKER_LOCK_KEY = 7_316_041;

class LockTimeout extends Error {}

type WorkerOptions = {
  db: Database;
  databaseUrl: string;
  mailer: Mailer;
  log: FastifyBaseLogger;
  codeMinutes: number;
  leaseSeconds?: number;
  pollMs?: number;
  timeoutMs?: number;
  batchSize?: number;
  now?: () => Date;
  /** Runs each tick before sending, only in the process that holds the outbox lock. */
  publishResults?: (isStopped: () => boolean) => Promise<unknown>;
};

export type NotificationWorker = ReturnType<typeof createNotificationWorker>;

export function createNotificationWorker(options: WorkerOptions) {
  const { db, mailer, log, codeMinutes } = options;
  const leaseSeconds = options.leaseSeconds ?? LEASE_SECONDS;
  const pollMs = options.pollMs ?? 5_000;
  const timeoutMs = options.timeoutMs ?? 2_000;
  const batchSize = options.batchSize ?? 20;
  const now = options.now ?? (() => new Date());

  const codes = new Map<string, { email: RenderedEmail; expiresAt: number }>();
  let timer: NodeJS.Timeout | null = null;
  let ticking: Promise<void> | null = null;
  let current: Promise<number> | null = null;
  let codeTimer: NodeJS.Timeout | null = null;
  let sendingCodes: Promise<void> | null = null;
  let codesAgain = false;
  let lock: SessionConnection | null = null;
  let lockState: "held" | "waiting" | "failing" | null = null;
  let running = false;
  let stopped: Promise<void> | null = null;

  async function sendOne(row: NotificationRow) {
    if (row.attemptCount > MAX_ATTEMPTS) {
      codes.delete(row.id);
      await recordFailure(db, row, {
        errorClass: "TooManyAttempts",
        responseCode: null,
        retryAt: null,
      });
      return;
    }

    const email = messageOf(row);
    if (!email) {
      codes.delete(row.id);
      await recordFailure(db, row, {
        errorClass: "CodeUnavailable",
        responseCode: null,
        retryAt: null,
      });
      return;
    }

    let responseCode: string | null;
    try {
      const attachments = await attachmentsFor(db, row);
      ({ responseCode } = await mailer.send({
        id: row.id,
        to: row.recipient,
        ...email,
        ...(attachments.length > 0 && { attachments }),
      }));
    } catch (error) {
      const failure = error instanceof SendError ? error : new SendError("Unknown", null);
      const retryAt = retryTime(row);
      log.warn(
        {
          notificationId: row.id,
          attempt: row.attemptCount,
          errorClass: failure.errorClass,
          responseCode: failure.responseCode,
          retrying: retryAt !== null,
        },
        "notification send failed",
      );
      await recordFailure(db, row, {
        errorClass: failure.errorClass,
        responseCode: failure.responseCode,
        retryAt,
      });
      if (!retryAt) codes.delete(row.id);
      return;
    }
    codes.delete(row.id);
    let recorded: boolean;
    try {
      recorded = await recordSent(db, row, responseCode).catch(() =>
        recordSent(db, row, responseCode),
      );
    } catch (error) {
      log.error(
        { notificationId: row.id, errorClass: classOf(error) },
        "notification was sent but not recorded as sent",
      );
      throw error;
    }
    if (!recorded) {
      log.warn({ notificationId: row.id }, "notification sent, but its claim was no longer held");
    }
  }

  async function sendOneWithoutEndingBatch(row: NotificationRow) {
    try {
      await sendOne(row);
    } catch (error) {
      log.error(
        { notificationId: row.id, errorClass: classOf(error) },
        "notification worker failed to record a sign-in code",
      );
    }
  }

  function messageOf(row: NotificationRow): Omit<OutgoingEmail, "id" | "to"> | null {
    if (row.templateKey === SIGN_IN_CODE_TEMPLATE) {
      const held = codes.get(row.id);
      if (!held || held.expiresAt <= now().getTime()) return null;
      return held.email;
    }
    if (row.subject === null || row.bodyText === null) return null;
    return { subject: row.subject, text: row.bodyText, html: row.bodyHtml ?? "" };
  }

  function retryTime(row: NotificationRow) {
    const minutes = RETRY_MINUTES[row.attemptCount - 1];
    if (minutes === undefined) return null;
    const at = new Date(now().getTime() + minutes * 60_000);
    const code = codes.get(row.id);
    if (code && code.expiresAt <= at.getTime()) return null;
    return at;
  }

  async function sendUpTo(
    claim: () => Promise<NotificationRow | null>,
    mayClaim: () => Promise<boolean>,
    send: (row: NotificationRow) => Promise<void>,
  ) {
    let sent = 0;
    while (sent < batchSize) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      if (!(await mayClaim()) || stopped) break;
      // oxlint-disable-next-line eslint/no-await-in-loop
      const row = await claim();
      if (!row) break;
      if (stopped) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await undoClaim(db, row);
        break;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop
      await send(row);
      sent += 1;
    }
    return sent;
  }

  async function sendBatch() {
    await failAbandonedCodes(db, codeMinutes * 60 + leaseSeconds);
    return sendUpTo(() => claimNext(db, leaseSeconds, "queue"), holdLock, sendOne);
  }

  async function publishThenSend() {
    try {
      await options.publishResults?.(() => stopped !== null);
    } catch (error) {
      log.error({ errorClass: classOf(error) }, "notification worker failed to publish results");
    }
    return sendBatch();
  }

  function runBatch(): Promise<number> {
    current ??= publishThenSend().finally(() => {
      current = null;
    });
    return current;
  }

  async function sendCodes() {
    if (codes.size > 0) {
      const sent = await sendUpTo(
        () => claimNext(db, leaseSeconds, { codes: [...codes.keys()] }),
        async () => codes.size > 0,
        sendOneWithoutEndingBatch,
      );
      if (sent >= batchSize) codesAgain = true;
    }
    const at = now().getTime();
    for (const [id, held] of codes) if (held.expiresAt <= at) codes.delete(id);
  }

  function wake() {
    if (stopped) return;
    if (sendingCodes) {
      codesAgain = true;
      return;
    }
    if (codeTimer) clearTimeout(codeTimer);
    codeTimer = null;
    sendingCodes = sendCodes()
      .catch((error: unknown) => {
        log.error(
          { errorClass: classOf(error) },
          "notification worker failed to send sign-in codes",
        );
      })
      .finally(() => {
        sendingCodes = null;
        if (codesAgain) {
          codesAgain = false;
          wake();
        } else if (codes.size > 0 && !stopped) {
          codeTimer = setTimeout(wake, pollMs);
        }
      });
  }

  function bounded<T>(work: Promise<T>) {
    let timeout: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new LockTimeout()), timeoutMs);
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timeout));
  }

  async function holdLock() {
    if (stopped) return false;
    if (lock) {
      const lost = await bounded(lock<{ held: boolean }[]>`
        select exists (
          select from pg_locks
          where locktype = 'advisory' and pid = pg_backend_pid() and granted
            and classid = 0 and objid = ${WORKER_LOCK_KEY}::oid and objsubid = 1
        ) as held
      `).then(([row]) => (row?.held === true ? null : "LockGone"), classOf);
      if (!lost) return true;
      log.warn({ errorClass: lost }, "notification worker lost the outbox lock");
      lockState = "failing";
      void dropLock();
      return false;
    }
    const connection = createSessionConnection(options.databaseUrl);
    let failure: string | null = null;
    const held = await bounded(connection<{ held: boolean }[]>`
      select pg_try_advisory_lock(${WORKER_LOCK_KEY}::bigint) as held
    `).then(
      ([row]) => row?.held === true,
      (error: unknown) => {
        failure = classOf(error);
        return false;
      },
    );
    if (held && stopped) {
      void connection.end({ timeout: 0 });
      return false;
    }
    if (held) {
      if (lockState) log.info({ after: lockState }, "notification worker took the outbox lock");
      lockState = "held";
      lock = connection;
      return true;
    }
    void connection.end({ timeout: 0 });
    if (failure) {
      if (lockState !== "failing") {
        log.warn({ errorClass: failure }, "notification worker could not take the outbox lock");
      }
      lockState = "failing";
    } else {
      if (lockState !== "waiting") log.info("another process sends the outbox; this worker waits");
      lockState = "waiting";
    }
    return false;
  }

  async function dropLock() {
    const held = lock;
    lock = null;
    await held?.end({ timeout: 0 });
  }

  async function tick() {
    timer = null;
    let claimed = 0;
    let held = false;
    try {
      held = await holdLock();
      if (held) claimed = await runBatch();
    } catch (error) {
      log.error({ errorClass: classOf(error) }, "notification worker failed a batch");
    }
    if (!running) return;
    schedule(held && claimed >= batchSize ? 0 : pollMs);
  }

  function schedule(ms: number) {
    timer = setTimeout(() => {
      ticking = tick().finally(() => {
        ticking = null;
      });
    }, ms);
  }

  return {
    async poll() {
      return (await holdLock()) ? runBatch() : 0;
    },

    start() {
      if (stopped) throw new Error("A stopped notification worker cannot start again");
      if (running) return;
      running = true;
      schedule(0);
    },

    stop() {
      stopped ??= (async () => {
        running = false;
        if (timer) clearTimeout(timer);
        if (codeTimer) clearTimeout(codeTimer);
        timer = null;
        codeTimer = null;
        await bounded(Promise.all([ticking, current, sendingCodes])).catch(() => undefined);
        await bounded(dropLock()).catch(() => undefined);
        codes.clear();
        mailer.close();
      })();
      return stopped;
    },

    async sendSignInCode(recipient: string, code: string) {
      if (stopped) throw new Error("A stopped notification worker cannot send");
      const id = randomUUID();
      codes.set(id, {
        email: TEMPLATES[SIGN_IN_CODE_TEMPLATE].render({ code, minutes: codeMinutes }),
        expiresAt: now().getTime() + codeMinutes * 60_000,
      });
      try {
        await insertSignInCodeNotification(db, id, recipient);
      } catch (error) {
        codes.delete(id);
        throw error;
      }
      wake();
      return id;
    },
  };
}

/** Drizzle wraps the driver's error, so the innermost one says what went wrong. */
function classOf(error: unknown) {
  let inner = error;
  while (inner instanceof Error && inner.cause instanceof Error) inner = inner.cause;
  if (!(inner instanceof Error)) return typeof inner;
  const code = "code" in inner && typeof inner.code === "string" ? ` ${inner.code}` : "";
  return `${inner.constructor.name}${code}`;
}

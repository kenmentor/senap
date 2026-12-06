import { serve } from "@hono/node-server";
import mongoose from "mongoose";
import app, { sessions } from "./app.js";
import { INSTANCE_ID } from "./instance.js";
import { loadRegisteredSessionIds } from "./sessions/session-registry.js";
import { startJobWorker } from "./sessions/job-runner.js";
import {
  isLeader,
  releaseLeadership,
  startHeartbeat,
  tryAcquireLeadership,
  watchLeadership,
} from "./sessions/leader.js";
import { ensureMongo } from "./sessions/mongo.js";
import { serverStatus, setBootState, setReconcile } from "./health-status.js";

const port = Number(process.env.PORT ?? 3001);
const BOOT_AT = new Date(serverStatus().bootAt);
void BOOT_AT;

// Safety net: one session's stray failure must never kill the whole server
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
});

const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Hono server listening on http://localhost:${info.port} (instance ${INSTANCE_ID})`);
  void electAndBoot();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Predictable lifecycle:
 *  1. Only the leader dials WhatsApp (Mongo lock, 10s heartbeat / 30s
 *     takeover). Standbys answer /health but refuse socket writes with 503,
 *     so two copies can never REPLACED-fight.
 *  2. The leader pre-creates every registered session FIRST (status
 *     "starting") so the dashboard sees Starting… instead of 404, then
 *     dials them one by one.
 *  3. A 60s reconciler revives anything that died, forever. Same tick,
 *     same order, same logs — the behaviour you can set your watch by.
 */
async function electAndBoot(): Promise<void> {
  if (await tryAcquireLeadership()) {
    startHeartbeat();
    await bootLeader();
  } else {
    setBootState("standby");
    console.log(`Standby (${INSTANCE_ID}) — another instance holds the lock. No sockets dialled here.`);
  }
  // Keep watching: a standby becomes leader when the lock goes stale;
  // a leader that loses the row steps down (handled inside).
  watchLeadership(() => void bootLeader());
  startReconciler();
}

let booted = false;
async function bootLeader(): Promise<void> {
  if (booted || !isLeader()) return;
  booted = true;
  setBootState("starting");
  startJobWorker(sessions);
  // Prewarm synchronously so reads show "starting" not 404, mark live fast,
  // then dial in the background with a concurrency limit. A single hanging
  // line must never head-of-line-block every other line (old code awaited
  // each 90s start serially).
  try {
    const ids = await loadRegisteredSessionIds();
    for (const id of ids) sessions.prewarm(id);
    setBootState("live");
    if (ids.length === 0) {
      console.log("Boot: no registered sessions.");
    } else {
      console.log(`Boot: starting ${ids.length} session(s) in background…`);
      void dialAll(ids).then(() => console.log("Boot: all registered sessions dialled."));
    }
  } catch (err) {
    console.error("Boot: registry unreachable at boot — reconciler will retry.", err instanceof Error ? err.message : err);
    setBootState("live");
  }
}

/** Parallel dial pool: max 3 concurrent, small stagger to avoid a WA burst. */
async function dialAll(ids: string[]): Promise<void> {
  const CONCURRENCY = 3;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      if (!isLeader()) {
        console.log("Boot: lost leadership mid-boot — stopping dial.");
        return;
      }
      await startWithRetry(id);
      await sleep(400);
    }
  });
  await Promise.all(workers);
}

async function bootResilient(): Promise<void> {
  // Kept for compat: bootLeader now uses dialAll(); this is only used if
  // called directly. Delegates to the parallel pool.
  let ids: string[] = [];
  try {
    ids = await loadRegisteredSessionIds();
  } catch (err) {
    console.error("Boot: registry unreachable.", err instanceof Error ? err.message : err);
    return;
  }
  for (const id of ids) sessions.prewarm(id);
  await dialAll(ids);
}

async function startWithRetry(userId: string, maxAttempts = 5): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (sessions.getSession(userId)?.isConnected()) return;
      await sessions.startSession(userId);
      console.log(`Boot: session ${userId} started`);
      return;
    } catch (err) {
      const wait = Math.min(5000 * attempt, 30_000);
      console.error(
        `Boot: session ${userId} failed (attempt ${attempt}/${maxAttempts}):`,
        err instanceof Error ? err.message : err,
      );
      if (attempt < maxAttempts) await sleep(wait);
    }
  }
}

function startReconciler(): void {
  setInterval(() => {
    if (!isLeader()) return; // standbys never touch sockets
    void reconcile().catch((err) => console.error("Reconcile failed:", err));
    void sessions.sweepAbandoned().catch((err) => console.error("Sweep failed:", err));
    // Bounded collections: retire terminal jobs/reminders hourly (throttled inside).
    void import("./sessions/hygiene.js")
      .then((m) => m.sweepTerminalData())
      .catch((err) => console.error("Hygiene sweep failed:", err));
    try {
      sessions.trimAll();
    } catch {
      /* best effort */
    }
  }, 60_000);
  console.log("Reconciler armed (60s tick, leader only).");
}

let reconcileRunning = false;
/** Revive anything that should be running but isn't (never touch parked/logged-out). */
async function reconcile(): Promise<void> {
  if (reconcileRunning) {
    setReconcile("previous tick still running — skipped");
    return;
  }
  reconcileRunning = true;
  // Mongo ping first: a dropped connection reads as "no sessions" and would
  // wrongly look like an empty registry — fail closed instead.
  try {
    await ensureMongo();
    await mongoose.connection.db?.admin().ping();
  } catch {
    setReconcile("mongo unreachable — skipped");
    reconcileRunning = false;
    return;
  }
  let ids: string[];
  try {
    ids = await loadRegisteredSessionIds();
  } catch {
    setReconcile("registry unreadable — skipped");
    reconcileRunning = false;
    return; // DB down — next tick
  }
  // Collect revive targets first, then dial in parallel (max 3). Serial
  // awaits here used to head-of-line-block for 90s+ per dead line.
  const toRevive: string[] = [];
  const toUnstuck: string[] = [];
  try {
    const { isStaleStarting } = await import("./sessions/hygiene.js");
    for (const id of ids) {
      if (sessions.isParked(id)) continue;
      const s = sessions.getSession(id);
      if (!s) {
        sessions.prewarm(id);
        toRevive.push(id);
      } else if (s.status === "closed") {
        // Quiet QR cycle owns the cadence until its timer fires — forcing a
        // redial here would undo the slowdown and spam WhatsApp with dials.
        if (s.nextDialAt() > Date.now()) continue;
        toRevive.push(id);
      } else if (s.status === "starting" && isStaleStarting(s.status, s.lastTouchedAt(), Date.now())) {
        toUnstuck.push(id);
      }
      // status "logged_out" needs a fresh QR scan — left for the user on /dashboard/link.
    }
  } catch {
    /* next tick */
  }
  let revived = 0;
  let unstuck = 0;
  const all = [
    ...toRevive.map((id) => ({ id, kind: "revive" as const })),
    ...toUnstuck.map((id) => ({ id, kind: "unstuck" as const })),
  ];
  if (all.length > 0) {
    console.log(`Reconcile: reviving ${all.length} session(s): ${all.map((a) => a.id).join(", ")}`);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, all.length) }, async () => {
      while (cursor < all.length) {
        const job = all[cursor++];
        console.log(`Reconcile: ${job.kind} session ${job.id}`);
        await startWithRetry(job.id, 2);
        if (job.kind === "revive") revived++;
        else unstuck++;
      }
    });
    await Promise.all(workers);
  }
  const note =
    revived === 0 && unstuck === 0
      ? `ok — ${ids.length} registered, all alive`
      : `ok — revived ${revived}/${ids.length}, unstuck ${unstuck}`;
  // Hourly heartbeat line: proves the process is alive for 2-week runs.
  const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  setReconcile(note);
  console.log(
    `Reconcile: ${note} (uptime ${Math.floor((Date.now() - BOOT_AT.getTime()) / 3600000)}h, rss ${memMb}MB)`,
  );
  reconcileRunning = false;
}

/** Graceful shutdown: release the lock FIRST so the next deploy takes over
 *  instantly, then close sockets (avoids the REPLACED fight during deploys). */
async function shutdown(signal: string): Promise<void> {
  console.log(`Shutdown (${signal}) — releasing leadership, closing sockets…`);
  try {
    await releaseLeadership();
  } catch {
    /* best effort */
  }
  try {
    for (const s of sessions.listSessions()) {
      const sess = sessions.getSession(s.userId);
      if (sess && s.connected) await sess.stop().catch(() => {});
    }
  } catch {
    /* best effort */
  }
  try {
    await mongoose.disconnect().catch(() => {});
  } catch {
    /* best effort */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

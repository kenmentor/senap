import { ensureMongo } from "./mongo.js";
import mongoose from "mongoose";

/**
 * Stability hygiene: bounded collections. Terminal rows (done/failed jobs,
 * done reminders) are audit trail, not working set — retire them after 30d
 * so the working collections stay small and indexes stay hot. Pending and
 * running jobs are NEVER touched, no matter their age.
 */

export const TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60_000;
const SWEEP_INTERVAL_MS = 60 * 60_000;
let lastSweepAt = 0;

/** Pure: a dial stuck in "starting" past the timeout needs a revive kick. */
export function isStaleStarting(status: string, lastTouchMs: number, nowMs: number, timeoutMs = 5 * 60_000): boolean {
  if (status !== "starting") return false;
  return nowMs - lastTouchMs > timeoutMs;
}

export function cutoffDate(nowMs = Date.now()): Date {
  return new Date(nowMs - TERMINAL_RETENTION_MS);
}

export interface SweepResult {
  ran: boolean;
  jobsDeleted: number;
  remindersDeleted: number;
}

/** Hourly-throttled, best-effort, leader-only (called from the reconciler). */
export async function sweepTerminalData(nowMs = Date.now()): Promise<SweepResult> {
  if (nowMs - lastSweepAt < SWEEP_INTERVAL_MS) return { ran: false, jobsDeleted: 0, remindersDeleted: 0 };
  lastSweepAt = nowMs;
  let jobsDeleted = 0;
  let remindersDeleted = 0;
  try {
    await ensureMongo();
    const db = mongoose.connection.db;
    if (!db) return { ran: true, jobsDeleted, remindersDeleted };
    const cutoff = cutoffDate(nowMs);
    try {
      const r = await db.collection("agentjobs").deleteMany({
        status: { $in: ["done", "failed"] },
        createdAt: { $lt: cutoff },
      });
      jobsDeleted = r.deletedCount ?? 0;
    } catch {
      /* best effort */
    }
    try {
      const r = await db.collection("reminders").deleteMany({
        done: true,
        createdAt: { $lt: cutoff },
      });
      remindersDeleted = r.deletedCount ?? 0;
    } catch {
      /* best effort */
    }
  } catch {
    /* mongo down — next hour */
  }
  if (jobsDeleted > 0 || remindersDeleted > 0) {
    console.log(`Hygiene: retired ${jobsDeleted} terminal job(s), ${remindersDeleted} done reminder(s) older than 30d.`);
  }
  return { ran: true, jobsDeleted, remindersDeleted };
}

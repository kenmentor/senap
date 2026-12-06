/**
 * Adaptive participation memory — the "board that knows the settings".
 *
 * Every group learns its own bar. A static threshold is either too chatty
 * for a 200-member room or numb for a 12-member room, and neither the owner
 * nor the model can hand-tune each one. So each group keeps a tiny memory:
 *
 *   speak / silent / quotedBack counts + a bias in [-0.15, +0.15]
 *
 * Signals (all observable, no extra model calls):
 *  - quotedBack: someone quote-replied to OUR message = strongest "welcome"
 *    signal in a group (thread continuation). High quote rate -> we are
 *    wanted -> bias negative (chattier).
 *  - speak share: our % of group traffic. Humans don't dominate rooms;
 *    >30% own-share with low quotes = we are noise -> bias positive (quieter).
 *  - silence share: >85% silent in an ACTIVE managed room with near-misses
 *    (presence nudges firing) = numb -> recommend lowering the bar.
 *
 * Writes are throttled (once per 5 min per group max) — this rides the hot
 * message path, so it must never add a DB roundtrip per message. All reads
 * are in-memory after the first load; DB is just durability across restarts.
 */

export interface AdaptState {
  speak: number;
  silent: number;
  quotedBack: number;
  /** Learned offset applied to the configured threshold. Negative = chattier. */
  bias: number;
  recommendation: string;
}

const mem = new Map<string, { speak: number; silent: number; quotedBack: number; bias: number; lastWrite: number }>();
const WRITE_THROTTLE_MS = 5 * 60_000;
const BIAS_MIN = -0.15;
const BIAS_MAX = 0.15;

const keyOf = (userId: string, groupJid: string): string => `${userId}::${groupJid}`;

function clampBias(b: number): number {
  return Math.min(BIAS_MAX, Math.max(BIAS_MIN, b));
}

/** Size penalty: big rooms punish chattiness (research: unrestricted discussion dissatisfies). */
export function sizePenalty(members: number): number {
  if (members <= 20) return 0;
  return Math.min(0.15, Math.floor((members - 20) / 50) * 0.05 + 0.05);
}

/** Effective bar = configured + learned bias + size penalty, clamped. */
export function effectiveBar(base: number, members: number, bias: number): number {
  const v = base + bias + sizePenalty(members);
  return Math.min(0.85, Math.max(0.15, Math.round(v * 100) / 100));
}

async function loadFromDb(userId: string, groupJid: string): Promise<{ speak: number; silent: number; quotedBack: number; bias: number } | null> {
  try {
    const [{ default: mongoose }] = await Promise.all([import("mongoose")]);
    const { ensureMongo } = await import("../mongo.js");
    await ensureMongo();
    const doc = (await mongoose.connection.db
      ?.collection("groupadapt")
      .findOne({ _id: keyOf(userId, groupJid) } as never)) as unknown as {
      speak?: number; silent?: number; quotedBack?: number; bias?: number;
    } | null;
    if (!doc) return null;
    return {
      speak: Number(doc.speak ?? 0) || 0,
      silent: Number(doc.silent ?? 0) || 0,
      quotedBack: Number(doc.quotedBack ?? 0) || 0,
      bias: clampBias(Number(doc.bias ?? 0) || 0),
    };
  } catch {
    return null;
  }
}

async function saveToDb(userId: string, groupJid: string): Promise<void> {
  try {
    const s = mem.get(keyOf(userId, groupJid));
    if (!s) return;
    const [{ default: mongoose }] = await Promise.all([import("mongoose")]);
    const { ensureMongo } = await import("../mongo.js");
    await ensureMongo();
    await mongoose.connection.db?.collection("groupadapt").updateOne(
      { _id: keyOf(userId, groupJid) } as never,
      { $set: { userId, groupJid, speak: s.speak, silent: s.silent, quotedBack: s.quotedBack, bias: s.bias, at: new Date() } },
      { upsert: true },
    );
    s.lastWrite = Date.now();
  } catch {
    /* durability is best-effort */
  }
}

function maybeFlush(userId: string, groupJid: string): void {
  const s = mem.get(keyOf(userId, groupJid));
  if (!s) return;
  if (Date.now() - s.lastWrite >= WRITE_THROTTLE_MS) void saveToDb(userId, groupJid);
}

function recommend(speak: number, silent: number, quotedBack: number, mode: string): string {
  const total = speak + silent;
  if (total < 20) return "learning — not enough traffic yet";
  const silentRate = silent / total;
  const quoteRate = speak > 0 ? quotedBack / speak : 0;
  if (silentRate > 0.85 && mode !== "quiet") return "numb — consider lowering the bar to 0.25-0.35 or switching mode to active";
  if (silentRate > 0.85) return "very quiet by design (quiet mode) — healthy if intentional";
  if (quoteRate > 0.3) return "healthy — room quotes back, presence wanted";
  if (speak / Math.max(1, total) > 0.3 && quoteRate < 0.05) return "noisy — consider raising the bar or quiet mode, room rarely engages back";
  return "healthy";
}

/** Load (memory-first, DB-backed) adapt state for a group. Never throws. */
export async function loadAdapt(userId: string, groupJid: string, mode: string): Promise<AdaptState> {
  const k = keyOf(userId, groupJid);
  let s = mem.get(k);
  if (!s) {
    const db = await loadFromDb(userId, groupJid).catch(() => null);
    s = { speak: db?.speak ?? 0, silent: db?.silent ?? 0, quotedBack: db?.quotedBack ?? 0, bias: db?.bias ?? 0, lastWrite: Date.now() };
    mem.set(k, s);
  }
  return { speak: s.speak, silent: s.silent, quotedBack: s.quotedBack, bias: s.bias, recommendation: recommend(s.speak, s.silent, s.quotedBack, mode) };
}

/** Record that we spoke in this group. Adjusts bias when enough data exists. */
export function recordSpeak(userId: string, groupJid: string): void {
  const k = keyOf(userId, groupJid);
  const s = mem.get(k) ?? { speak: 0, silent: 0, quotedBack: 0, bias: 0, lastWrite: 0 };
  s.speak += 1;
  tuneBias(s);
  mem.set(k, s);
  maybeFlush(userId, groupJid);
}

/** Record that we stayed silent on a group message. */
export function recordSilent(userId: string, groupJid: string): void {
  const k = keyOf(userId, groupJid);
  const s = mem.get(k) ?? { speak: 0, silent: 0, quotedBack: 0, bias: 0, lastWrite: 0 };
  s.silent += 1;
  mem.set(k, s);
  maybeFlush(userId, groupJid);
}

/** Record that someone quote-replied to OUR message (strong welcome signal). */
export function recordQuotedBack(userId: string, groupJid: string): void {
  const k = keyOf(userId, groupJid);
  const s = mem.get(k) ?? { speak: 0, silent: 0, quotedBack: 0, bias: 0, lastWrite: 0 };
  s.quotedBack += 1;
  tuneBias(s);
  mem.set(k, s);
  maybeFlush(userId, groupJid);
}

function tuneBias(s: { speak: number; quotedBack: number; bias: number }): void {
  if (s.speak < 10) return; // need a sample before judging
  const rate = s.quotedBack / Math.max(1, s.speak);
  if (rate > 0.3 && s.bias > BIAS_MIN) s.bias = clampBias(s.bias - 0.05);
  else if (rate < 0.05 && s.bias < BIAS_MAX) s.bias = clampBias(s.bias + 0.05);
}

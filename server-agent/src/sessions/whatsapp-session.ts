import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type WAVersion,
} from "@whiskeysockets/baileys";
import type { Contact } from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import qrcode from "qrcode-terminal";
import type { WAMessage } from "@whiskeysockets/baileys";
import sendWithTyping from "./whatsapp-sender.js";
import { prepareCustomerMessage } from "./message-skill.js";

/** Live WA Web version for fresh dials (see dial()). Process-lifetime cache. */
let cachedWaVersion: WAVersion | null = null;

const WA_VERSION_TIMEOUT_MS = 15_000;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    (t as unknown as { unref?: () => void }).unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function loadVersionFromDb(): Promise<WAVersion | null> {
  try {
    const [{ default: mongoose }] = await Promise.all([import("mongoose")]);
    const { ensureMongo } = await import("./mongo.js");
    await ensureMongo();
    const coll = mongoose.connection.db?.collection("wameta");
    const doc = await coll?.findOne({ _id: "wa-version" } as never);
    const v = (doc as { version?: unknown } | null)?.version;
    if (Array.isArray(v) && v.length >= 2 && v.every((n) => typeof n === "number")) {
      return v as WAVersion;
    }
    return null;
  } catch {
    return null;
  }
}

async function saveVersionToDb(v: WAVersion): Promise<void> {
  try {
    const [{ default: mongoose }] = await Promise.all([import("mongoose")]);
    const { ensureMongo } = await import("./mongo.js");
    await ensureMongo();
    const coll = mongoose.connection.db?.collection("wameta");
    await coll?.updateOne({ _id: "wa-version" } as never, { $set: { version: v, at: new Date() } }, { upsert: true });
  } catch {
    /* cache is best-effort */
  }
}

/**
 * Pinned known-good WA Web version (verified live 2026-12-06: client_revision
 * 1057578925). Used when web.whatsapp.com is unreachable from the server AND
 * no proven last-good version exists. WhatsApp waves move this forward every
 * few weeks — when 405s return, refresh this pin from web.whatsapp.com/sw.js
 * (`client_revision`) and redeploy. The Mongo last-good row (written only on
 * a proven OPEN) normally makes the pin unnecessary.
 */
const PINNED_WA_VERSION: WAVersion = [2, 3000, 1057578925];

/**
 * Operator hotfix (community pattern, Baileys #2485): `WA_VERSION=2,3000,1057578925`
 * on the agent service overrides everything — no code change, just a Render
 * env edit + redeploy. Validated strictly; garbage falls through to the chain.
 */
function envPinnedVersion(): WAVersion | null {
  const raw = (process.env.WA_VERSION ?? "").trim();
  if (!raw) return null;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length === 3 && parts.every((n) => Number.isInteger(n) && n > 0)) {
    return parts as WAVersion;
  }
  console.warn(`[wa] ignoring malformed WA_VERSION=${raw} (want "2,3000,1057578925")`);
  return null;
}

/**
 * Resolve the WA Web version WhatsApp currently accepts. Order:
 * memory → Mongo last-GOOD (proven by a real OPEN, survives restarts) →
 * live web.whatsapp.com → pinned constant → Baileys manifest → library
 * default. Fetched-but-unproven versions are NEVER persisted — the DB row is
 * written only on a proven connection, so a stale fetch can't poison every
 * future cold start. A 405 clears memory + DB so the next dial refetches.
 */
async function resolveWaVersion(): Promise<{ version: WAVersion | null; source: string }> {
  // Operator override first — instant hotfix path during a wave.
  const env = envPinnedVersion();
  if (env) {
    cachedWaVersion = env;
    console.log(`[wa] using WA Web v${env.join(".")} (source=env WA_VERSION)`);
    return { version: env, source: "env" };
  }
  if (cachedWaVersion) return { version: cachedWaVersion, source: "memory" };
  const fromDb = await loadVersionFromDb().catch(() => null);
  if (fromDb) {
    cachedWaVersion = fromDb;
    console.log(`[wa] using last-good WA Web v${fromDb.join(".")} (source=db)`);
    // Refresh memory live in background (never the DB — unproven).
    void withTimeout(fetchLatestWaWebVersion(), WA_VERSION_TIMEOUT_MS, "wa-version")
      .then((live) => {
        if (live?.isLatest && Array.isArray(live.version)) {
          cachedWaVersion = live.version;
        }
      })
      .catch(() => {});
    return { version: cachedWaVersion, source: "db" };
  }
  try {
    const live = await withTimeout(fetchLatestWaWebVersion(), WA_VERSION_TIMEOUT_MS, "wa-version");
    if (live.isLatest) {
      cachedWaVersion = live.version;
      console.log(`[wa] using live WA Web v${live.version.join(".")} (source=live sw.js)`);
      return { version: cachedWaVersion, source: "live" };
    }
    console.warn("[wa] live version lookup not latest — trying pinned");
  } catch {
    console.warn("[wa] live version lookup failed — trying pinned");
  }
  // Pinned before manifest: the Baileys manifest lags reality and has caused
  // 405 waves; the pin is a fresher human-verified value.
  cachedWaVersion = [...PINNED_WA_VERSION] as WAVersion;
  console.log(`[wa] using pinned WA Web v${cachedWaVersion.join(".")} (source=pinned constant)`);
  // Kick off a manifest refresh for NEXT time (never blocks this dial).
  void withTimeout(fetchLatestBaileysVersion(), WA_VERSION_TIMEOUT_MS, "baileys-manifest")
    .then(({ version }) => {
      if (Array.isArray(version)) {
        const [a, b, c] = (cachedWaVersion ?? PINNED_WA_VERSION) as number[];
        const [x, y, z] = version as number[];
        if (x > a || (x === a && (y > b || (y === b && z > c)))) {
          cachedWaVersion = version;
          console.log(`[wa] manifest is newer — next dial uses v${version.join(".")} (source=manifest)`);
        }
      }
    })
    .catch(() => {});
  return { version: cachedWaVersion, source: "pinned" };
}

/** Drop the cached WA version so the next dial refetches (used after a 405). */
function resetWaVersion(): void {
  cachedWaVersion = null;
  // Clear the persisted copy too — otherwise the next cold start reuses the
  // rejected version and 405-loops forever.
  void (async () => {
    try {
      const [{ default: mongoose }] = await Promise.all([import("mongoose")]);
      const { ensureMongo } = await import("./mongo.js");
      await ensureMongo();
      await mongoose.connection.db?.collection("wameta").deleteOne({ _id: "wa-version" } as never);
    } catch {
      /* best effort */
    }
  })();
}
import { useMongoAuthState } from "./mongo-auth-state.js";
import ConversationHistory from "./conversation-history.js";
import { isChatAllowed } from "./chat-access.js";
import { isSelfJid } from "./agent-tools/store.js";
import { handleCustomerMessage } from "../assistant/agent-runner.js";
import { ModelOutageError, reportModelOutage } from "./model-outage.js";
import type {
  BufferedMessage,
  GroupContext,
  KnownContact,
} from "./agent-tools/tool-types.js";

const MAX_LOGGED_PER_CHAT = 100;

/** Baileys is extremely chatty at info level — keep warnings/errors only. */
const waLogger = pino({ level: process.env.WA_LOG_LEVEL ?? "warn" });

/**
 * Inbound flight recorder: every message's OUTCOME (never content — no text,
 * no JIDs, safe to expose in /health). When a customer swears the bot is
 * ignoring them, the last entries here name the exact death point instead
 * of another round of guessing. Ring buffer, in-memory, capped.
 */
export interface InboundTrace {
  at: number;
  userId: string;
  scope: "dm" | "group" | "self";
  kind: string;
  outcome: string;
}
const inboundTrace: InboundTrace[] = [];
const TRACE_CAP = 50;
export function recordInbound(userId: string, scope: InboundTrace["scope"], kind: string, outcome: string): void {
  inboundTrace.push({ at: Date.now(), userId, scope, kind, outcome });
  while (inboundTrace.length > TRACE_CAP) inboundTrace.shift();
}
export function recentInbound(limit = 20): InboundTrace[] {
  return inboundTrace.slice(-Math.max(1, Math.min(limit, TRACE_CAP)));
}

/**
 * Wrap the Baileys logger so undecryptable inbound messages (Baileys logs
 * `error in handling message` with a 428) increment a per-session counter
 * instead of vanishing silently. Everything else delegates untouched
 * (including child() — wrapped recursively so component loggers count too).
 */
function countingLogger(base: pino.Logger, onDecryptFail: () => void): pino.Logger {
  const wrap = (log: pino.Logger): pino.Logger =>
    new Proxy(log, {
      get(t, prop, recv) {
        if (prop === "error") {
          return (...args: unknown[]) => {
            try {
              const o = args[0] as { error?: { output?: { statusCode?: unknown } } } | undefined;
              const msg = typeof args[1] === "string" ? args[1] : "";
              const code = (o as { error?: { output?: { statusCode?: unknown } } } | undefined)?.error?.output?.statusCode;
              if (msg === "error in handling message" && (code === 428 || code === 515)) onDecryptFail();
            } catch {
              /* counting never breaks logging */
            }
            return (t as unknown as { error: (...a: unknown[]) => unknown }).error(...args);
          };
        }
        if (prop === "child") {
          return (...a: never[]) =>
            wrap((t as unknown as { child: (...a: never[]) => pino.Logger }).child(...a));
        }
        const v = Reflect.get(t, prop, recv);
        return typeof v === "function" ? (v as (...a: never[]) => unknown).bind(t) : v;
      },
    }) as pino.Logger;
  return wrap(base);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Split a reply into natural chat bubbles (max 3): paragraph breaks first,
 * then sentence boundaries for anything still long. Short answers stay whole;
 * overflow merges into the last bubble.
 */
function splitReply(text: string, max = 3, soft = 320): string[] {
  const paras = text
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const base = paras.length > 0 ? paras : [text.trim()];
  const out: string[] = [];
  const pushChunk = (c: string) => {
    const t = c.trim();
    if (!t) return;
    if (out.length < max) out.push(t);
    else out[out.length - 1] = `${out[out.length - 1]} ${t}`;
  };
  for (const p of base) {
    if (p.length <= soft) {
      pushChunk(p);
      continue;
    }
    const sentences = p.match(/[^.!?…]+[.!?…]+["”']?\s*/g) ?? [p];
    let buf = "";
    for (const s of sentences) {
      if (buf && buf.length + s.length > soft) {
        pushChunk(buf);
        buf = s;
      } else {
        buf += s;
      }
    }
    pushChunk(buf);
  }
  return out.length > 0 ? out : [text.trim()];
}

/**
 * Instant small-talk buckets: pure greeting / thanks / goodbye in ≤30
 * chars. Answered with zero model call (the full agent loop costs 8s+ and
 * would fire a holding line even for "hi"). 1:1 customer chats only —
 * owners need the model, groups need the reply gate.
 */
function smallTalkBucket(text: string): "greet" | "thanks" | "bye" | null {
  const t = (text ?? "").trim();
  if (!t || t.length > 30) return null;
  const low = t
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .trim();
  if (/^(hi|hello|hey|how ?far|howfa|yo|sup|morning|afternoon|evening|good ?(morning|afternoon|evening|day))$/.test(low)) return "greet";
  if (/^(thanks|thank ?you|thx|tnx|appreciated|god bless( you)?)$/.test(low)) return "thanks";
  if (/^(bye|good ?bye|good ?night|see you( later)?|later|ok bye)$/.test(low)) return "bye";
  return null;
}

const LAUGH_EMOJI = /[😂🤣😅😆😄😁😊🙂😉😹😻]/u;
/** Laugh/smile-only message ("😂", "😂😂", "😊") — tap-react territory, not a reply. */
function isLaughEmojiOnly(text: string): boolean {
  const s = (text ?? "").trim();
  if (!s || s.length > 20) return false;
  const noWs = s.replace(/\s+/g, "");
  if (!LAUGH_EMOJI.test(noWs)) return false;
  const stripped = noWs.replace(
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{2C00}-\u{2FEF}]/gu,
    "",
  );
  return stripped.length === 0;
}

/** Mirror their laugh back as the tap (their first laugh/smile emoji, else 😂). */
function mirrorLaugh(text: string): string {
  const m = (text ?? "").match(LAUGH_EMOJI);
  return m ? m[0] : "😂";
}

import { wasProcessed, markProcessed } from "./processed.js";

/**
 * Keyword fallback when the legitimacy probe is down: a price figure or
 * selling words in the caption. Conservative — plain vibes never list.
 */
const SELL_WORDS = /(price|stock|available|sizes?|colou?rs?|\bdm\b|order|buy|sell|wholesale|retail|promo|discount|deliver|pick\s?up|call\s|new arrival|uk used|for sale|₦|NGN|₵|GHS|KSh|\$|\d[\d,]*\s*k\b|\d[\d,]{3,})/i;

/**
 * Draft a product from a status caption. Name = first line; price sniffs
 * "150k", "₦155,000", "$200", "₵500" style figures (k-suffix = thousands).
 * Exported for the offline status-pipeline unit test.
 */
export function parseStatusCaption(caption: string): { name: string; price: number } {
  const lines = caption
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const name = (lines[0] ?? "").slice(0, 120) || "New arrival";
  let price = 0;
  const k = caption.match(/(\d[\d,]*)\s*k\b/i);
  if (k) {
    price = Math.round(parseFloat(k[1].replace(/,/g, "")) * 1000);
  } else {
    const n = caption.match(/(?:₦|NGN|₵|GHS|KSh|Ksh|USD|\$)\s*([\d,]+(?:\.\d+)?)/i);
    if (n) price = Math.round(parseFloat(n[1].replace(/,/g, "")));
  }
  return { name, price: Math.max(0, price) };
}

/**
 * Offline legitimacy decision — the exact check handleStatusPost uses when
 * the model classifier is unreachable. Price figure or selling words =
 * product; anything else = skip. Exported for the unit test.
 */
export function statusCaptionLooksSellish(caption: string): boolean {
  const parsed = parseStatusCaption(caption);
  return parsed.price > 0 || SELL_WORDS.test(caption);
}

export type SessionStatus =
  | "idle"
  | "starting"
  | "qr"
  | "open"
  | "closed"
  | "logged_out";

export type IncomingKind = "text" | "photo" | "video" | "document" | "audio" | "sticker";

/**
 * Pull usable content out of any incoming message. Text (or a media
 * caption) becomes the reply basis; media without words still gets an
 * honest acknowledgement instead of silence. Returns null only for
 * truly empty/protocol messages.
 */
function extractIncoming(
  m: WAMessage,
): { text: string; kind: IncomingKind; mentioned: string[]; quotedParticipant: string | null; quotedText: string } | null {
  const msg = m.message;
  if (!msg) return null;
  // Mentions + quotes live in contextInfo — needed to know when the bot is
  // actually being addressed in a group (vs. background chatter).
  const ctxOf = (c: unknown): { mentionedJid?: unknown; participant?: unknown; quotedMessage?: unknown } =>
    (c as { contextInfo?: { mentionedJid?: unknown; participant?: unknown; quotedMessage?: unknown } } | null | undefined)?.contextInfo ?? {};
  const asJids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const asJid = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  /** Pull the highlighted (replied-to) message's text so the model sees WHAT was quoted, not just who. */
  const quotedTextOf = (qm: unknown): string => {
    if (!qm || typeof qm !== "object") return "";
    const q = qm as Record<string, unknown>;
    if (typeof q.conversation === "string" && q.conversation.trim()) return q.conversation.trim();
    const ext = q.extendedTextMessage as { text?: unknown } | undefined;
    if (ext && typeof ext.text === "string" && ext.text.trim()) return ext.text.trim();
    const media: [string, string][] = [
      ["imageMessage", "photo"],
      ["videoMessage", "video"],
      ["documentMessage", "document"],
      ["audioMessage", "voice note"],
      ["stickerMessage", "sticker"],
    ];
    for (const [field, label] of media) {
      const part = q[field] as { caption?: unknown } | undefined;
      if (part && typeof part === "object") {
        const cap = typeof part.caption === "string" ? part.caption.trim() : "";
        return cap ? `[${label}] ${cap}` : `[${label}]`;
      }
    }
    return "";
  };
  const direct = msg.conversation || msg.extendedTextMessage?.text;
  if (direct) {
    const ctx = ctxOf(msg.extendedTextMessage);
    return { text: direct, kind: "text", mentioned: asJids(ctx.mentionedJid), quotedParticipant: asJid(ctx.participant), quotedText: quotedTextOf(ctx.quotedMessage) };
  }
  if (msg.imageMessage) {
    const ctx = ctxOf(msg.imageMessage);
    return {
      text: msg.imageMessage.caption ?? "",
      kind: "photo",
      mentioned: asJids(ctx.mentionedJid),
      quotedParticipant: asJid(ctx.participant),
      quotedText: quotedTextOf(ctx.quotedMessage),
    };
  }
  if (msg.videoMessage) {
    const ctx = ctxOf(msg.videoMessage);
    return {
      text: msg.videoMessage.caption ?? "",
      kind: "video",
      mentioned: asJids(ctx.mentionedJid),
      quotedParticipant: asJid(ctx.participant),
      quotedText: quotedTextOf(ctx.quotedMessage),
    };
  }
  if (msg.documentMessage) {
    const ctx = ctxOf(msg.documentMessage);
    return {
      text: msg.documentMessage.caption ?? "",
      kind: "document",
      mentioned: asJids(ctx.mentionedJid),
      quotedParticipant: asJid(ctx.participant),
      quotedText: quotedTextOf(ctx.quotedMessage),
    };
  }
  if (msg.audioMessage) {
    const ctx = ctxOf(msg.audioMessage);
    return { text: "", kind: "audio", mentioned: [], quotedParticipant: null, quotedText: quotedTextOf(ctx.quotedMessage) };
  }
  if (msg.stickerMessage) {
    const ctx = ctxOf(msg.stickerMessage);
    return { text: "", kind: "sticker", mentioned: [], quotedParticipant: null, quotedText: quotedTextOf(ctx.quotedMessage) };
  }
  return null;
}

export class WhatsappSession {
  userId: string;
  sock: ReturnType<typeof makeWASocket> | null = null;
  status: SessionStatus = "idle";
  qr: string | null = null;
  /** 8-char code from requestPairingCode (typed into WhatsApp on the phone). */
  pairingCode: string | null = null;
  lastError: string | null = null;
  private histories = new Map<string, ConversationHistory>();
  private contacts = new Map<string, KnownContact>();
  private messageLog = new Map<string, BufferedMessage[]>();
  private clearAuth: (() => Promise<void>) | null = null;
  /**
   * Low-RAM guards: per-chat serialization chains + last-activity stamps.
   * Chains are tiny promises freed on completion; activity drives LRU eviction
   * of idle chats so an always-on session doesn't grow without bound.
   */
  private chatChains = new Map<string, Promise<void>>();
  private chatActivity = new Map<string, number>();
  /** Watermark: newest messageLog ts already mirrored into LLM history (per chat). Stops backdrop re-injection. */
  private backdropTs = new Map<string, number>();
  private static readonly MAX_CHATS = 200;
  private static readonly IDLE_EVICT_MS = 30 * 60_000;
  private static readonly MAX_INCOMING = 2000;

  /**
   * IDs already answered (in-memory). Offline backlog can arrive twice
   * (history sync + live upsert, or notify + append) — this stops double
   * replies after a restart/disconnect.
   */
  private seenMessageIds = new Set<string>();

  /** True if this message was already handled. Bounded LRU-ish (cap 2000). */
  private markSeen(id: string): boolean {
    if (this.seenMessageIds.has(id)) return true;
    this.seenMessageIds.add(id);
    if (this.seenMessageIds.size > 2000) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest !== undefined) this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  private stopped = false;

  /** Last meaningful session activity (start, qr, open, close) — drives the abandoned-session sweep. */
  private lastTouchAt = Date.now();
  private touchSession(): void {
    this.lastTouchAt = Date.now();
  }
  /** Milliseconds timestamp of last activity (for SessionManager.sweepAbandoned). */
  lastTouchedAt(): number {
    return this.lastTouchAt;
  }

  /** Epoch ms before which the reconciler must NOT force a redial (the QR
   *  quiet-cycle timer owns the cadence until then). */
  nextDialAt(): number {
    return this.nextDialNotBefore;
  }

  /** Consecutive failed (re)connects — drives the backoff so a dead network
   *  or WhatsApp outage retries patiently instead of spinning hot. */
  private reconnectFailures = 0;

  /** Consecutive 405 (stale-version) closes. At 3+, the version source itself
   *  is wrong — hammering redials risks a ban, so the storm breaker stretches
   *  the wait to 5 min and shouts in the logs instead of retrying hot. */
  private consecutive405 = 0;

  /** True once this line has ever completed pairing (creds registered or an
   *  OPEN seen). False = never linked: QR-timeout closes are "still waiting
   *  for the first scan", not failures — quiet refresh cycles, no alarm. */
  private everLinked = false;

  /** Consecutive QR-ref exhaustions (408 "QR refs attempts ended") with no
   *  scan. Drives the quiet refresh cadence: fast while a scanner may be
   *  looking, slow when nobody is. Reset on OPEN or explicit Start. */
  private qrExhaustions = 0;

  /** Don't redial before this (set by the QR-exhaustion handler so the 60s
   *  reconciler doesn't force a fast redial over a deliberate slow cycle). */
  private nextDialNotBefore = 0;

  /** Undecryptable inbound messages (Baileys 428 on @lid pkmsg). Baileys logs
   *  and NACKs them before our pipeline ever sees them, so without a counter
   *  they'd be silent drops. High counts = duplicate socket or stale keys. */
  private decryptFailures = 0;
  private lastDecryptFailAt = 0;

  /** Consecutive 515 stream resets. A few in a row usually means two live
   *  sockets fighting over the same credentials (duplicate agent process),
   *  not a dead network — back off harder and say so instead of hammering. */
  private consecutive515 = 0;

  /** WA Web version this socket dialled with — persisted as last-good only
   *  after a proven OPEN (never on fetch, so stale fetches can't poison it). */
  private dialledVersion: WAVersion | null = null;

  /** Profile-picture cache: one IQ per JID per 10 min, not per dashboard row. */
  private avatarCache = new Map<string, { url: string | null; at: number }>();
  private static readonly AVATAR_CACHE_MS = 10 * 60_000;

  /**
   * Generation counter: every physical (re)connect bumps it. Stale sockets
   * and timers from a previous generation are ignored, so two sockets for
   * the same account can never fight (the "replaced/conflict" loop).
   */
  private epoch = 0;
  /** Generation of the in-flight dial (stale dials are never shared). */
  private connectEpoch = 0;
  /** In-flight connect — concurrent callers share it instead of dialling twice. */
  private connectPromise: Promise<void> | null = null;

  constructor(userId: string) {
    this.userId = userId;
  }

  /**
   * Serialize work per chat: a live customer message and a scheduled task
   * interrupt for the SAME chat never run concurrently, so history can't
   * interleave (last-write-wins). Different chats run in parallel.
   * Chain entries are deleted when idle — no memory growth.
   */
  private runExclusive<T>(chatJid: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chatChains.get(chatJid) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((r) => (release = r));
    const next = prev.then(() => tail.catch(() => {}));
    this.chatChains.set(chatJid, next);
    const out = prev.then(fn);
    return out.finally(() => {
      release();
      if (this.chatChains.get(chatJid) === next) this.chatChains.delete(chatJid);
    });
  }

  /**
   * One account, one voice at a time. Every socket write for this session
   * funnels through a single chain with a human-like gap between DIFFERENT
   * chats (same-chat bubbles stay fast). Parallel replies from one number are
   * a classic ban signal — this makes them impossible by construction.
   * Costs nothing when quiet: zero waits unless two chats send back-to-back.
   */
  private sendChain: Promise<void> = Promise.resolve();
  private lastSendAt = 0;
  private lastSendChat = "";
  private sockProxy: { raw: unknown; proxy: ReturnType<typeof makeWASocket> } | null = null;
  private static readonly CROSS_CHAT_GAP_MS = 2500;
  private static readonly CROSS_CHAT_JITTER_MS = 1500;

  /** Proxied socket: only sendMessage is serialized+gapped, everything else passes through bound. */
  private liveSock(): ReturnType<typeof makeWASocket> | null {
    const raw = this.sock;
    if (!raw) return null;
    if (!this.sockProxy || this.sockProxy.raw !== raw) {
      const session = this;
      const proxy = new Proxy(raw, {
        get(target, prop) {
          if (prop === "sendMessage") {
            return (jid: string, content: unknown, options?: unknown) => {
              // Register the outbound text BEFORE queueing/sending: server
              // echoes routinely arrive during the typing delay + cross-chat
              // gap, i.e. before the send resolves and before anything is
              // logged. Without this the echo looks like a brand-new owner
              // message and the bot answers itself forever.
              const text = WhatsappSession.outboundTextOf(content);
              if (text) session.trackOutboundStart(String(jid), text);
              return session.enqueueSend(String(jid), async () => {
                try {
                  const t = target as unknown as {
                    sendMessage: (j: string, c: unknown, o?: unknown) => Promise<unknown>;
                  };
                  const sent = await t.sendMessage(jid, content, options);
                  // Ledger our own sends: their server echoes return via upsert
                  // as fromMe — matched here so we never answer ourselves.
                  try {
                    const id = (sent as { key?: { id?: string } } | null | undefined)?.key?.id;
                    if (id) session.rememberOutId(id);
                  } catch {
                    /* ledger is best-effort */
                  }
                  return sent as never;
                } finally {
                  if (text) session.trackOutboundDone(String(jid), text);
                }
              });
            };
          }
          const value = (target as unknown as Record<string | symbol, unknown>)[prop];
          return typeof value === "function"
            ? (value as (...a: never[]) => unknown).bind(target)
            : value;
        },
      }) as unknown as ReturnType<typeof makeWASocket>;
      this.sockProxy = { raw, proxy };
    }
    return this.sockProxy.proxy;
  }

  /**
   * IDs of messages WE sent (recorded off every socket write). Their server
   * echoes come back through messages.upsert as fromMe — without this ledger
   * the bot would answer its own replies, especially in its self-chat.
   */
  private echoIds = new Map<string, number>();
  private static readonly ECHO_TTL_MS = 5 * 60_000;
  private static readonly ECHO_CAP = 500;
  /** Consecutive self-chat echoes of identical text (loop-breaker signal). */
  private echoStreak = 0;
  private lastEchoText: string | null = null;
  /**
   * Texts currently being sent (registered at call time, removed after the
   * socket write resolves). Closes the pre-log race where an echo arrives
   * during the typing delay, before anything is logged or ledgered.
   */
  private pendingOutbound = new Map<string, { text: string; at: number }[]>();
  private static readonly PENDING_TTL_MS = 120_000;

  /** Best-effort text of an outgoing socket payload (text/caption carriers). */
  private static outboundTextOf(content: unknown): string {
    if (!content || typeof content !== "object") return "";
    const c = content as Record<string, unknown>;
    if (typeof c.text === "string" && c.text) return c.text;
    if (typeof c.caption === "string" && c.caption) return c.caption;
    for (const k of ["image", "video", "document"] as const) {
      const m = c[k];
      if (m && typeof m === "object") {
        const cap = (m as Record<string, unknown>).caption;
        if (typeof cap === "string" && cap) return cap;
      }
    }
    return "";
  }

  private trackOutboundStart(jid: string, text: string): void {
    const arr = this.pendingOutbound.get(jid) ?? [];
    arr.push({ text, at: Date.now() });
    while (arr.length > 5) arr.shift();
    this.pendingOutbound.set(jid, arr);
  }

  private trackOutboundDone(jid: string, text: string): void {
    const arr = this.pendingOutbound.get(jid);
    if (!arr) return;
    const i = arr.findIndex((e) => e.text === text);
    if (i >= 0) arr.splice(i, 1);
    if (arr.length === 0) this.pendingOutbound.delete(jid);
  }

  /** True when this exact text is currently being sent to this chat (or a
   *  namespace twin of it) — i.e. an in-flight echo, not a human message. */
  private pendingMatches(remoteJid: string, text: string): boolean {
    if (!text) return false;
    const now = Date.now();
    let hit = false;
    for (const [jid, arr] of this.pendingOutbound) {
      const fresh = arr.filter((e) => now - e.at < WhatsappSession.PENDING_TTL_MS);
      if (fresh.length !== arr.length) {
        if (fresh.length === 0) this.pendingOutbound.delete(jid);
        else this.pendingOutbound.set(jid, fresh);
      }
      if (jid !== remoteJid && !isSelfJid(jid, remoteJid)) continue;
      if (fresh.some((e) => e.text === text)) hit = true;
    }
    return hit;
  }

  private rememberOutId(id: string): void {
    if (!id) return;
    const now = Date.now();
    for (const [k, at] of this.echoIds) {
      if (now - at > WhatsappSession.ECHO_TTL_MS) this.echoIds.delete(k);
      else break; // insertion-ordered: rest are newer
      if (this.echoIds.size < WhatsappSession.ECHO_CAP) break;
    }
    if (this.echoIds.size >= WhatsappSession.ECHO_CAP) {
      const oldest = this.echoIds.keys().next().value;
      if (oldest !== undefined) this.echoIds.delete(oldest);
    }
    this.echoIds.set(id, now);
  }

  /**
   * Newest message WE sent to this chat (or any namespace twin of it).
   * Form-agnostic on purpose: Baileys v7 mixes PN and LID JIDs, so the log
   * key we sent under can differ from the echo's remoteJid — comparing only
   * the exact key lets echoes slip through and loop forever.
   */
  private lastOutgoingText(remoteJid: string): { text: string; ts: number } | null {
    let best: { text: string; ts: number } | null = null;
    for (const [jid, log] of this.messageLog) {
      if (jid !== remoteJid && !isSelfJid(jid, remoteJid)) continue;
      for (let i = log.length - 1; i >= 0; i--) {
        const e = log[i];
        if (e.fromMe && e.text) {
          if (!best || e.ts > best.ts) best = { text: e.text, ts: e.ts };
          break;
        }
      }
    }
    return best;
  }

  /**
   * Is this chat the line's own "Message yourself" chat? Compares every known
   * form on both sides (PN vs LID, remoteJid vs remoteJidAlt) because Baileys
   * v7 mixes @s.whatsapp.net and @lid forms — a single digit-tail match
   * cannot work across those namespaces. Includes id + lid + phoneNumber
   * because `user.id` alone is often only one side of the pair.
   */
  private isOwnChatId(
    sock: ReturnType<typeof makeWASocket> | null,
    remoteJid: string,
    altJid?: string | null,
  ): boolean {
    const me = sock?.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
    const mine = [me?.id, me?.lid, me?.phoneNumber].filter((x): x is string => !!x);
    if (mine.length === 0 || !remoteJid) return false;
    const theirs = [remoteJid, altJid].filter((x): x is string => !!x);
    return theirs.some((t) => mine.some((s) => t === s || isSelfJid(t, s)));
  }

  /**
   * Async counterpart to isOwnChatId: resolves PN<->LID via Baileys'
   * signalRepository mapping so a PN session still recognises its LID
   * self-chat (and vice versa) even when `sock.user` only carries one side
   * and no remoteJidAlt arrived on the stanza.
   */
  private async resolveOwnChatId(
    sock: ReturnType<typeof makeWASocket> | null,
    remoteJid: string,
    altJid?: string | null,
  ): Promise<boolean> {
    if (!sock || !remoteJid) return false;
    if (this.isOwnChatId(sock, remoteJid, altJid)) return true;
    try {
      const repo = (sock as unknown as { signalRepository?: { lidMapping?: {
        getPNForLID: (lid: string) => Promise<string | null>;
        getLIDForPN: (pn: string) => Promise<string | null>;
      } } }).signalRepository?.lidMapping;
      if (!repo) return false;
      const me = sock?.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
      const mine = [me?.id, me?.lid, me?.phoneNumber].filter((x): x is string => !!x);
      const theirs = [remoteJid, altJid].filter((x): x is string => !!x);
      const isLid = (j: string) => j.toLowerCase().endsWith("@lid") || j.toLowerCase().endsWith("@hosted.lid");
      const isPn = (j: string) => {
        const s = j.toLowerCase().split("@")[1] ?? "";
        return s === "s.whatsapp.net" || s === "c.us" || s === "hosted";
      };
      for (const t of theirs) {
        if (isLid(t)) {
          const pn = await repo.getPNForLID(t).catch(() => null);
          if (pn && mine.some((s) => isSelfJid(pn, s) || isSelfJid(t, s))) return true;
        } else if (isPn(t)) {
          const lid = await repo.getLIDForPN(t).catch(() => null);
          if (lid && mine.some((s) => isSelfJid(lid, s))) return true;
        }
      }
      for (const s of mine) {
        if (isPn(s)) {
          const lid = await repo.getLIDForPN(s).catch(() => null);
          if (lid && theirs.some((t) => isSelfJid(t, lid))) return true;
        } else if (isLid(s)) {
          const pn = await repo.getPNForLID(s).catch(() => null);
          if (pn && theirs.some((t) => isSelfJid(t, pn))) return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /** Append a socket write to the session-wide chain with a cross-chat human gap. */
  private enqueueSend<T>(jid: string, fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const gap =
        jid === this.lastSendChat
          ? 0
          : WhatsappSession.CROSS_CHAT_GAP_MS +
            Math.random() * WhatsappSession.CROSS_CHAT_JITTER_MS;
      const wait = Math.max(0, this.lastSendAt + gap - Date.now());
      if (wait > 0) await sleep(wait);
      // Ceiling: one hung socket write must never wedge the whole account —
      // the chain moves on and the failure surfaces to normal retry logic.
      const ceiling = new Promise<T>((_, reject) => {
        const t = setTimeout(() => reject(new Error("Send timed out (45s ceiling).")), 45_000);
        (t as unknown as { unref?: () => void }).unref?.();
      });
      try {
        return await Promise.race([fn(), ceiling]);
      } finally {
        this.lastSendAt = Date.now();
        this.lastSendChat = jid;
      }
    };
    const out = this.sendChain.then(run);
    this.sendChain = out.then(
      () => undefined,
      () => undefined,
    );
    return out;
  }

  private touch(chatJid: string): void {
    this.chatActivity.set(chatJid, Date.now());
    if (this.chatActivity.size % 25 === 0) this.trimMemory();
  }

  /**
   * Free RAM when idle without costing hot-path speed: evict chats past
   * MAX_CHATS (least-recently-active first) and any chat idle > 30min.
   * Contacts for evicted chats are dropped too — they reseed from WhatsApp
   * sync on next activity. Runs amortized (every 25 touches), O(n log n) worst.
   */
  trimMemory(): void {
    const now = Date.now();
    const chats = [...this.chatActivity.entries()].sort((a, b) => a[1] - b[1]);
    const over = this.chatActivity.size - WhatsappSession.MAX_CHATS;
    const evict = new Set<string>();
    for (const [jid, at] of chats) {
      if (now - at > WhatsappSession.IDLE_EVICT_MS) evict.add(jid);
    }
    if (over > 0) {
      for (let i = 0; i < over && i < chats.length; i++) evict.add(chats[i][0]);
    }
    for (const jid of evict) {
      this.histories.delete(jid);
      this.messageLog.delete(jid);
      this.contacts.delete(jid);
      this.chatActivity.delete(jid);
      this.chatChains.delete(jid);
      this.groupCtxCache.delete(jid);
      this.backdropTs.delete(jid);
    }
  }

  /**
   * Build a strictly scoped tool context for ONE chat: the agent only sees
   * this chat's log slice + its own contact row. Even a buggy tool cannot
   * enumerate another customer's messages through this view, because other
   * chats are simply not present in the Map.
   */
  private scopedContext(
    chatJid: string,
    sendText: (to: string, text: string) => Promise<void>,
    isOwner: boolean,
    sock: ReturnType<typeof makeWASocket> | null,
  ): {
    customerJid: string;
    isOwner: boolean;
    sendText: (to: string, text: string) => Promise<void>;
    sock: ReturnType<typeof makeWASocket> | null;
    contacts: Map<string, KnownContact>;
    messageLog: Map<string, BufferedMessage[]>;
  } {
    const scopedLog = new Map<string, BufferedMessage[]>();
    const log = this.messageLog.get(chatJid);
    if (log) scopedLog.set(chatJid, log);
    const scopedContacts = new Map<string, KnownContact>();
    const c = this.contacts.get(chatJid);
    if (c) scopedContacts.set(chatJid, c);
    return { customerJid: chatJid, isOwner, sendText, sock, contacts: scopedContacts, messageLog: scopedLog };
  }

  /** Group-context cache (subject/role/style, 10min TTL) — avoids a metadata fetch per message. */
  private groupCtxCache = new Map<string, { at: number; ctx: GroupContext }>();
  private static readonly GROUP_CTX_TTL_MS = 10 * 60_000;

  /**
   * Who the agent is in a group + how the group talks. Null for 1:1 chats.
   * Metadata failures degrade to a minimal context (never blocks the reply);
   * managed config comes from the durable store, style from live memory.
   */
  async groupContext(chatJid: string): Promise<GroupContext | null> {
    if (!chatJid.endsWith("@g.us")) return null;
    const hit = this.groupCtxCache.get(chatJid);
    if (hit && Date.now() - hit.at < WhatsappSession.GROUP_CTX_TTL_MS) return hit.ctx;

    let subject = this.contacts.get(chatJid)?.name;
    if (!subject || subject === "unknown") subject = "this group";
    let members = 0;
    let ownRole: GroupContext["ownRole"] = "member";
    try {
      if (this.sock && this.status === "open") {
        const meta = await this.sock.groupMetadata(chatJid);
        subject = meta.subject || subject;
        members = meta.participants?.length ?? 0;
        const own = this.ownForms();
        const me = (meta.participants ?? []).find((p) => own.some((s) => this.isSelfParticipant(p.id, s)));
        const flag = (me as { admin?: string | null } | undefined)?.admin;
        if (flag === "admin" || flag === "superadmin") ownRole = "admin";
      }
    } catch {
      /* offline metadata — minimal context still helps */
    }

    let managed: GroupContext["managed"] = null;
    let threshold = 0.3;
    try {
      const { getGroupAgent, normalizeMode, effectiveThreshold } = await import("./agent-tools/group-agent-store.js");
      const cfg = await getGroupAgent(this.userId, chatJid).catch(() => null);
      if (cfg?.enabled) {
        // Legacy configs predate modes (no mode field): keep their tuned
        // threshold untouched. New configs always carry a mode whose floor
        // applies — quiet groups stay quiet even with a chatty threshold.
        const mode = normalizeMode((cfg as { mode?: unknown }).mode, "active");
        const floorApplies = "mode" in (cfg as unknown as Record<string, unknown>);
        managed = {
          name: cfg.name,
          role: cfg.role,
          personality: cfg.personality,
          duty: cfg.duty,
          mode,
          maxPerDay: cfg.maxPerDay,
          styleExamples: cfg.styleExamples.length > 0 ? cfg.styleExamples : this.recentUserTexts(chatJid, 12),
        };
        const configured = typeof cfg.replyThreshold === "number" ? cfg.replyThreshold : 0.35;
        threshold = floorApplies ? effectiveThreshold(mode, configured) : Math.min(1, Math.max(0, configured));
      }
    } catch {
      /* proceed unmanaged */
    }

    // Names that address the bot (persona, shop short name, LINE LABEL for
    // display-name @-mentions like "@Wifi Number (New)"). Members mention the
    // line by its Link-page label, often as plain text with no mention tag.
    // "senap" is always an address — the product name never stops working,
    // whatever the persona was renamed to.
    const names: string[] = ["senap"];
    let aimRole = "";
    try {
      const { loadPersona, loadBusiness, lineLabelForLine } = await import("./agent-tools/store.js");
      const [persona, business, lineLabel] = await Promise.all([
        loadPersona(this.userId).catch(() => null),
        loadBusiness(this.userId).catch(() => null),
        lineLabelForLine(this.userId).catch(() => null),
      ]);
      const labelTokens = (lineLabel ?? "")
        .toLowerCase()
        .replace(/[()]/g, " ")
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);
      for (const n of [managed?.name, persona?.name, (business?.name ?? "").split(/\s+/)[0], lineLabel ?? "", ...labelTokens]) {
        const t = (n ?? "").trim().toLowerCase();
        if (t.length >= 3 && !names.includes(t)) names.push(t);
      }
    } catch {
      /* name matching is best-effort */
    }
    try {
      const { loadPersona } = await import("./agent-tools/store.js");
      const personaForAim = await loadPersona(this.userId).catch(() => null);
      aimRole = `${managed?.role ?? ""} ${managed?.duty ?? ""} ${personaForAim?.role ?? ""}`.trim();
    } catch {
      aimRole = `${managed?.role ?? ""} ${managed?.duty ?? ""}`.trim();
    }
    const aim = this.deriveAimText(aimRole, !!managed);

    const ctx: GroupContext = { subject, members, ownRole, addressed: false, names, aim, threshold, managed };
    this.groupCtxCache.set(chatJid, { at: Date.now(), ctx });
    if (this.groupCtxCache.size > 200) {
      const oldest = [...this.groupCtxCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.groupCtxCache.delete(oldest[0]);
    }
    return ctx;
  }

  /** Last user texts in a chat (style learning + setup analysis), newest last. */
  recentUserTexts(chatJid: string, limit = 15): string[] {
    const log = this.messageLog.get(chatJid);
    if (!log) return [];
    const out: string[] = [];
    for (let i = log.length - 1; i >= 0 && out.length < limit; i--) {
      const t = (log[i]?.text ?? "").trim();
      if (!t || log[i].fromMe || /^\[.*\]$/.test(t) || t.length < 3) continue;
      const short = t.length > 160 ? `${t.slice(0, 160)}…` : t;
      if (!out.includes(short)) out.push(short);
    }
    return out.reverse();
  }

  /**
   * Aim of the assistant in a group, derived from its configured role — never
   * a hardcoded sales bias. The intent probe weighs messages against this aim,
   * so a support bot, a sales bot, and a vibe moderator each care about
   * different things.
   */
  private deriveAimText(roleText: string, managed: boolean): string {
    const t = roleText.toLowerCase();
    if (/(sell|sales?\b|promo|deal|market|vendor|\brep\b|marketer|shop|business)/.test(t)) {
      return "COMMERCIAL (sales): prices, offers, stock/availability, 'how much', and buying signals are top priority — never ignore a potential deal. Do not hard-sell outside commercial moments.";
    }
    if (/(support|help\b|customer care|service|care\b|complaint)/.test(t)) {
      return "SUPPORT: questions, complaints, and problems are top priority — a member in distress always gets an answer. Do not pitch products unprompted.";
    }
    if (/(vibe|mod\b|moderator|community|engag|hype|admin|fun)/.test(t)) {
      return "COMMUNITY (moderation + vibes): addressed messages, disputes needing a calm word, and hype moments deserve replies; keep order lightly. Never hard-sell.";
    }
    return managed
      ? "GENERAL group assistant: reply when addressed, asked something it can answer, or clearly useful — stay brief and human."
      : "GENERAL shop assistant: reply when addressed, asked something it can answer, or clearly useful — stay brief and human.";
  }

  /**
   * Confidence score: should the bot reply to THIS group message? Structural
   * signals only (addressing, questions) — intent comes from the aim-aware
   * probe, not keyword lists. Active by default: base 0.55, reply >= 0.45,
   * silent < 0.15, middle goes to the probe. Anti-flood stays but is light
   * so the bot feels present, not numb.
   */
  private groupReplyScore(input: {
    text: string;
    mentionedMe: boolean;
    quotedMe: boolean;
    nameHit: boolean;
    isOwner: boolean;
    managed: boolean;
    recentOurs: number;
  }): { score: number; reasons: string[] } {
    const { text, mentionedMe, quotedMe, nameHit, isOwner, managed, recentOurs } = input;
    if (isOwner) return { score: 1, reasons: ["owner"] };
    const trimmed = text.trim();
    const isQuestion = /\?\s*$/.test(trimmed);
    const addressed = mentionedMe || quotedMe || nameHit;
    // A bare figure ("150k", "120k last") is never small talk — it may be an
    // offer, a quote, or an answer. The probe (with context) decides.
    const hasFigure = /[\d₦$€£]/.test(trimmed) && /\d/.test(trimmed);
    let score = 0.55;
    const reasons: string[] = ["base"];
    if (mentionedMe) {
      score += 0.45;
      reasons.push("mentioned");
    }
    if (quotedMe) {
      score += 0.4;
      reasons.push("quoted-me");
    }
    if (nameHit) {
      score += 0.35;
      reasons.push("name");
    }
    if (isQuestion) {
      score += 0.3;
      reasons.push("question");
    }
    if (hasFigure) {
      score += 0.15;
      reasons.push("figure");
    }
    if (managed) {
      score += 0.15;
      reasons.push("managed");
    }
    if (recentOurs >= 2) {
      score -= 0.3;
      reasons.push("dominating");
    } else if (recentOurs === 1) {
      score -= 0.15;
      reasons.push("just-spoke");
    }
    const words = trimmed.split(/\s+/).filter(Boolean);
    if (!addressed && !isQuestion && !hasFigure && words.length <= 8 && trimmed.length < 60) {
      score -= 0.2;
      reasons.push("smalltalk");
    }
    return { score: Math.max(0, Math.min(1, Math.round(score * 100) / 100)), reasons };
  }

  private historyFor(remoteJid: string): ConversationHistory {
    let history = this.histories.get(remoteJid);
    if (!history) {
      history = new ConversationHistory();
      this.histories.set(remoteJid, history);
    }
    return history;
  }

  /** Remember who we talked to (name shown in their WhatsApp profile). */
  private rememberContact(
    remoteJid: string,
    pushName: string | null | undefined,
  ): void {
    // Group names come from group metadata (see listGroups) — a member's
    // pushName must never overwrite the group subject.
    if (remoteJid.endsWith("@g.us")) return;
    const prev = this.contacts.get(remoteJid);
    if (pushName) {
      this.contacts.set(remoteJid, {
        name: pushName,
        lastSeen: Date.now(),
        imgUrl: prev?.imgUrl ?? null,
        about: prev?.about,
      });
    } else if (!prev) {
      this.contacts.set(remoteJid, { name: "unknown", lastSeen: Date.now() });
    }
  }

  /** Merge one roster contact synced from WhatsApp (full address book). */
  private upsertSyncedContact(c: Contact): void {
    if (!c.id || c.id === "status@broadcast") return;
    const prev = this.contacts.get(c.id);
    const name = c.name || c.notify || c.verifiedName || prev?.name || "unknown";
    const imgUrl =
      typeof c.imgUrl === "string" && c.imgUrl !== "changed" ? c.imgUrl : (prev?.imgUrl ?? null);
    this.contacts.set(c.id, {
      name,
      lastSeen: prev?.lastSeen ?? 0,
      imgUrl,
      about: c.status ?? prev?.about,
    });
  }

  /** Seed one synced message into the log (deduped by id). Captions are
   *  kept as text; media without words is kept as a placeholder so the
   *  catch-up pass can still acknowledge it. */
  private ingestSyncedMessage(remoteJid: string, m: WAMessage): void {
    if (!remoteJid || remoteJid === "status@broadcast") return;
    const got = extractIncoming(m);
    if (!got) return;
    const text = got.text || (got.kind === "audio" ? "[voice note]" : `[${got.kind}]`);
    const id = m.key.id ?? `sync-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let log = this.messageLog.get(remoteJid);
    if (!log) {
      log = [];
      this.messageLog.set(remoteJid, log);
    }
    if (log.some((e) => e.id === id)) return;
    const ts = m.messageTimestamp;
    log.push({
      id,
      fromMe: m.key.fromMe ?? false,
      text,
      ts: typeof ts === "number" ? ts * 1000 : Number(ts ?? Date.now()),
      kind: got.kind,
      key: {
        remoteJid,
        id: m.key.id,
        fromMe: m.key.fromMe,
        participant: m.key.participant,
      },
    });
    if (log.length > MAX_LOGGED_PER_CHAT) {
      log.splice(0, log.length - MAX_LOGGED_PER_CHAT);
    }
  }

  /**
   * Refill the LLM conversation memory from pulled history. Called on the
   * first live message after a restart: recent synced messages become context
   * again without storing anyone's messages in our database. Media-only
   * placeholders are skipped — they carry no usable context.
   */
  private seedHistoryFromLog(remoteJid: string): void {
    const existing = this.histories.get(remoteJid);
    if (existing && existing.all().length > 0) return;
    const log = this.messageLog.get(remoteJid) ?? [];
    if (log.length === 0) return;
    const history = this.historyFor(remoteJid);
    for (const m of log.slice(-20)) {
      if ((m.kind ?? "text") !== "text") continue;
      history.append(m.fromMe ? "assistant" : "user", m.text);
    }
    // Whatever the seed covered must not be re-injected as backdrop later.
    this.backdropTs.set(remoteJid, log[log.length - 1].ts);
  }

  /**
   * Cold-start refill: in-memory log slice first (zero cost), then durable
   * Mongo memory (one capped read, only when local history is empty).
   * Keeps RAM at zero while surviving restarts + idle eviction.
   */
  private async ensureHistory(remoteJid: string): Promise<void> {
    const existing = this.histories.get(remoteJid);
    if (existing && existing.all().length > 0) return;
    this.seedHistoryFromLog(remoteJid);
    if ((this.histories.get(remoteJid)?.all().length ?? 0) > 0) return;
    try {
      const { loadChatMemory } = await import("./chat-memory.js");
      const recent = await loadChatMemory(this.userId, remoteJid, 20);
      if (recent.length === 0) return;
      const history = this.historyFor(remoteJid);
      for (const m of recent) history.append(m.role, m.content);
    } catch {
      /* best effort */
    }
  }

private persistOutgoing(remoteJid: string, text: string): void {
    if (!text.trim()) return;
    void import("./chat-memory.js").then((m) =>
      m.appendChatMemory(this.userId, remoteJid, "assistant", text),
    ).catch(() => {});
  }

private pushToLog(remoteJid: string, entry: BufferedMessage): void {
    const log = this.messageLog.get(remoteJid) ?? [];
    log.push(entry);
    if (log.length > MAX_LOGGED_PER_CHAT) {
      log.splice(0, log.length - MAX_LOGGED_PER_CHAT);
    }
    this.messageLog.set(remoteJid, log);
  }

  private logIncoming(remoteJid: string, m: WAMessage, text: string, kind: IncomingKind = "text"): void {
    if (kind === "text" && text.trim()) {
      void import("./chat-memory.js").then((mm) =>
        mm.appendChatMemory(this.userId, remoteJid, m.key.fromMe === true ? "assistant" : "user", text),
      ).catch(() => {});
    }
    const ts = m.messageTimestamp;
    this.pushToLog(remoteJid, {
      id: m.key.id ?? `in-${Date.now()}`,
      fromMe: m.key.fromMe ?? false,
      text,
      ts: typeof ts === "number" ? ts * 1000 : Number(ts ?? Date.now()),
      kind,
      key: {
        remoteJid,
        id: m.key.id,
        fromMe: m.key.fromMe,
        participant: m.key.participant,
      },
    });
  }

  private logOutgoing(remoteJid: string, text: string): void {
    this.persistOutgoing(remoteJid, text);
    this.pushToLog(remoteJid, {
      id: `out-${Date.now()}`,
      fromMe: true,
      text,
      ts: Date.now(),
      key: null,
    });
  }

  /**
   * Start the session and wait until it is genuinely usable (open, or qr
   * when a scan is needed). Never resolves "success" on a dead socket —
   * callers (boot, reconciler, dashboard) can trust a resolved promise.
   */
  async start(timeoutMs = 90_000, opts?: { freshIntent?: boolean }): Promise<void> {
    this.stopped = false;
    this.touchSession();
    const dialling = !!this.connectPromise && this.connectEpoch === this.epoch;
    if (this.status !== "open" && this.status !== "qr" && !dialling) {
      this.status = "starting";
      this.lastError = null;
      // Explicit human intent (dashboard Start) restores fast QR cycles.
      // Background revives (boot/reconciler) preserve the quiet cadence.
      if (opts?.freshIntent) {
        this.qrExhaustions = 0;
        this.nextDialNotBefore = 0;
      }
      try {
        await this.connectToWhatsApp(this.userId);
      } catch (err) {
        this.status = "closed";
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      }
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.stopped) return;
      if (this.status === "open" || this.status === "qr") return;
      if (this.status === "logged_out") {
        throw new Error(`Session ${this.userId} logged out — scan again on the Link page.`);
      }
      if (Date.now() > deadline) {
        throw new Error(`Session ${this.userId} did not connect in time.`);
      }
      await sleep(500);
    }
  }

  /**
   * Pairing-code linking for phones that can't scan their own screen (the
   * dashboard is open on the same phone as WhatsApp). The user types the
   * returned 8-char code into WhatsApp via: Settings → Linked devices →
   * Link a device → "Link with phone number instead".
   *
   * The socket must be dialled but NOT yet registered — call after /start,
   * before the account connects. Throws when already connected/registered.
   */
  /**
   * Tear down any half-dead socket and dial fresh. A "starting" dial that
   * already stalled, or a "closed" socket from a failed attempt, must never
   * be reused for a pairing-code request — that produced "connection
   * failure" on the first code attempt with no recovery path.
   */
  private async redialFresh(): Promise<void> {
    try {
      await this.stop().catch(() => {});
    } catch {
      /* nothing to tear down */
    }
    this.stopped = false;
    this.status = "starting";
    this.lastError = null;
    // Pairing-code flow = active human linking — fast cycles, not quiet ones.
    this.qrExhaustions = 0;
    this.nextDialNotBefore = 0;
    this.touchSession();
    await this.connectToWhatsApp(this.userId);
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    const digits = phoneNumber.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15) {
      throw new Error("Enter the full phone number in international format (e.g. 2348012345678).");
    }
    if (this.status === "open" || this.isConnected()) {
      throw new Error("This line is already connected — no code needed.");
    }
    const masked = digits.length > 5 ? `${digits.slice(0, 3)}…${digits.slice(-2)}` : "****";
    // Ensure a live (unregistered) socket. Missing/dead/failed dials get a
    // FRESH dial first; an in-flight "starting" dial gets up to 20s to land
    // on qr before we kill it as stuck (it usually just needed a moment).
    if (!this.sock || this.status === "idle" || this.status === "closed") {
      console.log(`Session ${this.userId} pairing: fresh dial for ${masked}`);
      await this.redialFresh();
    } else if (this.status === "starting") {
      const snap = (): SessionStatus => this.status;
      let landed: SessionStatus = "starting";
      const settleUntil = Date.now() + 20_000;
      while (Date.now() < settleUntil) {
        if (this.stopped) throw new Error("Session was stopped.");
        landed = snap();
        if (landed !== "starting") break;
        await sleep(500);
      }
      landed = snap();
      if (landed === "open" || this.isConnected()) {
        throw new Error("This line is already connected — no code needed.");
      }
      if (!this.sock || landed === "closed" || landed === "starting") {
        console.log(`Session ${this.userId} pairing: in-flight dial never landed — redialling for ${masked}`);
        await this.redialFresh();
      }
    }
    // Wait for a live socket (a stall-killed dial flips to closed mid-wait —
    // redial once instead of handing the user a dead socket).
    let waitedRedial = false;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (this.stopped) throw new Error("Session was stopped.");
      if (this.sock && this.status !== "closed") break;
      if (this.status === "closed" && !waitedRedial) {
        waitedRedial = true;
        console.log(`Session ${this.userId} pairing: socket died while waiting — redialling`);
        await this.redialFresh();
        continue;
      }
      if (!this.sock) break;
      await sleep(300);
    }
    const sock = this.sock;
    if (!sock) throw new Error("Could not open a session — press Start, then get a fresh code.");
    const ask = async (): Promise<string> => {
      const code = await sock.requestPairingCode(digits);
      this.pairingCode = code;
      this.touchSession();
      return code;
    };
    try {
      return await ask();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already|registered|exists/i.test(msg)) {
        throw new Error("This number is already registered — scan the QR instead, or delete and re-link.");
      }
      // Transport failure on a possibly-dead socket: ONE fresh redial +
      // retry. Final errors (bad number, expired) are not retried.
      if (/failure|timeout|timed out|closed|disconnect|ENOTFOUND|EAI_AGAIN|ECONN|500|bad request/i.test(msg)) {
        console.log(`Session ${this.userId} pairing: first ask failed (${msg.slice(0, 120)}) — one fresh retry`);
        try {
          await this.redialFresh();
        } catch {
          /* fall through to the mapped error */
        }
        const sock2 = this.sock;
        if (sock2) {
          try {
            const code2 = await sock2.requestPairingCode(digits);
            this.pairingCode = code2;
            this.touchSession();
            return code2;
          } catch (err2) {
            const msg2 = err2 instanceof Error ? err2.message : String(err2);
            if (/already|registered|exists/i.test(msg2)) {
              throw new Error("This number is already registered — scan the QR instead, or delete and re-link.");
            }
            throw new Error(
              `WhatsApp didn't return a code (${msg2.slice(0, 140)}). Check the number matches the phone, then tap New code.`,
            );
          }
        }
      }
      throw new Error(
        `WhatsApp didn't return a code (${msg.slice(0, 140)}). Check the number matches the phone, then tap New code.`,
      );
    }
  }

  async stop(): Promise<void> {
    // Bump the generation first: any in-flight connect or pending reconnect
    // timer from before this stop is now stale and must stand down.
    this.epoch += 1;
    this.stopped = true;
    this.qr = null;
    this.pairingCode = null;
    this.touchSession();
    // Free RAM when not in use: drop all per-chat state. It reseeds from
    // WhatsApp sync + Mongo on next start, so stopping is a real memory reset.
    this.histories.clear();
    this.messageLog.clear();
    this.contacts.clear();
    this.seenMessageIds.clear();
    this.chatChains.clear();
    this.chatActivity.clear();
    this.backdropTs.clear();
    this.groupCtxCache.clear();
    this.echoIds.clear();
    this.echoStreak = 0;
    this.lastEchoText = null;
    this.pendingOutbound.clear();
    if (global.gc) {
      try {
        global.gc();
      } catch {
        /* gc hint only */
      }
    }
    if (this.status !== "logged_out") this.status = "closed";
    if (!this.sock) return;

    const sock = this.sock;
    this.sock = null;
    try {
      await sock.end(undefined);
    } catch (err) {
      console.error(`Session ${this.userId} error while closing:`, err);
    }

    this.sockProxy = null;
    console.log(`Session ${this.userId} stopped`);
  }

  /** Full delete: stop the session and wipe its auth from Mongo. */
  async destroy(): Promise<void> {
    this.stopped = true;
    await this.stop().catch(() => {});
    this.status = "closed";
    try {
      await this.clearAuth?.();
    } catch (err) {
      console.error(`Session ${this.userId} error wiping auth:`, err);
    }
    this.clearAuth = null;
    console.log(`Session ${this.userId} destroyed`);
  }

  isConnected(): boolean {
    return this.sock !== null && this.status === "open";
  }

  getState() {
    return {
      userId: this.userId,
      status: this.status,
      connected: this.isConnected(),
      hasQr: this.qr !== null,
      pairingCode: this.pairingCode,
      lastError: this.lastError,
      me: this.sock?.user?.id ?? null,
      // Diagnostics: lets /health (and your pinger) tell HTTP-up apart from
      // WhatsApp-up. reconnectFailures>0 + old lastTouch = flapping socket.
      // streak405>=3 = version wave, redials parked 5 min — update the pin.
      // awaitingScan = never linked, QR cycles are just waiting for a scan.
      reconnectFailures: this.reconnectFailures,
      streak405: this.consecutive405,
      waVersion: this.dialledVersion ? this.dialledVersion.join(".") : null,
      awaitingScan: !this.everLinked && (this.status === "qr" || this.status === "starting" || (this.status === "closed" && this.qrExhaustions > 0)),
      decryptFailures: this.decryptFailures,
      lastDecryptFailAgeSec: this.lastDecryptFailAt === 0 ? null : Math.max(0, Math.round((Date.now() - this.lastDecryptFailAt) / 1000)),
      lastTouchAgeSec: Math.max(0, Math.round((Date.now() - this.lastTouchAt) / 1000)),
    };
  }

  async getAvatarUrl(jid: string): Promise<string | null> {
    if (!this.sock) return null;
    // Tiny TTL cache: the dashboard fans this out per row on every load,
    // and each miss is a profile-picture IQ (automated harvesting at scale
    // is exactly what gets numbers flagged — fetch once, reuse 10 min).
    const hit = this.avatarCache.get(jid);
    if (hit && Date.now() - hit.at < WhatsappSession.AVATAR_CACHE_MS) return hit.url;
    try {
      const url = (await this.sock.profilePictureUrl(jid)) ?? null;
      if (this.avatarCache.size > 500) this.avatarCache.clear();
      this.avatarCache.set(jid, { url, at: Date.now() });
      return url;
    } catch {
      return hit?.url ?? null;
    }
  }

  /** Full roster from WhatsApp sync (every contact + group) plus anyone seen
   *  since boot — so the dashboard allow/block list shows ALL contacts,
   *  even before anyone messages. */
  async listKnownChats(): Promise<{
    jid: string;
    name: string;
    lastSeen: number;
    messages: number;
    imgUrl: string | null;
    about: string;
  }[]> {
    const rows: {
      jid: string;
      name: string;
      lastSeen: number;
      messages: number;
      imgUrl: string | null;
      about: string;
    }[] = [];
    const seen = new Set<string>();
    const jids = new Set([...this.contacts.keys(), ...this.messageLog.keys()]);
    for (const jid of jids) {
      if (jid === "status@broadcast") continue;
      seen.add(jid);
      rows.push({
        jid,
        name: this.contacts.get(jid)?.name ?? "unknown",
        lastSeen: this.contacts.get(jid)?.lastSeen ?? 0,
        messages: this.messageLog.get(jid)?.length ?? 0,
        imgUrl: this.contacts.get(jid)?.imgUrl ?? null,
        about: this.contacts.get(jid)?.about ?? "",
      });
    }
    // All groups this account participates in (best effort — needs connection).
    try {
      if (this.sock && this.status === "open") {
        const groups = await this.sock.groupFetchAllParticipating();
        for (const [jid, meta] of Object.entries(groups)) {
          if (seen.has(jid)) {
            const row = rows.find((r) => r.jid === jid);
            if (row && (!row.name || row.name === "unknown")) {
              row.name = meta.subject || "Group";
            }
            continue;
          }
          rows.push({ jid, name: meta.subject || "Group", lastSeen: 0, messages: 0, imgUrl: null, about: "" });
        }
      }
    } catch {
      /* offline or fetch failed — seen chats still returned */
    }
    // Active chats first, then the rest alphabetically — like a contact list.
    return rows.sort((a, b) => {
      if ((a.lastSeen > 0) !== (b.lastSeen > 0)) return a.lastSeen > 0 ? -1 : 1;
      if (b.lastSeen !== a.lastSeen) return b.lastSeen - a.lastSeen;
      return a.name.localeCompare(b.name);
    });
  }

  /** Own id as participants see it (handles LID vs phone-number id forms). */
  private isSelfParticipant(participantId: string, selfId: string): boolean {
    return isSelfJid(participantId, selfId);
  }

  /** All known own forms (PN + LID + phoneNumber) for participant matching. */
  private ownForms(): string[] {
    const me = this.sock?.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
    return [me?.id, me?.lid, me?.phoneNumber].filter((x): x is string => !!x);
  }

  /**
   * Every group this account is in, with whether it is an admin there.
   * Admins first, then most-recently-active, then alphabetical. Lightweight:
   * one cached fetch, no message content, no participant rosters.
   */
  async listGroups(): Promise<
    {
      jid: string;
      subject: string;
      members: number;
      isAdmin: boolean;
      lastActive: number;
    }[]
  > {
    if (!this.sock || this.status !== "open") {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    const groups = await this.sock.groupFetchAllParticipating();
    const rows = Object.entries(groups).map(([jid, meta]) => {
      const participants = meta.participants ?? [];
      const own = this.ownForms();
      const me = participants.find((p) => own.some((s) => this.isSelfParticipant(p.id, s)));
      const adminFlag = (me as { admin?: string | null } | undefined)?.admin;
      const log = this.messageLog.get(jid);
      return {
        jid,
        subject: meta.subject || "Group",
        members: participants.length,
        isAdmin: adminFlag === "admin" || adminFlag === "superadmin",
        lastActive: log && log.length > 0 ? log[log.length - 1].ts : 0,
      };
    });
    const sorted = rows.sort((a, b) => {
      if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
      if (b.lastActive !== a.lastActive) return b.lastActive - a.lastActive;
      return a.subject.localeCompare(b.subject);
    });
    // Seed group subjects into the roster so chats/members never show a
    // member's pushName as the group name (rememberContact skips groups).
    for (const r of sorted) {
      const prev = this.contacts.get(r.jid);
      this.contacts.set(r.jid, {
        name: r.subject,
        lastSeen: prev?.lastSeen ?? 0,
        imgUrl: prev?.imgUrl ?? null,
        about: prev?.about,
      });
    }
    return sorted;
  }

  /**
   * Full roster for ONE group (on demand — keeps the list endpoint light).
   * Names resolve from the synced contact roster; unknown numbers stay raw.
   */
  async groupDetails(jid: string): Promise<{
    jid: string;
    subject: string;
    desc: string;
    members: number;
    isAdmin: boolean;
    avatar: string | null;
    participants: { jid: string; name: string; admin: boolean }[];
  }> {
    if (!this.sock || this.status !== "open") {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    if (!jid.endsWith("@g.us")) throw new Error("That is not a group chat.");
    const ownDetails = this.ownForms();
    const meta = await this.sock.groupMetadata(jid);
    const participants = (meta.participants ?? []).map((p) => {
      const adminFlag = (p as { admin?: string | null }).admin;
      return {
        jid: p.id,
        name: this.contacts.get(p.id)?.name ?? p.id.split("@")[0],
        admin: adminFlag === "admin" || adminFlag === "superadmin",
      };
    });
    const me = (meta.participants ?? []).find((p) => ownDetails.some((s) => this.isSelfParticipant(p.id, s)));
    const meAdmin = (me as { admin?: string | null } | undefined)?.admin;
    const avatar = await this.getAvatarUrl(jid).catch(() => null);
    return {
      jid,
      subject: meta.subject || "Group",
      desc: meta.desc ?? "",
      members: participants.length,
      isAdmin: meAdmin === "admin" || meAdmin === "superadmin",
      avatar,
      participants: participants.sort((a, b) => {
        if (a.admin !== b.admin) return a.admin ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
    };
  }

  async send(to: string, text: string): Promise<void> {
    const sock = this.liveSock();
    if (!sock) {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    await sendWithTyping(sock, to, text);
  }

  /**
   * Status → product auto-import. When the OWNER posts a photo/video status
   * from their phone, the linked device receives it on `status@broadcast`.
   * The caption is judged first: only genuine product posts become listings
   * (anything else is dropped). Media goes to Cloudinary when configured
   * (public URL the store, dashboard and agent-photo sends all share),
   * else an embedded data URL. The owner's own chat gets a confirm or a
   * one-line skip note. Anyone else's status is dropped silently (never
   * replied to, never logged as a chat). Text-only statuses are skipped.
   */
  private async handleStatusPost(
    m: WAMessage,
    sock: ReturnType<typeof makeWASocket>,
    epoch: number,
  ): Promise<void> {
    if (this.stopped || epoch !== this.epoch || this.sock !== sock) return;
    const mid = m.key?.id ?? "";
    if (!mid || this.markSeen(mid)) return;
    // Our own sends (e.g. an agent-posted status) echo back as fromMe.
    // ID match = definitely ours; anything else falls through to the
    // ownership + legitimacy checks below.
    if (mid && this.echoIds.delete(mid)) return;

    // Own post? fromMe, or the participant resolves to one of our own forms
    // (PN vs LID namespaces — same dance as the self-chat check).
    let mine = m.key?.fromMe === true;
    const participant = m.key?.participant ?? null;
    if (!mine && participant) {
      mine = this.isOwnChatId(sock, participant, null);
      if (!mine) mine = await this.resolveOwnChatId(sock, participant, null).catch(() => false);
    }
    if (!mine) return;

    // Agent access: status auto-import switch (dashboard Home → Agent
    // access). Off = the status is ignored entirely, no note, no product —
    // the switch UI is the source of truth.
    try {
      const { loadPersona, normalizeControl } = await import("./agent-tools/store.js");
      const persona = await loadPersona(this.userId).catch(() => null);
      if (!normalizeControl(persona?.control).statusImport) return;
    } catch {
      /* control unreadable — default on, proceed */
    }

    const msg = m.message;
    const img = msg?.imageMessage ?? null;
    const vid = msg?.videoMessage ?? null;
    if (!img && !vid) return; // text status — nothing to list
    const already = await wasProcessed(this.userId, "status@broadcast", mid).catch(() => false);
    if (already) return;

    const caption = ((img?.caption ?? vid?.caption ?? "") as string).trim();
    const kind = vid ? ("video" as const) : ("photo" as const);
    // Our own agent-posted status echoing back while the post is still
    // in-flight (pre-ledger): never re-import what we just posted on purpose.
    if (caption && this.pendingMatches("status@broadcast", caption)) {
      const ts0 = m.messageTimestamp;
      await markProcessed(
        this.userId,
        "status@broadcast",
        mid,
        new Date(typeof ts0 === "number" ? ts0 * 1000 : Number(ts0 ?? Date.now())),
      );
      return;
    }

    // Legitimacy gate: caption must read as a genuine product post.
    const { classifyStatusPost } = await import("../assistant/agent-runner.js");
    const verdict = await classifyStatusPost(caption, kind).catch(() => null);
    let name: string;
    let price: number;
    let condition: "New" | "UK Used" | "Used";
    if (verdict) {
      if (!verdict.isProduct) {
        await this.noteStatusSkip(sock, mid, m, `Noted — skipped (didn't read as a product: ${verdict.reason || "no offer found"}). Add a name + price in the caption to list it.`);
        return;
      }
      name = verdict.name || parseStatusCaption(caption).name;
      price = verdict.price;
      condition = verdict.condition;
    } else {
      // Classifier down — keyword fallback: price figure or selling words.
      const parsed = parseStatusCaption(caption);
      const looksSellish = statusCaptionLooksSellish(caption);
      if (!looksSellish) {
        await this.noteStatusSkip(sock, mid, m, `Noted — skipped (couldn't confirm it's a product). Add a name + price in the caption to list it.`);
        return;
      }
      name = parsed.name;
      price = parsed.price;
      condition = /uk\s*used/i.test(caption) ? "UK Used" : "New";
    }

    const { createShopProduct, ownerIdForLine, currencySymbol, loadBusiness } = await import(
      "./agent-tools/store.js"
    );
    const owner = await ownerIdForLine(this.userId).catch(() => null);

    // Media bytes for the listing: Cloudinary URL when configured (shared
    // everywhere), else an embedded data URL. Oversized media still lists,
    // just without a photo for now.
    let photoUrl = "";
    let tooBig = false;
    try {
      const buf = (await downloadMediaMessage(
        m,
        "buffer",
        {},
        { reuploadRequest: sock.updateMediaMessage, logger: waLogger },
      )) as Buffer;
      const mime = (img?.mimetype ?? vid?.mimetype ?? "") as string;
      if (buf && buf.length > 0 && /^(image|video)\//.test(mime)) {
        if (buf.length <= 12_000_000) {
          const { uploadProductMedia } = await import("./media-store.js");
          photoUrl = (await uploadProductMedia(buf, mime, owner).catch(() => null)) ?? "";
          if (!photoUrl && buf.length <= 4_000_000) {
            photoUrl = `data:${mime};base64,${buf.toString("base64")}`;
          } else if (!photoUrl) {
            tooBig = true;
          }
        } else {
          tooBig = true;
        }
      }
    } catch {
      /* photo is a bonus — the listing goes up regardless */
    }

    const business = await loadBusiness(this.userId).catch(() => null);
    const created = await createShopProduct({
      ownerId: owner,
      name,
      description: caption.slice(0, 1000),
      unitPrice: price,
      quantity: 1,
      condition,
      image: photoUrl,
    });
    const ts = m.messageTimestamp;
    await markProcessed(
      this.userId,
      "status@broadcast",
      mid,
      new Date(typeof ts === "number" ? ts * 1000 : Number(ts ?? Date.now())),
    );
    if (!created) return;

    // Mirror into the WhatsApp Business in-app catalog too — same details
    // (name, caption, price, currency, photo). Best-effort: a catalog miss
    // never fails the store import; the confirm below says what happened.
    // Only Business numbers have a catalog; plain lines throw here. The
    // mirror respects the catalog switch (dashboard Home → Agent access).
    let waCatalogNote: string | null = null;
    try {
      const { loadPersona, normalizeControl } = await import("./agent-tools/store.js");
      const persona = await loadPersona(this.userId).catch(() => null);
      if (!normalizeControl(persona?.control).catalogMirror) {
        waCatalogNote = "WA catalog posting is off (turn it on in Agent access).";
      } else {
        const wa = sock as unknown as {
          productCreate?: (p: Record<string, unknown>) => Promise<{ id?: unknown } | null>;
        };
        if (typeof wa.productCreate !== "function") {
          waCatalogNote = "WA catalog skipped — this line has no Business catalog.";
        } else {
          const iso = ((business?.currency ?? "").trim().split(/\s+/)[0] || "NGN").toUpperCase();
          const isoCode = /^[A-Z]{3}$/.test(iso) ? iso : "NGN";
          const createdWa = await wa.productCreate({
            name: created.name.slice(0, 100),
            description: caption.slice(0, 1000) || created.name,
            ...(price > 0 ? { price, currency: isoCode } : {}),
            // Catalog items are photo-only: never hand a video URL to the
            // image uploader (it would fail the whole create).
            ...(kind === "photo" && photoUrl && /^https?:\/\//i.test(photoUrl) ? { images: [{ url: photoUrl }] } : {}),
            retailerId: created.id,
          });
          waCatalogNote = createdWa?.id
            ? kind === "photo"
              ? "WA catalog ✅ live in the WhatsApp Business catalog too."
              : "WA catalog ✅ listed (catalog items are photo-only — send a photo here and I'll attach it)."
            : "WA catalog: WhatsApp didn't return an id — check the catalog in the app.";
        }
      }
    } catch (e) {
      waCatalogNote = `WA catalog skipped (${(e instanceof Error ? e.message : String(e)).slice(0, 100)}).`;
    }

    // Confirm on the owner's own chat (private owner channel).
    const meJid = (sock.user as unknown as { id?: string } | null | undefined)?.id ?? null;
    if (!meJid) return;
    const symbol = currencySymbol(business?.currency);
    const priceLine = price > 0 ? `${symbol}${price.toLocaleString("en-NG")}` : "no price set";
    const lines = [
      `Saved to your store ✅`,
      `${created.name} — ${priceLine} (qty 1)`,
      tooBig
        ? `The video was too large to attach — send a photo here and I'll add it.`
        : !photoUrl
          ? `No photo attached — send one here and I'll add it.`
          : price <= 0
            ? `No price found in the caption — set it in Products.`
            : `Tweak price or qty any time in Products.`,
      ...(waCatalogNote ? [waCatalogNote] : []),
    ];
    try {
      await this.sendNaturalReply(meJid, lines.join("\n"));
    } catch {
      /* listing is saved; the ping is best-effort */
    }
  }

  /**
   * One quiet owner-chat note for a skipped status post (media only — text
   * statuses die silently). Marks the id processed so a restart never
   * re-pings, and never throws: skips must be invisible on failure too.
   */
  private async noteStatusSkip(
    sock: ReturnType<typeof makeWASocket>,
    mid: string,
    m: WAMessage,
    text: string,
  ): Promise<void> {
    try {
      const ts = m.messageTimestamp;
      await markProcessed(
        this.userId,
        "status@broadcast",
        mid,
        new Date(typeof ts === "number" ? ts * 1000 : Number(ts ?? Date.now())),
      );
      const meJid = (sock.user as unknown as { id?: string } | null | undefined)?.id ?? null;
      if (!meJid) return;
      await this.sendNaturalReply(meJid, text);
    } catch {
      /* skips stay silent on any failure */
    }
  }

  /**
   * Latest message per chat (for the dashboard's WhatsApp-style recent list).
   * Text only, capped — no media blobs, no full history.
   */
  recentChats(limit = 20): {
    jid: string;
    name: string;
    imgUrl: string | null;
    text: string;
    fromMe: boolean;
    ts: number;
    messages: number;
  }[] {
    const rows: {
      jid: string;
      name: string;
      imgUrl: string | null;
      text: string;
      fromMe: boolean;
      ts: number;
      messages: number;
    }[] = [];
    for (const [jid, log] of this.messageLog) {
      if (jid === "status@broadcast" || log.length === 0) continue;
      const last = log[log.length - 1];
      rows.push({
        jid,
        name: this.contacts.get(jid)?.name ?? "unknown",
        imgUrl: this.contacts.get(jid)?.imgUrl ?? null,
        text: last.text.length > 120 ? `${last.text.slice(0, 120)}…` : last.text,
        fromMe: last.fromMe,
        ts: last.ts,
        messages: log.length,
      });
    }
    return rows.sort((a, b) => b.ts - a.ts).slice(0, Math.max(1, Math.min(limit, 50)));
  }

  /**
   * Deliver a reply like a busy human: ONE message by default — a second
   * bubble only when the answer is genuinely long and multi-part (max 2).
   * The customer's message is quoted only on short answers; quoting every
   * long reply looks mechanical. A short pause + typing shows between bubbles.
   */
  async sendNaturalReply(
    remoteJid: string,
    text: string,
    quoted?: { id?: string | null; participant?: string | null; text: string },
    mentions?: string[],
  ): Promise<void> {
    const sock = this.liveSock();
    if (!sock) {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    const clean = prepareCustomerMessage(text);
    const bubbles = clean.length <= 450 ? [clean] : splitReply(clean, 2, 320);
    const useQuote = bubbles.length === 1 && clean.length <= 200 && !!quoted?.id;
    // Mentions: max 2, sender-only, first bubble carries them. Humans tag to
    // address someone in a busy room — never on every reply.
    const saneMentions = (mentions ?? []).filter((m) => typeof m === "string" && m.includes("@")).slice(0, 2);
    for (let i = 0; i < bubbles.length; i++) {
      if (i > 0) await sleep(700);
      if (i === 0 && (useQuote || saneMentions.length > 0)) {
        await sock.sendMessage(remoteJid, {
          text: bubbles[i],
          ...(saneMentions.length > 0 ? { mentions: saneMentions } : {}),
          ...(useQuote
            ? {
                contextInfo: {
                  stanzaId: quoted!.id as string,
                  participant: quoted!.participant || remoteJid,
                  quotedMessage: { conversation: quoted!.text.slice(0, 200) },
                },
              }
            : {}),
        });
      } else {
        await sendWithTyping(sock, remoteJid, bubbles[i], i === 0 ? saneMentions : undefined);
      }
    }
    this.logOutgoing(remoteJid, text);
  }

  /**
   * Run a scheduled job: interrupt the owning session's agent with the stored
   * instructions and deliver its answer — no incoming customer message needed.
   * Isolation: the agent receives ONLY this chat's history + a scoped
   * single-chat view (no other customer's logs/contacts). Serialized per chat
   * via runExclusive so a live message can't interleave history. History is
   * left untouched; only the composed reply is logged as outgoing.
   */
  async performScheduledTask(
    chatJid: string,
    instruction: string,
    opts?: { taskId?: string; executorIsOwner?: boolean },
  ): Promise<string> {
    if (!this.sock) {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    const current = this.sock;
    // Serialized socket: scheduled interrupts join the same one-voice-at-a-time
    // chain as live replies (ban-safe). Null only when disconnected (guarded below).
    const psock = this.liveSock() ?? current;
    const safeInstruction = instruction.slice(0, 2000);
    // Scheduler privilege travels with the job (stored at enqueue time).
    // Customer-scheduled tasks run as non-owner even in their own chat;
    // only owner-scheduled tasks get the owner tool gate + full view.
    const executorIsOwner = opts?.executorIsOwner === true;
    const taskId = opts?.taskId ?? `adhoc-${Date.now()}`;
    return this.runExclusive(chatJid, async () => {
      try {
        this.touch(chatJid);
        await this.ensureHistory(chatJid);
        // Recurring group engagement respects active hours: overnight ticks
        // go silent instead of waking the group. Owner one-offs always run.
        if (safeInstruction.startsWith("[RECURRING GROUP ENGAGEMENT]")) {
          try {
            const store = await import("./agent-tools/store.js");
            const persona = await store.loadPersona(this.userId).catch(() => null);
            const biz = await store.loadBusiness(this.userId).catch(() => null);
            if (!store.isWithinActiveWindow(persona, biz?.timezone)) {
              console.log(`[scheduled-task] "${chatJid}" outside active hours — skipping send.`);
              return "silent-off-hours";
            }
          } catch {
            /* window unreadable — proceed, the reply-time checks still apply */
          }
        }
        // Dedupe ledger: two drains (timer + change-stream, or two instances
        // racing) must never deliver the same scheduled text twice.
        const normForDedupe = (s: string): string =>
          s
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        const isGroup = chatJid.endsWith("@g.us");
        // Server-side quota guard: the model is told to call
        // check_group_quota first, but if it skips the tool (or the quota
        // tripped since), the send below would spam the group anyway.
        // Never trust the model for caps — enforce here.
        if (isGroup) {
          try {
            const { getGroupAgent } = await import("./agent-tools/group-agent-store.js");
            const { countMessages } = await import("./chat-memory.js");
            const cfg = await getGroupAgent(this.userId, chatJid).catch(() => null);
            if (cfg?.enabled) {
              const day = new Date();
              day.setHours(0, 0, 0, 0);
              const sentToday = await countMessages(this.userId, chatJid, "assistant", day).catch(() => 0);
              if (sentToday >= (cfg.maxPerDay ?? 4)) {
                console.log(`[scheduled-task] "${chatJid}" over daily cap (${sentToday}/${cfg.maxPerDay}) — skipping send.`);
                return "silent-over-quota";
              }
            }
          } catch {
            /* quota check is best-effort — the reply-time checks below still apply */
          }
        }
        const sendText = async (to: string, message: string) => {
          await sendWithTyping(psock, to, message);
          this.logOutgoing(to, message);
        };
        // Owner-scheduled tasks get the full session view (cross-chat reports,
        // promo blasts); customer tasks stay scoped to their own chat only.
        const view = executorIsOwner
          ? {
              customerJid: chatJid,
              isOwner: true as boolean,
              sendText,
              sock: psock,
              contacts: this.contacts,
              messageLog: this.messageLog,
            }
          : this.scopedContext(chatJid, sendText, false, psock);
        const reply = await handleCustomerMessage({
          userId: this.userId,
          customerJid: view.customerJid,
          // Neutral user text: the REAL instruction travels out-of-band as a
          // system-role message (see agent-runner), so customer text claiming
          // to be a scheduled task can never forge it.
          incomingText: "Scheduled check-in - see the scheduler task and act.",
          history: this.historyFor(chatJid).all(),
          sendText: view.sendText,
          sock: view.sock,
          contacts: view.contacts,
          messageLog: view.messageLog,
          scheduledTask: { id: taskId, instruction: safeInstruction },
          group: await this.groupContext(chatJid).catch(() => null),
        });
        // The agent can vote to stay silent (over quota, nothing new, last
        // messages are all ours). A silent vote must NEVER hit WhatsApp —
        // otherwise "stay silent" still spams the group.
        const silentVote = /^\s*\[?\s*silent(\s*[-_:]\s*.*)?\s*\]?\s*$/i.test(reply.trim());
        if (silentVote || !reply.trim()) {
          console.log(`[scheduled-task] "${chatJid}" voted silent — skipping send.`);
          return "silent";
        }
        // Anti-repeat: never send the same (or near-same) text twice in a
        // row. The model's "never repeat" instruction is advisory; enforce it
        // against the last few outgoing messages (24h window).
        try {
          const log = this.messageLog.get(chatJid) ?? [];
          const normReply = normForDedupe(reply);
          const now = Date.now();
          for (let i = log.length - 1; i >= 0 && i >= log.length - 6; i--) {
            const e = log[i];
            if (!e?.fromMe || now - e.ts > 24 * 60 * 60_000) continue;
            const normPrev = normForDedupe(e.text);
            if (!normPrev || !normReply) continue;
            if (
              normPrev === normReply ||
              (normReply.length > 40 && normPrev.startsWith(normReply.slice(0, 60))) ||
              (normPrev.length > 40 && normReply.startsWith(normPrev.slice(0, 60)))
            ) {
              console.log(`[scheduled-task] "${chatJid}" repeat of a recent message — skipping send.`);
              return "silent-repeat";
            }
          }
        } catch {
          /* anti-repeat is best-effort */
        }
        await this.sendNaturalReply(chatJid, reply);
        return reply;
      } catch (error) {
        // Model outage on a scheduled run: stay silent (no customer-facing
        // bubble that would leak the machinery) and file ONE owner alert
        // instead. Marking the job done skips this round; the recurrence
        // chain continues, and the owner can re-queue from the alert.
        if (error instanceof ModelOutageError) {
          let chatLabel = chatJid.split("@")[0];
          try {
            const g = await this.groupContext(chatJid).catch(() => null);
            if (g?.subject) chatLabel = g.subject;
            const cName = this.contacts.get(chatJid)?.name;
            if (cName && cName !== "unknown") chatLabel = cName;
          } catch {
            /* label best-effort */
          }
          await reportModelOutage({
            userId: this.userId,
            chatJid,
            chatLabel,
            cause: error,
            selfJid: this.ownForms()[0] ?? null,
          }).catch(() => {});
          return "silent-model-outage";
        }
        console.error("Scheduled task failed:", error);
        throw error;
      }
    });
  }

  /**
   * Post a WhatsApp Status (story) from this account.
   * Text-only, or a photo/video URL with an optional caption.
   */
  async postStatus(input: {
    text?: string;
    imageUrl?: string;
    videoUrl?: string;
    backgroundColor?: string;
  }): Promise<{ kind: "text" | "image" | "video"; line: string; audience: number; messageId: string | null }> {
    if (!this.sock) {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    const text = (input.text ?? "").trim().slice(0, 700);
    const imageUrl = (input.imageUrl ?? "").trim();
    const videoUrl = (input.videoUrl ?? "").trim();
    if (!text && !imageUrl && !videoUrl) {
      throw new Error("`text` or an `imageUrl`/`videoUrl` is required.");
    }
    const line = (this.sock.user as unknown as { id?: string } | null | undefined)?.id ?? "";
    // Baileys only delivers status to statusJidList — without an audience the
    // send resolves but reaches zero devices (invisible everywhere).
    const { buildStatusAudience } = await import("./agent-tools/status-tools.js");
    const audience = buildStatusAudience(this.contacts, line || undefined);
    if (audience.length === 0) {
      throw new Error("Nobody to show the status to yet — this line has no chats.");
    }
    const proof = (kind: "text" | "image" | "video", sent: unknown) => {
      const key = (sent as { key?: { id?: string } } | null | undefined)?.key;
      const out = { kind, line, audience: audience.length, messageId: key?.id ?? null };
      try {
        console.log(`Status posted: ${kind} to ${audience.length} recipient(s) (id ${out.messageId ?? "?"}, line ${line || "?"})`);
      } catch {
        /* logging never blocks the post */
      }
      return out;
    };
    const STATUS_JID = "status@broadcast";
    // Route through the serializing proxy (not the raw socket) so the send
    // is ledgered + tracked like every other outbound write — otherwise its
    // server echo returns as a "new" own status and gets re-imported.
    const psock = this.liveSock();
    if (!psock) {
      throw new Error(`Session ${this.userId} is not connected`);
    }
    if (videoUrl) {
      if (!/^https?:\/\//i.test(videoUrl)) throw new Error("Only http(s) URLs are allowed.");
      const sent = await psock.sendMessage(
        STATUS_JID,
        {
          video: { url: videoUrl },
          caption: text || undefined,
        },
        { statusJidList: audience, broadcast: true },
      );
      return proof("video", sent);
    }
    if (imageUrl) {
      if (!/^https?:\/\//i.test(imageUrl)) throw new Error("Only http(s) URLs are allowed.");
      const sent = await psock.sendMessage(
        STATUS_JID,
        {
          image: { url: imageUrl },
          caption: text || undefined,
        },
        { statusJidList: audience, broadcast: true },
      );
      return proof("image", sent);
    }
    const bg = (input.backgroundColor ?? "#00a884").trim();
    const sent = await psock.sendMessage(
      STATUS_JID,
      { text },
      {
        backgroundColor: /^#[0-9a-fA-F]{6}$/.test(bg) ? bg : "#00a884",
        font: 0,
        statusJidList: audience,
        broadcast: true,
      },
    );
    return proof("text", sent);
  }

  async connectToWhatsApp(userId: string): Promise<void> {
    // Single flight: concurrent callers (boot + reconciler + dashboard +
    // reconnect timer) share one dial instead of opening duplicate sockets
    // that WhatsApp would kick with a "replaced/conflict" error. A dial from
    // a previous generation (after stop/start) is ignored, never shared.
    if (this.connectPromise && this.connectEpoch === this.epoch) return this.connectPromise;
    const epoch = ++this.epoch;
    this.connectEpoch = epoch;
    const run = this.dial(userId, epoch);
    this.connectPromise = run;
    try {
      await run;
    } finally {
      if (this.connectPromise === run) this.connectPromise = null;
    }
  }

  private async dial(userId: string, epoch: number): Promise<void> {
    const { state, saveCreds, clearState } = await useMongoAuthState(userId);
    if (this.stopped || epoch !== this.epoch) return; // superseded while loading auth
    this.clearAuth = clearState;
    // Registered creds = this line paired before (survives restarts via Mongo).
    if (state.creds.registered) this.everLinked = true;

    // WhatsApp rejects stale client versions with 405 (Connection Failure)
    // on EVERY dial — the baked default goes stale without warning, so
    // resolve the live WA Web version on each fresh dial (cheap, cached per
    // process; a restart picks up the next one). Source is logged per dial
    // so the next wave is diagnosable from Render logs alone.
    const resolved = await resolveWaVersion().catch(() => ({ version: null as WAVersion | null, source: "default" }));
    const waVersion = resolved.version;
    if (waVersion) console.log(`Session ${userId} dialling with WA Web v${waVersion.join(".")} (source=${resolved.source})`);
    else console.log(`Session ${userId} dialling with Baileys bundled default (source=default)`);
    this.dialledVersion = waVersion;

    const dialEpoch = epoch;
    const sock = makeWASocket({
      logger: countingLogger(waLogger, () => {
        if (this.epoch !== dialEpoch) return; // stale socket — not our problem
        this.decryptFailures += 1;
        this.lastDecryptFailAt = Date.now();
        if (this.decryptFailures % 10 === 1) {
          console.warn(
            `Session ${this.userId} has ${this.decryptFailures} undecryptable inbound message(s) (Baileys 428) — senders' texts are dropped before the agent sees them. If this climbs, check for a second live agent process sharing this DB (ratchet divergence), or re-link the line.`,
          );
        }
      }),
      ...(waVersion ? { version: waVersion } : {}),
      auth: {
        creds: state.creds,
        // In-memory cache over Mongo (official Baileys perf pattern);
        // every keys.set still writes through to Mongo before returning
        keys: makeCacheableSignalKeyStore(state.keys),
      },
    });
    if (this.stopped || epoch !== this.epoch) {
      try {
        await sock.end(undefined);
      } catch {
        /* already dead */
      }
      return;
    }
    this.sock = sock;
    this.touchSession();

    // Stale-dial guard: if WhatsApp never answers (no qr/open/close), the
    // session would sit in "starting" forever — an invisible dead bot the
    // dashboard shows as "Starting…". After 45s with no progress, kill the
    // socket so the normal closed/backoff path (and the dashboard) sees a
    // real state instead of limbo.
    const stallTimer = setTimeout(() => {
      if (this.stopped || epoch !== this.epoch || this.sock !== sock) return;
      if (this.status === "starting") {
        console.log(`Session ${this.userId} dial stalled — closing stale socket`);
        this.status = "closed";
        this.lastError = "WhatsApp did not answer in 45s — press Start to retry.";
        this.touchSession();
        const dead = this.sock;
        this.sock = null;
        dead?.end(undefined).catch(() => {});
      }
    }, 45_000);
    (stallTimer as unknown as { unref?: () => void }).unref?.();

    // Pull previous context from WhatsApp itself on every connect: the full
    // contact roster plus recent messages. Nothing is written to our database
    // — it lives in memory only, so restarts forget nothing the phone still has.
    sock.ev.on("messaging-history.set", ({ contacts, messages }) => {
      try {
        for (const c of contacts ?? []) this.upsertSyncedContact(c);
        for (const m of messages ?? []) {
          const jid = m.key.remoteJid;
          if (jid) this.ingestSyncedMessage(jid, m);
        }
      } catch (err) {
        console.error(`Session ${this.userId} history ingest failed:`, err);
      }
    });
    sock.ev.on("contacts.upsert", (list) => {
      try {
        for (const c of list ?? []) this.upsertSyncedContact(c);
      } catch {
        /* keep old roster on bad payloads */
      }
    });
    sock.ev.on("contacts.update", (list) => {
      try {
        for (const c of list ?? []) {
          const upd = c as Partial<Contact>;
          const prev = upd.id ? this.contacts.get(upd.id) : undefined;
          if (!upd.id || !prev) continue;
          this.contacts.set(upd.id, {
            name: upd.name || prev.name,
            lastSeen: prev.lastSeen,
            imgUrl:
              typeof upd.imgUrl === "string" && upd.imgUrl !== "changed"
                ? upd.imgUrl
                : prev.imgUrl,
            about: upd.status ?? prev.about,
          });
        }
      } catch {
        /* keep old roster on bad payloads */
      }
    });

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        if (epoch !== this.epoch || this.stopped || this.sock !== sock) return;
        this.qr = qr;
        this.status = "qr";
        this.touchSession();
        qrcode.generate(qr, { small: true });
      }
      if (connection === "close") {
        // Only the current generation owns this event — a stale socket
        // closing must never kill its replacement or schedule rogue retries.
        const mine = epoch === this.epoch && this.sock === sock;
        const loggedOut =
          (lastDisconnect?.error as Boom)?.output?.statusCode ===
          DisconnectReason.loggedOut;
        if (loggedOut) {
          // Auth is dead — wipe it from Mongo so the next start pairs fresh.
          // Everything else just reconnects (syncs) on its own.
          if (mine) {
            this.status = "logged_out";
            this.qr = null;
            this.pairingCode = null;
            this.sock = null;
            this.histories.clear();
            this.touchSession();
          }
          try {
            await this.clearAuth?.();
          } catch {
            /* best effort */
          }
          this.clearAuth = null;
          console.log(`Session ${this.userId} logged out — needs re-scan`);
          return;
        }
        if (mine) this.sock = null;
        this.status = mine ? "closed" : this.status;
        if (mine) this.touchSession();
        const reason = lastDisconnect?.error;
        const reasonMsg = reason instanceof Error ? reason.message : String(reason ?? "unknown");
        if (mine) this.lastError = reasonMsg.slice(0, 300);
        // A pairing code dies with the socket that issued it. If the user is
        // typing the shown code RIGHT NOW, kill it visibly — otherwise they
        // type a dead code into the phone and get "number might be wrong".
        if (mine && this.pairingCode) {
          this.pairingCode = null;
          this.lastError = "Connection dropped — that code died with it. Tap New code for a fresh one.";
          console.log(`Session ${this.userId} lost its socket mid-pairing — cleared the dead code; user needs a fresh one.`);
        }
        // Boom status code names the failure (401 logged out, 405 stale
        // client/version, 409 replaced elsewhere, 5xx WhatsApp-side) — the
        // message alone ("Connection Failure") never says which.
        const reasonCode =
          typeof (reason as { output?: { statusCode?: unknown } } | null)?.output?.statusCode === "number"
            ? (reason as { output: { statusCode: number } }).output.statusCode
            : null;
        const offline =
          /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|network|timeout/i.test(reasonMsg);
        // 515 = WhatsApp reset the stream (restart required). A few in a row
        // is the fingerprint of two live sockets fighting over the same
        // credentials — not a dead network. Tracked for the storm breaker.
        const is515 = reasonCode === 515 || /restart required|stream errored/i.test(reasonMsg);
        if (mine) {
          if (is515) this.consecutive515 += 1;
          else this.consecutive515 = 0;
        }
        // 405 = stale WA Web version — drop the cached version so the next
        // dial refetches live instead of retrying the rejected one forever.
        const is405 = reasonCode === 405 || /405|bad request|version/i.test(reasonMsg);
        if (mine && is405) {
          resetWaVersion();
          this.consecutive405 += 1;
          console.log(
            `Session ${this.userId} got 405 (streak ${this.consecutive405}) — cleared cached WA version, next dial refetches.`,
          );
        } else if (mine) {
          this.consecutive405 = 0;
        }
        const conflicted = /conflict|replaced/i.test(reasonMsg);
        // QR refs exhausted = WhatsApp ran out of single-use QR codes and
        // closed the dial because nobody scanned in time. For a NEVER-LINKED
        // line this is "still waiting for the first scan", not a failure:
        // refresh quietly on a slowing cadence instead of alarming retries.
        const qrExhausted = reasonCode === 408 && /QR refs attempts ended/i.test(reasonMsg);
        if (!mine) {
          console.log(`Session ${this.userId} stale socket closed (${reasonMsg}) — ignoring`);
        } else if (!this.stopped) {
          if (qrExhausted && !this.everLinked) {
            this.qrExhaustions += 1;
            this.reconnectFailures += 1;
            // 60s → 2m → 5m → 15m cap. Early cycles stay fast so a scanner
            // mid-flow gets a fresh QR quickly; idle lines go quiet.
            const wait = Math.min(60_000 * [1, 2, 5, 15][Math.min(this.qrExhaustions - 1, 3)], 15 * 60_000);
            this.nextDialNotBefore = Date.now() + wait;
            this.lastError = "Waiting for first scan — QR refreshes automatically. Scan it on the Link page.";
            console.log(
              `Session ${this.userId} still waiting for first scan (quiet QR cycle ${this.qrExhaustions}) — next QR in ${Math.round(wait / 1000)}s.`,
            );
            setTimeout(() => {
              if (this.stopped || epoch !== this.epoch) return;
              if (Date.now() < this.nextDialNotBefore) return;
              this.connectToWhatsApp(this.userId).catch((err) => {
                this.status = "closed";
                this.lastError = err instanceof Error ? err.message : String(err);
                console.error(`Session ${this.userId} reconnect failed:`, err);
              });
            }, wait);
          } else if (conflicted) {
            // Another client with the same credentials took over — usually a
            // duplicate agent process (dev server + built server running at
            // once). Hammering reconnect just prolongs the fight: wait it out.
            this.reconnectFailures += 1;
            console.log(
              `Session ${this.userId} was REPLACED by another client — possible duplicate agent process running. Backing off 60s before retry ${this.reconnectFailures}.`,
            );
            // Three straight takeovers with no clean reconnect between them
            // means two live copies are fighting — page the owner once a day.
            // Fighting clients + reconnect storms read as automation to Meta.
            if (this.reconnectFailures >= 3) {
              void import("./model-outage.js")
                .then((m) => m.reportSessionConflict(this.userId, this.ownForms()[0] ?? null))
                .catch(() => {});
            }
            setTimeout(() => {
              if (this.stopped || epoch !== this.epoch) return;
              this.connectToWhatsApp(this.userId).catch((err) => {
                this.status = "closed";
                this.lastError = err instanceof Error ? err.message : String(err);
                console.error(`Session ${this.userId} reconnect failed:`, err);
              });
            }, 60_000);
          } else {
            // Backoff: 3s, 6s, 12s… capped at 60s. No internet (DNS) or a
            // WhatsApp outage just waits quietly and recovers on its own.
            // Storm breaker: 3+ straight 405s means the version source is
            // wrong — stop hammering WhatsApp with rejected dials (ban risk)
            // and wait 5 min for a fresh wave instead.
            // Fight breaker: 3+ straight 515s means two live sockets are
            // likely fighting over these credentials — back off 2 min and
            // say so instead of spinning hot.
            this.reconnectFailures += 1;
            const waveStuck = this.consecutive405 >= 3;
            const fightStuck = this.consecutive515 >= 3;
            const wait = waveStuck
              ? 5 * 60_000
              : fightStuck
                ? 2 * 60_000
                : Math.min(3000 * 2 ** (this.reconnectFailures - 1), 60_000);
            console.log(
              `Session ${this.userId} closed (${offline ? "no internet/WhatsApp unreachable" : reasonMsg}${reasonCode !== null ? ` [code ${reasonCode}]` : ""}) — retry ${this.reconnectFailures} in ${Math.round(wait / 1000)}s${waveStuck ? " [405 STORM BREAKER: version wave suspected, backing off — update PINNED_WA_VERSION if this persists]" : ""}${fightStuck ? " [515 FIGHT BREAKER: repeated stream resets — possible duplicate agent process sharing these credentials]" : ""}`,
            );
            setTimeout(() => {
              if (this.stopped || epoch !== this.epoch) return;
              this.connectToWhatsApp(this.userId).catch((err) => {
                this.status = "closed";
                this.lastError = err instanceof Error ? err.message : String(err);
                console.error(`Session ${this.userId} reconnect failed:`, err);
              });
            }, wait);
          }
        } else {
          console.log(`Session ${this.userId} closed (${reasonMsg}), not reconnecting (stopped)`);
        }
      } else if (connection === "open") {
        if (epoch !== this.epoch || this.sock !== sock) return;
        this.qr = null;
        this.pairingCode = null;
        this.status = "open";
        this.reconnectFailures = 0;
        this.consecutive405 = 0;
        this.consecutive515 = 0;
        this.qrExhaustions = 0;
        this.nextDialNotBefore = 0;
        this.everLinked = true;
        this.touchSession();
        console.log(`Session ${this.userId} opened connection`);
        // Proven good: persist the dialled version as last-good so the next
        // cold start skips the fetch chain entirely.
        if (this.dialledVersion) {
          void saveVersionToDb(this.dialledVersion).catch(() => {});
        }
        // Pick up anything that arrived while we were down.
        this.scheduleCatchUp(epoch);
      }
    });

    sock.ev.on("messages.upsert", async (event) => {
      // notify = live/just-arrived, append = backlog caught up after downtime.
      // Both are answered (deduped by id) so a restart never drops messages
      // that arrived while the agent was down.
      if (event.type !== "notify" && event.type !== "append") return;
      const current = this.sock;
      if (!current || current !== sock || epoch !== this.epoch) return;
      // The line's own chat ("Message yourself") is the owner's private
      // command line: messages the owner sends there MUST be heard, so
      // fromMe is only skipped for everyone else. Group self-sends stay
      // skipped (never reply to yourself in a group).
      for (const m of event.messages) {
        // One malformed/poison message must never break the loop or become an
        // unhandled rejection that takes down the session.
        try {
          if (!m?.key) continue;

          const remoteJid = m.key.remoteJid;
          if (!remoteJid) continue;
          // Status posts never enter the reply pipeline (they used to fall
          // through and confuse it). The owner's own posts become products;
          // everyone else's are dropped silently.
          if (remoteJid === "status@broadcast") {
            await this.handleStatusPost(m, current, epoch).catch((err) =>
              console.error(
                `Session ${this.userId} status ingest failed:`,
                err instanceof Error ? err.message : err,
              ),
            );
            continue;
          }
          const altJid = (m.key as { remoteJidAlt?: string }).remoteJidAlt ?? null;
          // The line's own chat ("Message yourself") is the owner's private
          // command line: heard, not skipped. Group self-sends stay skipped
          // (never reply to yourself in a group).
          // Sync check first (cheap); fall back to LID-mapping lookup so a
          // PN session still recognises its LID self-chat and vice versa.
          let selfChat = this.isOwnChatId(current, remoteJid, altJid);
          if (m.key.fromMe && !selfChat && !remoteJid.endsWith("@g.us")) {
            selfChat = await this.resolveOwnChatId(current, remoteJid, altJid).catch(() => false);
          }
          if (m.key.fromMe && !selfChat) continue;

          const mid = m.key.id ?? "";
          if (!mid || this.markSeen(mid)) continue;

          const got = extractIncoming(m);
          if (!got) continue;

          if (m.key.fromMe && selfChat) {
            // Our own sends echo back as fromMe. ID match = definitely ours.
            if (mid && this.echoIds.delete(mid)) {
              this.echoStreak = 0;
              continue;
            }
            // Fast echo (arrived before our send promise resolved): identical
            // text to what we just sent = ours, not owner typing. The lookup
            // is JID-form-agnostic (PN vs LID namespaces) so a form mismatch
            // can never turn an echo into a "new owner message" — that hole
            // is what caused runaway self-reply loops (e.g. endless greetings
            // after scheduling several tasks at once).
            const lastOut = this.lastOutgoingText(remoteJid);
            const sameRecent = lastOut && got.text !== "" && lastOut.text === got.text && Date.now() - lastOut.ts < 60_000;
            // In-flight echo: our text is still on the wire (typing delay /
            // cross-chat gap) so nothing is logged or ledgered yet.
            const inFlight = this.pendingMatches(remoteJid, got.text);
            if (sameRecent || inFlight) {
              if (this.lastEchoText === got.text) this.echoStreak += 1;
              else this.echoStreak = 1;
              this.lastEchoText = got.text;
              if (this.echoStreak === 3) {
                console.warn(
                  `[self-chat] echo-loop breaker engaged on ${this.userId} — same own text ${this.echoStreak}x, dropping echoes`,
                );
              }
              continue;
            }
            this.echoStreak = 0;
            this.lastEchoText = null;
            console.log(`[self-chat] heard owner message in own chat (${got.kind})`);
          }

        const ts = m.messageTimestamp;
        await this.handleIncoming({
          remoteJid,
          remoteJidAlt: altJid,
          key: { remoteJid, id: m.key.id, fromMe: m.key.fromMe, participant: m.key.participant },
          text: got.text,
          kind: got.kind,
          mentioned: got.mentioned,
          quotedParticipant: got.quotedParticipant,
          quotedText: got.quotedText,
          sentAt: typeof ts === "number" ? ts * 1000 : Number(ts ?? Date.now()),
          pushName: m.pushName ?? undefined,
          sock: current,
          alreadyLogged: false,
          rawForLog: m,
        });
        } catch (err) {
          console.error(`Session ${this.userId} inbound loop: skipping one message:`, err instanceof Error ? err.message : err);
        }
      }
    });

    // Save credentials whenever they are updated
    sock.ev.on("creds.update", saveCreds);
  }

  /**
   * One shared pipeline for every inbound customer message — live or
   * backlog. Answers text/captioned media via the agent; acknowledges
   * media-without-words and stickers honestly instead of ignoring them;
   * records the id so neither a restart nor a duplicate delivery can
   * cause a second reply or a dropped message.
   */
  private async handleIncoming(args: {
    remoteJid: string;
    remoteJidAlt?: string | null;
    key: { remoteJid?: string | null; id?: string | null; fromMe?: boolean | null; participant?: string | null };
    text: string;
    kind: IncomingKind;
    sentAt: number;
    pushName?: string | null;
    sock: ReturnType<typeof makeWASocket>;
    alreadyLogged: boolean;
    rawForLog?: WAMessage;
    mentioned?: string[];
    quotedParticipant?: string | null;
    quotedText?: string | null;
  }): Promise<void> {
    const { remoteJid, key, sentAt, pushName, sock, alreadyLogged, rawForLog } = args;
    let text = args.text;
    let kind: IncomingKind = args.kind;
    const mentioned = args.mentioned ?? [];
    const quotedParticipant = args.quotedParticipant ?? null;
    const quotedText = (args.quotedText ?? "").trim().slice(0, 300);
    const remoteJidAlt = args.remoteJidAlt ?? null;
    const mid = key.id ?? "";
    if (!mid) return;
    // Operating mode, warmed early: the pre-queue react paths (stickers,
    // laugh emoji) consult the cached mode so companion lines skip read
    // receipts on things they merely acknowledge. Fail-open (autonomous).
    let companionPre = false;
    try {
      const st = await import("./agent-tools/store.js");
      companionPre = st.peekLineMode(this.userId) === "companion";
      void st.loadPersona(this.userId).catch(() => null);
    } catch {
      /* autonomous */
    }
    const ageMin = Math.max(0, (Date.now() - sentAt) / 60000);
    if (ageMin > 60 * 48) {
      console.log(`[inbound] "${remoteJid}" dropped: message is ${Math.round(ageMin / 60)}h old — never blast a reply days late.`);
      recordInbound(this.userId, remoteJid.endsWith("@g.us") ? "group" : "dm", kind, "dropped-ancient");
      return; // ancient — never blast a reply days late.
    }

    // The line's own chat ("Message yourself") is the owner's private line.
    // Computed once, used by the STOP check, the access gate, and owner gating.
    // Sync check first, then LID-mapping lookup (PN session vs LID self-chat).
    let selfChat = this.isOwnChatId(sock, remoteJid, remoteJidAlt);
    if (!selfChat && !remoteJid.endsWith("@g.us")) {
      selfChat = await this.resolveOwnChatId(sock, remoteJid, remoteJidAlt).catch(() => false);
    }
    // Fallback: the shop number from settings IS this line. If the socket
    // hasn't learned its LID yet, the self-chat still matches the shop phone.
    if (!selfChat) {
      try {
        const { isOwnerJid, loadBusiness } = await import("./agent-tools/store.js");
        const b = await loadBusiness(this.userId).catch(() => null);
        if (b?.phone && isOwnerJid(remoteJid, b.phone)) selfChat = true;
      } catch {
        /* mapping already failed — gate below stays fail-closed except self */
      }
    }

    // WhatsApp-guideline opt-out handling. START is checked BEFORE the access
    // gate (blocked chats are dropped below, so an opt-in would never be heard
    // otherwise); STOP is checked after it. Keyword match only — one cheap
    // string test; DB calls happen solely on a match.
    const keyword = text.trim().toLowerCase().replace(/[.!…\s]+$/, "");
    const isOptOut =
      /^(stop|unsubscribe|opt[\s-]?out|please stop|stop please|do not (message|text|contact) me|remove me)$/.test(
        keyword,
      );
    const isOptIn = /^(start|subscribe|opt[\s-]?in|resume|unstop)$/.test(keyword);
    if (isOptIn && kind === "text") {
      try {
        const { removeFromBlacklist } = await import("./chat-access.js");
        if (await removeFromBlacklist(this.userId, remoteJid)) {
          this.rememberContact(remoteJid, pushName ?? undefined);
          await this.send(
            remoteJid,
            "Welcome back — broadcasts and replies are on again. Reply STOP anytime to opt out.",
          ).catch(() => {});
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
          return;
        }
      } catch {
        /* fall through to normal handling */
      }
    }

    // The line's own chat is always open, even if the DB is down
    // (fail-closed gates must never lock the owner out).
    // Access gate FIRST: blacklisted / non-whitelisted chats are dropped
    // entirely — no history, no log, no AI, no reply. Just dropped.
    if (!selfChat && !(await isChatAllowed(this.userId, remoteJid))) {
      // Any silent access drop looks exactly like "the bot is numb" — always
      // log which list blocked it, groups and 1:1 alike.
      const why = await import("./chat-access.js").then((m) => m.accessWhy(this.userId, remoteJid)).catch(() => null);
      const detail =
        why?.reason === "blacklisted"
          ? "it is on the BLOCK list (remove it on the Link page, or someone typed STOP here)"
          : why?.reason === "not-whitelisted"
            ? "the line is in EXCLUSIVE (allow-list) mode and this chat is not whitelisted"
            : "the access check hit a DB error (fail-closed)";
      console.log(`[access-gate] "${remoteJid}" dropped: ${detail} — no reply attempted.`);
      recordInbound(this.userId, remoteJid.endsWith("@g.us") ? "group" : "dm", kind, "dropped-access");
      return;
    }

    if (isOptOut && kind === "text") {
      try {
          const { isOwnerJid, loadBusiness } = await import("./agent-tools/store.js");
          const b = await loadBusiness(this.userId).catch(() => null);
          const senderIsOwner =
          selfChat ||
          isOwnerJid(remoteJid, b?.phone) ||
          (b?.adminVerified === true && !!b?.adminPhone ? isOwnerJid(remoteJid, b.adminPhone) : false);
        if (!senderIsOwner) {
          const { addToBlacklist } = await import("./chat-access.js");
          await addToBlacklist(this.userId, remoteJid, pushName ?? undefined);
          this.rememberContact(remoteJid, pushName ?? undefined);
          await this.send(
            remoteJid,
            "Noted — you won't receive broadcasts from us again. Reply START anytime to opt back in.",
          ).catch(() => {});
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
          return;
        }
      } catch {
        /* fall through; the access gate above already fails closed */
      }
    }

    // Media without words: acknowledge like a human, don't ghost them.
    // NOTE: no read receipt yet. Single ticks stay while she thinks; the
    // blue ticks land together with typing + reply, so the customer never
    // watches "seen" sit with no answer coming.
    // Voice notes go through Groq Whisper first: a transcript turns the note
    // into plain text and the normal pipeline answers it. Anything else, or
    // a failed transcription, keeps the honest fallback below.
    if (kind === "audio" && rawForLog) {
      try {
        const { transcribeVoiceNote } = await import("./voice-transcribe.js");
        const heard = await transcribeVoiceNote(rawForLog);
        if (heard) {
          console.log(`[voice] transcribed ${heard.length} chars in "${remoteJid}"`);
          text = `[Voice note]: ${heard}`;
          kind = "text";
        }
      } catch {
        /* fall through to the fallback reply */
      }
    }
    // Tap-react helper: humans react to a laugh/sticker with an emoji tap,
    // they don't type one out and hit send. A typed "😄" is a bot tell.
    const tapReact = async (emoji: string): Promise<void> => {
      try {
        await sock.sendMessage(remoteJid, {
          react: {
            text: emoji,
            key: { remoteJid, id: mid, fromMe: false, participant: key.participant ?? null },
          },
        });
      } catch {
        /* reactions are cosmetic */
      }
    };
    if (!text || (kind !== "text" && /^\[.*\]$/.test(text))) {
      // Stickers: react, never type a reply. In groups a random sticker that
      // isn't aimed at us gets silence (ledgered, no noise); a sticker
      // replying to OUR message gets a laugh tap back (thread continuity).
      if (kind === "sticker" && mid && !alreadyLogged) {
        let quotedMeNow = false;
        try {
          const meU = sock.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
          const ownIds = [meU?.id, meU?.lid, meU?.phoneNumber].filter((x): x is string => !!x);
          const { isSelfJid } = await import("./agent-tools/store.js");
          quotedMeNow = !!quotedParticipant && ownIds.some((id) => isSelfJid(quotedParticipant, id));
        } catch {
          /* treat as background */
        }
        try {
          if (!alreadyLogged && rawForLog) this.logIncoming(remoteJid, rawForLog, `[${kind}]`, kind);
          this.rememberContact(remoteJid, pushName ?? undefined);
          // Companion lines don't mark read on things they merely acknowledge —
          // the single grey tick tells the owner it still needs human eyes.
          if (!companionPre) {
            try {
              await sock.readMessages([{ ...key, fromMe: false }]);
            } catch {
              /* receipts are cosmetic */
            }
          }
          if (!remoteJid.endsWith("@g.us") || quotedMeNow) await tapReact("😂");
          recordInbound(this.userId, remoteJid.endsWith("@g.us") ? "group" : selfChat ? "self" : "dm", kind, remoteJid.endsWith("@g.us") && !quotedMeNow ? "silent-group-sticker" : "reacted-sticker");
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
        } catch (error) {
          console.error("Message processing failed:", error);
        }
        return;
      }
      const reply =
        kind === "audio"
          ? "Voice note received — I couldn't play it right now, please type it for me?"
          : "Got it — what would you like me to check on it? Type it for me.";
      try {
        if (!alreadyLogged && rawForLog) this.logIncoming(remoteJid, rawForLog, `[${kind}]`, kind);
        this.rememberContact(remoteJid, pushName ?? undefined);
        try {
          await sock.readMessages([{ ...key, fromMe: false }]);
        } catch {
          /* receipts are cosmetic — never block the reply */
        }
        await this.sendNaturalReply(remoteJid, reply, { id: key.id, participant: key.participant, text: reply });
        recordInbound(this.userId, remoteJid.endsWith("@g.us") ? "group" : selfChat ? "self" : "dm", kind, "replied-media-ack");
        await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
      } catch (error) {
        console.error("Message processing failed:", error);
      }
      return;
    }
    // Laugh/smile-only texts ("😂", "😂😂", "😊"): mirror with a tap
    // reaction instead of running the whole agent loop to type a reply.
    // 1:1 always; groups only when it's a reply to OUR message (otherwise
    // the social brain below decides — usually silence).
    if (kind === "text" && !alreadyLogged && mid && isLaughEmojiOnly(text)) {
      let quotedMeNow = false;
      try {
        const meU = sock.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
        const ownIds = [meU?.id, meU?.lid, meU?.phoneNumber].filter((x): x is string => !!x);
        const { isSelfJid } = await import("./agent-tools/store.js");
        quotedMeNow = !!quotedParticipant && ownIds.some((id) => isSelfJid(quotedParticipant, id));
      } catch {
        /* treat as background */
      }
      if (!remoteJid.endsWith("@g.us") || quotedMeNow) {
        try {
          if (!alreadyLogged && rawForLog) this.logIncoming(remoteJid, rawForLog, text, kind);
          this.rememberContact(remoteJid, pushName ?? undefined);
          if (!companionPre) {
            try {
              await sock.readMessages([{ ...key, fromMe: false }]);
            } catch {
              /* receipts are cosmetic */
            }
          }
          await tapReact(mirrorLaugh(text));
          recordInbound(this.userId, remoteJid.endsWith("@g.us") ? "group" : selfChat ? "self" : "dm", kind, "reacted-laugh");
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
        } catch (error) {
          console.error("Message processing failed:", error);
        }
        return;
      }
    }

    const incomingText = (kind === "text" ? text : `${text}\n[Sent with a ${kind} — you cannot view media, reply to the caption and never claim to see the photo.]`).slice(
      0,
      WhatsappSession.MAX_INCOMING,
    );

    // Serialize per chat + scope the tool context to THIS chat only, so a
    // scheduled interrupt and a live message can't interleave or leak.
    await this.runExclusive(remoteJid, async () => {
      try {
      this.touch(remoteJid);
      if (remoteJid.endsWith("@g.us")) {
        // Groups don't go through rememberContact (name comes from metadata),
        // but still track liveness for sorting.
        const prev = this.contacts.get(remoteJid);
        if (prev) this.contacts.set(remoteJid, { ...prev, lastSeen: Date.now() });
      }
      await this.ensureHistory(remoteJid);
      const history = this.historyFor(remoteJid);
      const isGroupChat = remoteJid.endsWith("@g.us");
      // Owner resolution BEFORE history so the model sees WHO is talking.
      // selfChat (Message yourself) is always owner; admin line + shop
      // number are owners too. Customers stay unmarked.
      const { isOwnerJid: isOwnerJidEarly, loadBusiness: loadBusinessEarly } = await import("./agent-tools/store.js");
      let isOwnerEarly = selfChat;
      try {
        const bEarly = await loadBusinessEarly().catch(() => null);
        if (!isOwnerEarly) {
          isOwnerEarly =
            isOwnerJidEarly(remoteJid, bEarly?.phone) ||
            (bEarly?.adminVerified === true && !!bEarly?.adminPhone
              ? isOwnerJidEarly(remoteJid, bEarly.adminPhone)
              : false);
        }
      } catch {
        /* selfChat alone still counts when DB is down */
      }
      // Operating mode (Home → Agent mode). Companion = quiet junior partner:
      // defers to an active owner, skips read receipts unless replying,
      // ignores non-business DMs. Autonomous = today's full behaviour.
      let companion = companionPre;
      let ownerDefer = false;
      try {
        const st = await import("./agent-tools/store.js");
        if (isOwnerEarly) st.touchOwnerActive(this.userId, remoteJid);
        const personaForMode = await st.loadPersona(this.userId).catch(() => null);
        companion = st.lineMode(personaForMode) === "companion";
        ownerDefer =
          companion && !isOwnerEarly && st.ownerRecentlyActive(this.userId, remoteJid);
        if (ownerDefer) {
          console.log(`[companion] "${remoteJid}" deferred — owner active here recently, staying quiet and unread.`);
        }
      } catch {
        /* fail open = autonomous */
      }
      // Tag group messages with the sender so the model knows WHO said what.
      // 1:1 owner messages carry [OWNER] so "recap", promos and stock
      // changes are acted on — the model never confuses owner for customer.
      // A highlighted (replied-to) message rides along as quoted context so
      // the model answers THAT message, not just the new line under it.
      const senderName = (pushName ?? "").trim();
      let quotedPrefix = "";
      if (quotedText) {
        const meU = sock.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
        const ownIds = [meU?.id, meU?.lid, meU?.phoneNumber].filter((x): x is string => !!x);
        const who = quotedParticipant
          ? ownIds.includes(quotedParticipant)
            ? "you"
            : (this.contacts.get(quotedParticipant)?.name ?? quotedParticipant.split("@")[0])
          : "";
        quotedPrefix = who ? `[Quoting ${who}: "${quotedText}"] ` : `[Quoting: "${quotedText}"] `;
      }
      const baseText =
        isGroupChat && senderName ? `[${senderName.slice(0, 40)}] ${quotedPrefix}${incomingText}` : `${quotedPrefix}${incomingText}`;
      const displayText = !isGroupChat && isOwnerEarly ? `[OWNER] ${baseText}` : baseText;
      if (isGroupChat) {
        // Backdrop: the model otherwise only remembers turns it replied to.
        // Inject surrounding chatter (newest-last, deduped via watermark) so it
        // actually knows what's happening in the group.
        const wm = this.backdropTs.get(remoteJid) ?? 0;
        const log = this.messageLog.get(remoteJid) ?? [];
        const fresh = log.filter((e) => e.ts > wm && e.id !== mid).slice(-12);
        for (const e of fresh) {
          const t = e.text.length > 220 ? `${e.text.slice(0, 220)}…` : e.text;
          history.append(e.fromMe ? "assistant" : "user", t);
        }
        if (log.length > 0) this.backdropTs.set(remoteJid, log[log.length - 1].ts);
      }
      history.append("user", displayText);
      // Voice cloning + saved manner notes + group social memory in PARALLEL
      // (independent reads — sequential awaits used to cost full roundtrips).
      // Voice mirror: 1:1 customers only; groups follow the group persona,
      // the owner gets direct [agent] efficiency. Cold profiles return null.
      const historyLen = history.all().length;
      const [style, promptNotes, groupSocialText] = await Promise.all([
        !isGroupChat && !isOwnerEarly
          ? import("./style-profile.js")
              .then((m) => m.styleDirectiveFor(this.userId, remoteJid, text, historyLen > 1))
              .catch(() => null)
          : Promise.resolve(null),
        import("./agent-tools/prompt-note-tools.js")
          .then((m) => m.getPromptNotesBlock(this.userId, remoteJid))
          .catch(() => null),
        // SGI social memory: purpose, rules, once-only intro (groups only).
        isGroupChat
          ? import("./social/group-memory.js")
              .then(async (m) => {
                const social = await m.loadGroupSocial(this.userId, remoteJid).catch(() => null);
                return social ? m.groupSocialBlock(social) : null;
              })
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      // SGI member touch: liveness only — no profiling, no labels.
      if (isGroupChat && key.participant) {
        import("./social/group-memory.js")
          .then((m) => m.touchGroupMember(this.userId, remoteJid, key.participant as string, pushName ?? "unknown", false))
          .catch(() => {});
      }
      this.rememberContact(remoteJid, pushName ?? undefined);
      if (!alreadyLogged && rawForLog) this.logIncoming(remoteJid, rawForLog, displayText, kind);
      // All socket writes go through the session-wide serializer: one account,
      // one voice at a time (ban-safe). Receipts below still use the raw sock.
      const psock = this.liveSock() ?? sock;
      const scoped = this.scopedContext(
        remoteJid,
        async (to, message) => {
          await sendWithTyping(psock, to, message);
          this.logOutgoing(to, message);
        },
        false,
        psock,
      );
      // isOwner was resolved above (owner gate needs full business info);
      // scoped maps still guarantee no cross-chat leakage.
      // Reuse the early result — same value, no second DB read.
      const isOwner = isOwnerEarly;
      scoped.isOwner = isOwner;
      // Owner chats keep the full session view (broadcast audience, cross-chat
      // reports). Customers stay scoped to their own chat — no leakage.
      if (isOwner) {
        scoped.contacts = this.contacts;
        scoped.messageLog = this.messageLog;
      }
      // Single-pass social brain: EVERY group message goes through ONE cheap
      // LLM call with the last 5 messages as context. It classifies (speak or
      // stay silent) AND drafts the reply in the same call — no second "should
      // I reply?" probe plus full loop. Silence = 1 cheap call. Simple social
      // reply = 1 cheap call (draft sent directly). Only factual/action
      // messages pay for the full tool loop (needsTools=true).
      let group: GroupContext | null = null;
      let moderationForAgent: { severity: number; ruleId: string; reason: string } | null = null;
      let socialHintForAgent: string | null = null;
      let socialTagJids: string[] = [];
      let socialQuoteIt = false;
      if (remoteJid.endsWith("@g.us")) {
        group = await this.groupContext(remoteJid).catch(() => null);
        if (group) {
          const me = sock.user as unknown as { id?: string; lid?: string; phoneNumber?: string } | null | undefined;
          const selfIds = [me?.id, me?.lid, me?.phoneNumber].filter((x): x is string => !!x);
          const { isSelfJid: matchSelf } = await import("./agent-tools/store.js");
          const mentionedMe = mentioned.some((j) => selfIds.some((s) => matchSelf(j, s)));
          const quotedMe = !!quotedParticipant && selfIds.some((s) => matchSelf(quotedParticipant, s));
          const lower = incomingText.toLowerCase();
          const nameHit = group.names.some((n) => n.length >= 3 && lower.includes(n));
          const addressed = mentionedMe || quotedMe || nameHit;
          group = { ...group, addressed };
          // Roles (for aim + moderation duty) + cheap moderation verdict first:
          // L2+ with duty (or L3+ always) forces speech even if social says silent.
          let rolesOn: string[] = [];
          let forceSpeak: string | null = null;
          try {
            const { loadRoles } = await import("./agent-tools/store.js");
            const { normalizeRoles, ROLE_ORDER } = await import("../roles/roles.js");
            const rawRoles = await loadRoles(this.userId).catch(() => null);
            rolesOn = (ROLE_ORDER as string[]).filter((k) => (normalizeRoles(rawRoles) as Record<string, boolean>)[k]);
          } catch {
            /* roles unreadable — general aim */
          }
          if (!isOwner) {
            try {
              const { analyzeModeration, recordIncident, recentIncidentCount } = await import("./social/moderation.js");
              const senderJid = key.participant ?? remoteJid;
              let verdict = analyzeModeration(incomingText, { quotedText });
              if (verdict.severity === 1 && verdict.ruleId === "SPAM_001") {
                const priors = await recentIncidentCount(this.userId, remoteJid, senderJid).catch(() => 0);
                if (priors >= 1) verdict = { ...verdict, severity: 2, reason: "repeated-spam" };
              }
              if (verdict.severity >= 2) {
                const moderatorOn = rolesOn.includes("moderator");
                if (verdict.severity >= 3 || moderatorOn) {
                  forceSpeak = `moderation-L${verdict.severity}(${verdict.reason})`;
                  moderationForAgent = { severity: verdict.severity, ruleId: verdict.ruleId, reason: verdict.reason };
                }
                void recordIncident({
                  userId: this.userId,
                  groupJid: remoteJid,
                  messageId: mid ?? `nomid-${Date.now()}`,
                  senderJid,
                  verdict,
                  action: verdict.severity >= 3 ? "escalate:notify_owner" : moderatorOn ? "warn" : "observe:duty-off",
                });
              }
            } catch {
              /* moderation is best-effort */
            }
          }
          // Context window: last 5 messages, oldest first, current EXCLUDED.
          const nowMs = Date.now();
          const log = this.messageLog.get(remoteJid) ?? [];
          const recentCtx = log.slice(-5).map((e) => {
            const nm = e.fromMe ? "Senap(you)" : (this.contacts.get(remoteJid)?.name ?? "member");
            return {
              sender: e.fromMe ? "Senap(you)" : (key.participant ? (this.contacts.get(key.participant)?.name ?? key.participant.split("@")[0]) : nm),
              text: (e.text ?? "").slice(0, 140),
              fromMe: e.fromMe,
              secsAgo: Math.max(0, Math.round((nowMs - e.ts) / 1000)),
            };
          });
          let recentOurs = 0;
          for (let i = log.length - 1; i >= 0 && recentOurs < 4; i--) {
            if (log[i]?.fromMe) recentOurs++;
            else break;
          }
          let secsSinceLastOurs: number | null = null;
          for (let i = log.length - 1; i >= 0; i--) {
            if (log[i]?.fromMe) {
              secsSinceLastOurs = Math.max(0, Math.round((nowMs - log[i].ts) / 1000));
              break;
            }
          }
          let humanAnsweredJustBefore = false;
          try {
            const { looksAnswered } = await import("./social/participation.js");
            const nonBot = log.filter((e) => !e.fromMe).slice(-2);
            humanAnsweredJustBefore = nonBot.length > 0 && looksAnswered(nonBot.map((e) => e.text));
          } catch {
            /* treat as false */
          }
          const burstWindow = log.slice(-2);
          const sameSenderBurst =
            burstWindow.length === 2 &&
            !burstWindow[0].fromMe && !burstWindow[1].fromMe &&
            burstWindow[1].ts - burstWindow[0].ts < 30_000;
          const { decideSocial } = await import("./social/decision-engine.js");
          const { loadAdapt, effectiveBar, recordSpeak, recordSilent, recordQuotedBack } = await import("./social/adaptive.js");
          const mode = group.managed?.mode ?? "quiet";
          // Adaptive bar: configured threshold + learned bias + room-size
          // penalty. The board (dashboard) shows each group's live bar.
          let bar = group.threshold;
          try {
            const adapt = await loadAdapt(this.userId, remoteJid, mode);
            bar = effectiveBar(group.threshold, group.members, adapt.bias);
          } catch {
            /* adapt unreadable — configured bar stands */
          }
          // Quote-back is the strongest "wanted" signal: someone replied to
          // OUR message. Record it before deciding (it tunes future bias).
          if (quotedMe && !isOwner) {
            try {
              recordQuotedBack(this.userId, remoteJid);
            } catch {
              /* stats best-effort */
            }
          }
          const decision = await decideSocial({
            text: incomingText,
            senderName: senderName || remoteJid.split("@")[0],
            senderJid: key.participant ?? remoteJid,
            quotedText,
            recent: recentCtx,
            aim: group.aim,
            subject: group.subject,
            members: group.members,
            mode,
            // Companion is calmer: unaddressed chatter needs a higher bar.
            // Direct address (@/quote/name-call) is unaffected (the summon
            // exception inside decideSocial still breaks through).
            threshold: bar + (companion && !mentionedMe && !quotedMe ? 0.1 : 0),
            rolesOn,
            mentionedMe,
            quotedMe,
            nameHit,
            isOwner,
            recentOurs,
            secsSinceLastOurs,
            humanAnsweredJustBefore,
            sameSenderBurst,
          });
          const senderJid = key.participant ?? remoteJid;
          const tagJids = decision.tagSender && senderJid.includes("@") ? [senderJid] : [];
          if (forceSpeak && !decision.speak) {
            console.log(`[social-brain] "${group.subject}" silent(${decision.action}:${decision.reason}) overridden by ${forceSpeak}`);
          }
          // Companion defers to an active owner — except L3+ safety duties,
          // which must still file their escalation (handled in the loop below).
          const deferHere = ownerDefer && (!moderationForAgent || moderationForAgent.severity < 3);
          const speak = (decision.speak || !!forceSpeak) && !deferHere;
          console.log(
            `[social-brain] "${group.subject}" ${decision.action} conf=${decision.confidence} bar=${bar} tools=${decision.needsTools} tag=${tagJids.length > 0} quote=${decision.quote} -> ${speak ? "reply" : "silent"} (${decision.reason}${forceSpeak ? `+${forceSpeak}` : ""}${deferHere ? "+owner-defer" : ""})`,
          );
          try {
            if (speak) recordSpeak(this.userId, remoteJid);
            else recordSilent(this.userId, remoteJid);
          } catch {
            /* stats best-effort */
          }
          if (!speak) {
            recordInbound(this.userId, "group", kind, deferHere ? "deferred-owner-present" : `silent-brain:${decision.action}:${decision.reason}`.slice(0, 90));
            await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
            // Rare acknowledgement so the bot doesn't look numb — much rarer
            // than before (dolls react to everything; humans mostly don't).
            // Companions stay fully silent: no ticks, no reactions.
            if (Math.random() < 0.08 && mid && !companion) {
              try {
                await psock.sendMessage(remoteJid, {
                  react: {
                    text: "👍",
                    key: { remoteJid, id: mid, fromMe: false, participant: key.participant ?? null },
                  },
                });
              } catch {
                /* reactions are cosmetic */
              }
            }
            return;
          }
          if (!decision.needsTools && decision.draft && !moderationForAgent) {
            // Single-pass fast path: draft sent directly, no tool loop, no
            // second model call. Quote/tag ride along like a human would.
            try {
              try {
                await sock.readMessages([{ ...key, fromMe: false }]);
              } catch {
                /* receipts are cosmetic */
              }
              let out = decision.draft;
              if (tagJids.length > 0 && senderName && !out.includes(`@${senderName.split(" ")[0]}`)) {
                out = `@${senderName.split(" ")[0]} ${out}`;
              }
              await this.sendNaturalReply(
                remoteJid,
                out,
                decision.quote ? { id: key.id, participant: key.participant, text } : undefined,
                tagJids.length > 0 ? tagJids : undefined,
              );
              history.append("assistant", out);
              recordInbound(this.userId, "group", kind, "replied-fast");
              await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
            } catch (error) {
              recordInbound(this.userId, "group", kind, "failed-delivery");
              console.error(`Session ${this.userId} fast-path send failed:`, error);
            }
            return;
          }
          // Needs facts/tools (or moderation duty): fall through to the full
          // agent loop with the brain's hint riding as system context.
          socialTagJids = tagJids;
          socialQuoteIt = decision.quote;
          socialHintForAgent =
            `Social brain: ${decision.action} (${decision.reason}, conf ${decision.confidence}). ` +
            (decision.draft ? `Draft direction: "${decision.draft.slice(0, 200)}". ` : "") +
            `Tone: ${decision.tone}. ${decision.tagSender ? "Address the sender directly (@-tag them). " : ""}` +
            `${decision.quote ? "Quote-reply the triggering message to keep the thread. " : ""}` +
            `Keep it to 1 short bubble unless facts demand more. Never re-greet, never repeat your last message.`;
        }
      }
      // Agent access control (dashboard Home → Agent access). Schedule,
      // master read gate, and per-surface switches — enforced here so the
      // switches are real, not decoration. The owner always bypasses.
      if (!isOwner) {
        try {
          const store = await import("./agent-tools/store.js");
          const persona = await store.loadPersona(this.userId).catch(() => null);
          const ctl = store.normalizeControl(persona?.control);
          let blocked: string | null = null;
          if (ctl.paused || !ctl.readMessages) blocked = "paused";
          else if (isGroupChat && !ctl.replyGroups) blocked = "groups-off";
          else if (!isGroupChat && !ctl.replyDM) blocked = "dm-off";
          else {
            const biz = await store.loadBusiness(this.userId).catch(() => null);
            if (!store.isWithinActiveWindow(persona, biz?.timezone)) blocked = "off-hours";
          }
          if (blocked) {
            console.log(`[access] "${remoteJid}" dropped (${blocked}) — no reply attempted.`);
            recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, `dropped-control:${blocked}`);
            await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
            return;
          }
        } catch {
          /* control unreadable — fail open, the reply path still applies */
        }
      }
      // Companion owner-deferral: the owner is active in this chat, so the
      // junior partner steps back entirely — no reply, no ticks. Safety
      // escalations still file below (the loop is only skipped for public
      // replies; owner DM commands bypass via isOwner above).
      if (ownerDefer) {
        console.log(`[companion] "${remoteJid}" deferred — owner active here recently, staying quiet and unread.`);
        recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, "deferred-owner-present");
        await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
        return;
      }
      // Companion DM filter: the minor user doesn't do personal chats. Only
      // business (buying/factual) and small-talk openers get answered; the
      // rest stays unread for the owner. Autonomous lines skip this entirely.
      if (companion && !isOwner && !isGroupChat && kind === "text") {
        const { looksLikeBuyer, looksFactual } = await import("./social/decision-engine.js");
        const opener = smallTalkBucket(text) !== null;
        if (!opener && !looksLikeBuyer(text) && !looksFactual(text, "")) {
          console.log(`[companion] "${remoteJid}" personal DM ignored — left unread for the owner.`);
          recordInbound(this.userId, "dm", kind, "dropped-companion-personal");
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
          return;
        }
      }
      // Small-talk fast path: greetings / thanks / goodbyes in a 1:1
      // customer chat answer instantly with no model call at all. Placed
      // AFTER the access gate so paused/off-hours lines stay silent.
      // (Owner chats and groups fall through — owners need command
      // handling, groups need the reply gate.)
      if (kind === "text" && !isGroupChat && !isOwner) {
        const bucket = smallTalkBucket(text);
        if (bucket) {
          let quick: string;
          if (bucket === "greet") {
            // One greeting per conversation — re-greeting every "how far"
            // is the classic bot tell. If she already spoke in this chat
            // recently, acknowledge briefly instead of restarting the intro.
            const recent = this.histories.get(remoteJid)?.all().slice(-6) ?? [];
            const greeted = recent.some((h) => h.role === "assistant");
            if (greeted) {
              quick = "Hello! What can I do for you?";
            } else {
              const { loadPersona } = await import("./agent-tools/store.js");
              quick =
                (await loadPersona(this.userId).catch(() => null))?.greeting?.trim() ||
                "Hello! How can I help you today?";
            }
          } else if (bucket === "thanks") {
            quick = "You're welcome! Anything else I can help with? 😊";
          } else {
            quick = "Bye for now! I'm here whenever you need anything. 👋";
          }
          try {
            this.touch(remoteJid);
            try {
              await sock.readMessages([{ ...key, fromMe: false }]);
            } catch {
              /* receipts are cosmetic */
            }
            await this.sendNaturalReply(remoteJid, quick);
            history.append("assistant", quick);
            recordInbound(this.userId, isOwner ? "self" : "dm", kind, "replied-smalltalk");
            await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
          } catch (error) {
            console.error("Message processing failed:", error);
          }
          return;
        }
      }
      // Never go silent: if the agent run itself throws (model down, tool
      // loop blew up), the customer still gets an honest fallback and the
      // message is ledgered — a task may stumble, it never just dies.
      // NOTE: no holding bubble, ever — the reply lands when it is ready
      // (WhatsApp shows typing meanwhile). Stalling one-liners are banned.
      let reply: string;
      try {
        reply = await handleCustomerMessage({
          userId: this.userId,
          customerJid: remoteJid,
          incomingText: displayText,
          history: history.all(),
          sendText: scoped.sendText,
          sock: scoped.sock,
          contacts: scoped.contacts,
          messageLog: scoped.messageLog,
          group,
          style,
          promptNotes,
          groupSocial: groupSocialText,
          moderation: moderationForAgent,
          socialHint: socialHintForAgent,
        });
      } catch (error) {
        // Model outage (dead token, quota exhausted, timeout): stay SILENT
        // toward the customer — no fallback bubble, no receipts, nothing that
        // hints a model is behind the line. Ledger the message so catch-up
        // never retries it, and file one owner alert instead. The user text
        // is already in history, so context survives for when the model is
        // back; the owner alert carries the snippet for a manual follow-up.
        if (error instanceof ModelOutageError) {
          console.error(`Session ${this.userId} model outage, staying silent:`, error.shortCause);
          recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, `silent-model-outage:${error.shortCause.slice(0, 60)}`);
          await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
          const chatLabel = isGroupChat
            ? (group?.subject ?? remoteJid.split("@")[0])
            : (this.contacts.get(remoteJid)?.name ?? remoteJid.split("@")[0]);
          await reportModelOutage({
            userId: this.userId,
            chatJid: remoteJid,
            chatLabel,
            senderLabel: senderName || undefined,
            customerText: incomingText,
            cause: error,
            selfJid: this.ownForms()[0] ?? null,
          }).catch(() => {});
          return;
        }
        console.error(`Session ${this.userId} agent run failed, sending fallback:`, error);
        recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, "replied-fallback");
        reply =
          "Sorry about that — that hiccuped on my end. Please say that again and I'll sort it out.";
      }
      history.append("assistant", reply);

      console.log("User:", displayText);
      console.log("AI:", reply);

      // Now that the answer is ready: blue ticks, typing, reply — back to back, like a human.
      try {
        await sock.readMessages([{ ...key, fromMe: false }]);
      } catch {
        /* receipts are cosmetic — never block the reply */
      }
      // Caught-up backlog gets an honest human opener, not silence.
      // Owner chats get an [agent] tag so the owner instantly sees who sent
      // what in self-chat (both sides are fromMe in WhatsApp's UI).
      // Customer chats stay human — no tag, never smell like a bot.
      const agedReply = ageMin > 10 ? `Sorry for the slow reply — ${reply}` : reply;
      const finalReply =
        isOwner && !remoteJid.endsWith("@g.us") && !agedReply.startsWith("[agent]")
          ? `[agent] ${agedReply}`
          : agedReply;
      try {
        await this.sendNaturalReply(
          remoteJid,
          finalReply,
          socialQuoteIt || !isGroupChat ? { id: key.id, participant: key.participant, text } : undefined,
          socialTagJids.length > 0 ? socialTagJids : undefined,
        );
        await markProcessed(this.userId, remoteJid, mid, new Date(sentAt));
        recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, "replied-agent");
        // SGI: intro was just delivered — never repeat it.
        if (isGroupChat && groupSocialText) {
          import("./social/group-memory.js")
            .then((m) => m.saveGroupSocialPatch(this.userId, remoteJid, { introSent: true }))
            .catch(() => {});
        }
      } catch (error) {
        // Delivery itself failed (line dropped mid-reply): do NOT ledger it —
        // catch-up / the next message will retry instead of losing the task.
        recordInbound(this.userId, isGroupChat ? "group" : isOwner ? "self" : "dm", kind, "failed-delivery");
        console.error(`Session ${this.userId} reply delivery failed, will retry:`, error);
      }
      } catch (error) {
        console.error("Message processing failed:", error);
      }
    });
  }

  /** Sweep chats for incoming messages that arrived while we were down and
   *  were never answered (not in the processed ledger). Runs shortly after
   *  every (re)connect; answers only the latest per chat so nobody gets
   *  spammed, with full pulled history as context. */
  private scheduleCatchUp(epoch: number): void {
    setTimeout(() => {
      if (this.stopped || epoch !== this.epoch || !this.isConnected()) return;
      void this.runCatchUp(epoch).catch((e) => console.error(`Session ${this.userId} catch-up failed:`, e));
    }, 25_000);
  }

  private async runCatchUp(epoch: number): Promise<void> {
    if (!this.sock) return;
    const sock = this.sock;
    let answered = 0;
    for (const [jid, log] of this.messageLog) {
      if (epoch !== this.epoch || !this.isConnected()) return;
      if (jid === "status@broadcast") continue;
      const pending = log.filter((e) => !e.fromMe && e.id && !this.seenMessageIds.has(e.id));
      if (pending.length === 0) continue;
      // Newest first, stop at the first one already handled.
      let target = null;
      for (let i = pending.length - 1; i >= 0; i--) {
        const e = pending[i];
        if (Date.now() - e.ts > 24 * 60 * 60_000) break;
        if (await wasProcessed(this.userId, jid, e.id)) break;
        target = e;
        break;
      }
      if (!target) {
        // Everything recent was already answered — just remember the ids.
        for (const e of pending) if (e.id) this.markSeen(e.id);
        continue;
      }
      this.markSeen(target.id);
      const key = target.key ?? { remoteJid: jid, id: target.id, fromMe: false, participant: null };
      await this.handleIncoming({
        remoteJid: jid,
        remoteJidAlt: (target.key as { remoteJidAlt?: string } | null)?.remoteJidAlt ?? null,
        key,
        text: target.text,
        kind: (target.kind ?? "text") as IncomingKind,
        mentioned: [],
        quotedParticipant: null,
        sentAt: target.ts,
        pushName: this.contacts.get(jid)?.name,
        sock,
        alreadyLogged: true,
      });
      answered++;
      if (answered >= 15) break;
    }
    if (answered > 0) console.log(`Session ${this.userId} catch-up answered ${answered} chat(s)`);
  }
}

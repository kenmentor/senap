import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongoose";
import { Settings } from "@/lib/db/models/Settings";
import { Agent } from "@/lib/db/models/Agent";
import { User } from "@/lib/db/models/User";
import { slugForOwner } from "@/lib/storefront";
import { sessionUser, signedOut } from "@/lib/auth-helpers";

const TONES = ["naija", "simple", "formal"] as const;
const APPROACHES = ["guide", "closer"] as const;
const CATEGORIES = [
  "Phones & Gadgets",
  "Fashion",
  "Food & Drinks",
  "Beauty",
  "Electronics",
  "General store",
] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

type Tone = (typeof TONES)[number];
type Approach = (typeof APPROACHES)[number];

function clean(v: unknown, max: number): string {
  return String(v ?? "").trim().slice(0, max);
}

function templatePersona(shop: string, category: string, tone: Tone, approach: Approach) {
  const voice =
    tone === "naija"
      ? "Warm and sharp, simple Naija-flavoured English. Short messages, no big grammar."
      : tone === "formal"
        ? "Polite and professional, clean English. Courteous, never slang."
        : "Simple and short. Plain words, one question at a time, no fluff.";
  const style =
    approach === "guide"
      ? "Guide first: discover what the customer needs, narrow to 2 options, then close gently. Never dump the catalogue, never pressure."
      : "Close fast: confirm need quickly, recommend the best match, assume the sale and move to delivery details.";
  return {
    personality: `${voice} Sells ${category} for ${shop}. ${style}`,
    greeting: `Hello, welcome to ${shop}! How can I help you today?`,
    acts: `You are the sales assistant for ${shop} (${category}). Greet every customer warmly. ${style} Always confirm the live price and stock with your tools before promising anything.`,
    neverDo: "Never invent prices, stock, or delivery promises. Never pressure a customer who says no. Hold refunds and giveaways for the owner.",
  };
}

/**
 * One Groq call that tailors the persona to the shop. Fail-open: any error
 * (no key, timeout, bad JSON) returns null and the templates above apply.
 */
async function polishPersona(
  shop: string,
  category: string,
  tone: Tone,
  approach: Approach,
  fallback: { personality: string; greeting: string; acts: string; neverDo: string },
): Promise<{ personality: string; greeting: string; acts: string; neverDo: string }> {
  const key = (process.env.GROQ_API_KEY ?? "").trim();
  if (!key) return fallback;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) senap-dashboard/1.0",
      },
      body: JSON.stringify({
        model: (process.env.GROQ_MODEL ?? "").trim() || "openai/gpt-oss-20b",
        temperature: 0.7,
        max_tokens: 400,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You set up a WhatsApp sales employee for a small shop. Reply with JSON only: {greeting, personality, acts, neverDo}. Greeting under 20 words. No emojis in acts/neverDo.",
          },
          {
            role: "user",
            content: `Shop: ${shop}. Sells: ${category}. Tone: ${tone}. Approach: ${approach}. Base: ${JSON.stringify(fallback)}. Improve it for this exact shop, keep the same meaning, plain words.`,
          },
        ],
      }),
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return fallback;
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const raw = data?.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const pick = (k: string) =>
      typeof parsed[k] === "string" && (parsed[k] as string).trim()
        ? (parsed[k] as string).trim().slice(0, 500)
        : fallback[k as keyof typeof fallback];
    return {
      greeting: pick("greeting"),
      personality: pick("personality"),
      acts: pick("acts"),
      neverDo: pick("neverDo"),
    };
  } catch {
    return fallback;
  }
}

/** Has this owner finished guided setup? Used for the local auto-redirect. */
export async function GET() {
  const me = await sessionUser();
  if (!me) return signedOut();
  try {
    await dbConnect();
    const doc = await Settings.findOne({ ownerId: me.id })
      .select("onboardedAt business")
      .lean();
    const done =
      !!doc &&
      (doc as { onboardedAt?: unknown }).onboardedAt != null &&
      String((doc as { business?: { name?: string } }).business?.name ?? "").trim() !== "";
    return NextResponse.json({ done });
  } catch {
    return NextResponse.json({ done: true });
  }
}

/**
 * Guided setup: one POST applies the wizard answers everywhere — business
 * profile, store address, agent voice + hours. Idempotent: safe to re-run,
 * later runs overwrite earlier ones.
 */
export async function POST(req: Request) {  const me = await sessionUser();
  if (!me) return signedOut();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const businessName = clean(body.businessName, 60) || "My Shop";
  const ownerName = clean(body.ownerName, 40);
  const phone = clean(body.phone, 30);
  const categoryRaw = clean(body.category, 40);
  const category = (CATEGORIES as readonly string[]).includes(categoryRaw) ? categoryRaw : "General store";
  const tone: Tone = (TONES as readonly string[]).includes(String(body.tone)) ? (body.tone as Tone) : "naija";
  const approach: Approach = (APPROACHES as readonly string[]).includes(String(body.approach))
    ? (body.approach as Approach)
    : "guide";
  const days = (Array.isArray(body.days) ? body.days : []).filter((d): d is string =>
    (DAYS as readonly string[]).includes(String(d)),
  );
  // Reach answers drive the real switches: status posts auto-list into the
  // store (+ catalog mirror), DM/group replies and promo duties follow the
  // owner's comfort. "Notes only" DMs still log everything for the owner.
  const postStatus = body.postStatus !== false;
  const replyDM = body.replyDM !== false;
  const replyGroups = body.replyGroups === true;
  const promos = body.promos !== false;
  const open = /^\d{2}:\d{2}$/.test(String(body.open ?? "")) ? String(body.open) : "08:00";
  const close = /^\d{2}:\d{2}$/.test(String(body.close ?? "")) ? String(body.close) : "21:00";

  try {
    await dbConnect();

    // 1. Business profile (+ display name). onboardedAt marks setup done.
    await Settings.updateOne(
      { ownerId: me.id },
      {
        $set: {
          key: me.id,
          ownerId: me.id,
          onboardedAt: new Date(),
          "business.name": businessName,
          ...(ownerName ? { "business.owner": ownerName } : {}),
          ...(phone ? { "business.phone": phone } : {}),
        },
      },
      { upsert: true },
    );
    if (ownerName) {
      await User.updateOne({ _id: me.id }, { $set: { name: ownerName } }).catch(() => null);
    }
    const storeSlug = await slugForOwner(me.id).catch(() => "shop");

    // 2. Persona: templates tuned by the answers, AI-polished when possible.
    const fallback = templatePersona(businessName, category, tone, approach);
    const persona = await polishPersona(businessName, category, tone, approach, fallback);

      // 3. Agent defaults for this owner (per-owner key, never the shared one).
      // Write-through: identity/control/roles land on EVERY doc this owner
      // has — per-line docs otherwise keep winning with stale voices (the
      // split-identity bug: one line answering as two different shops).
      const key = `default:${me.id}`;
      const control = { paused: false, readMessages: true, replyDM, replyGroups, statusImport: postStatus, catalogMirror: postStatus };
      const roles = {
        salesperson: true,
        support: true,
        moderator: true,
        personal_assistant: true,
        store_manager: true,
        marketing: promos,
        admin: true,
      };
      const identity = {
        name: businessName,
        role: approach === "closer" ? "Sales closer" : "Sales guide",
        personality: persona.personality,
        greeting: persona.greeting,
        acts: persona.acts,
        neverDo: persona.neverDo,
        days: days.length > 0 ? days : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
        open,
        close,
        control,
        roles,
      };
      await Agent.updateOne({ key, ownerId: me.id }, { $set: { key, ownerId: me.id, ...identity } }, { upsert: true });
      const synced = await Agent.updateMany({ ownerId: me.id, key: { $ne: key } }, { $set: identity }).catch(() => null);
      if (synced && (synced as { modifiedCount?: number }).modifiedCount) {
        console.log(`[api/onboarding] unified identity across ${(synced as { modifiedCount: number }).modifiedCount} line doc(s)`);
      }

    return NextResponse.json({ ok: true, storeSlug, ai: persona !== fallback });
  } catch (e) {
    console.error("[api/onboarding] failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Database is offline. Retry in a moment." }, { status: 503 });
  }
}

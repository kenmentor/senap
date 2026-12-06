/**
 * Demo harness: fires sample WhatsApp messages through the REAL pipeline
 * stages and prints where each one lives or dies.
 *
 * Run: npx tsx src/scripts/demo-chat.ts [--user <userId>]
 *
 * Stages per scenario (same order as production handleIncoming):
 *   [providers]  model keys configured? (empty = every text goes silent)
 *   [ping]       one tiny live model call — proves the model serves
 *   [gates]      access gate + control switches (needs Mongo; skipped if down)
 *   [brain]      single-pass decideSocial verdict (1 cheap LLM call each)
 *   [verdict]    WOULD REPLY / WOULD STAY SILENT + why + the fix
 *
 * Read-only except the ping + brain calls (a few hundred tokens total).
 * Never prints keys — suffixes only (see test-groq.ts).
 */
import dotenv from "dotenv";

dotenv.config();
// Always show the raw brain exchange in demo runs.
process.env.SOCIAL_DEBUG = "1";

type Scenario = {
  name: string;
  kind: "text" | "sticker";
  text: string;
  group: boolean;
  mentionedMe?: boolean;
  quotedMe?: boolean;
  nameHit?: boolean;
  quotedText?: string;
  recentOurs?: number;
};

const SCENARIOS: Scenario[] = [
  { name: "DM product question", kind: "text", text: "Hello, do you have iPhone 13 in stock?", group: false },
  { name: "DM laugh emoji", kind: "text", text: "😂😂", group: false },
  { name: "DM sticker", kind: "sticker", text: "", group: false },
  { name: "Group background greeting", kind: "text", text: "Good morning everyone", group: true },
  {
    name: "Group @mention",
    kind: "text",
    text: "@Senap how far",
    group: true,
    mentionedMe: true,
  },
  {
    name: "Group quote-reply asking price",
    kind: "text",
    text: "how much last?",
    group: true,
    quotedMe: true,
    quotedText: "Infinix Hot 50i 8/128GB — 100k, box + receipt available",
  },
  {
    name: "Group thread follow-up",
    kind: "text",
    text: "what about delivery to Ikeja?",
    group: true,
    recentOurs: 1,
  },
  // The exact messages from the user report — all three must get replies.
  {
    name: "PROD-CASE unaddressed buyer",
    kind: "text",
    text: "I want to buy a phone",
    group: true,
  },
  {
    name: "PROD-CASE name-call question",
    kind: "text",
    text: "@Wifi Number (New) what do u have",
    group: true,
    nameHit: true,
  },
  {
    name: "PROD-CASE unaddressed what-do-you-sell",
    kind: "text",
    text: "What do u sale",
    group: true,
  },
];

async function main(): Promise<void> {
  const userId = (process.argv[process.argv.indexOf("--user") + 1] ?? "demo").trim() || "demo";
  const { default: AiClient } = await import("../assistant/ai-client.js");
  const providers = AiClient.providers();
  console.log(`\n=== [providers] userId=${userId} ===`);
  console.log(providers.length > 0 ? `OK — ${providers.join(" → ")}` : "EMPTY — every text reply will go silent. Set GROQ_API_KEY (or Cloudflare creds).");

  console.log(`\n=== [ping] one tiny live model call ===`);
  let modelAlive = false;
  try {
    const client = new AiClient();
    const t0 = Date.now();
    const res = await client.chat([{ role: "user", content: "Reply with exactly: ok" }], [], {
      timeoutMs: 30_000,
      maxTokens: 100, // reasoning models spend budget thinking — 20 starves the reply into emptiness
      reasoningEffort: "low",
    });
    modelAlive = !!(res.content ?? "").trim();
    console.log(modelAlive ? `OK — model answered in ${Date.now() - t0}ms via ${res.provider}` : "FAIL — empty reply");
  } catch (e) {
    console.log(`FAIL — ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }

  console.log(`\n=== [gates] access + control switches (needs Mongo) ===`);
  try {
    const { default: mongoose } = await import("mongoose");
    const { ensureMongo } = await import("../sessions/mongo.js");
    await ensureMongo();
    console.log(`mongo: ${mongoose.connection.readyState === 1 ? "up" : "down"}`);
    const { loadPersona, normalizeControl } = await import("../sessions/agent-tools/store.js");
    const persona = await loadPersona(userId).catch(() => null);
    const ctl = normalizeControl(persona?.control);
    console.log(
      `switches: paused=${ctl.paused} readMessages=${ctl.readMessages} replyDM=${ctl.replyDM} replyGroups=${ctl.replyGroups}`,
    );
    if (ctl.paused || !ctl.readMessages) console.log("!! BLOCKED — texts die here, emoji reactions still work.");
  } catch {
    console.log("mongo unreachable — gate checks SKIPPED (production may differ).");
  }

  const { decideSocial } = await import("../sessions/social/decision-engine.js");

  for (const s of SCENARIOS) {
    console.log(`\n--- ${s.name} ---`);
    console.log(`in: ${s.group ? "[group] " : "[dm] "}${s.kind === "sticker" ? "[sticker]" : `"${s.text}"`}`);
    // Pure pre-gate paths (no model): stickers + laugh-emoji tap-react.
    if (s.kind === "sticker") {
      console.log("brain: n/a (sticker) → tap-react 😂, no text sent. Verdict: WOULD REACT (no model needed).");
      continue;
    }
    if (/^[😂🤣😅😆😄😁😊🙂😉😹😻\s]+$/.test(s.text) && s.text.replace(/\s/g, "").length > 0) {
      console.log("brain: n/a (laugh-emoji) → tap-react mirror, no text sent. Verdict: WOULD REACT (no model needed).");
      continue;
    }
    if (!s.group) {
      // Production DMs bypass the group brain entirely — they go straight to
      // the full agent loop. So DM silence is never the brain's verdict;
      // it is gates, switches, model outage, or delivery.
      console.log("brain: SKIPPED by design — DMs go straight to the full agent loop (model + tools).");
      console.log(
        modelAlive
          ? "Verdict: WOULD ENTER full loop. If prod DMs still die, suspect gates/switches/outage — not the brain."
          : "Verdict: WOULD DIE in full loop — model is down (outage path stays silent). Fix [ping] first.",
      );
      continue;
    }
    const recentOurs = s.recentOurs ?? 0;
    const decision = await decideSocial({
      text: s.text,
      senderName: "Musa",
      senderJid: "2348012345678@s.whatsapp.net",
      quotedText: s.quotedText ?? "",
      recent:
        recentOurs > 0
          ? [{ sender: "Senap(you)", text: "Infinix Hot 50i 8/128GB — 100k, box + receipt available", fromMe: true, secsAgo: 120 }]
          : s.quotedMe
            ? [{ sender: "Senap(you)", text: s.quotedText ?? "", fromMe: true, secsAgo: 300 }]
            : [],
      aim: "GENERAL shop assistant: reply when addressed, asked something it can answer, or clearly useful — stay brief and human.",
      subject: "Demo Group",
      members: 25,
      mode: "active",
      threshold: 0.35,
      rolesOn: ["salesperson", "support"],
      mentionedMe: s.mentionedMe ?? false,
      quotedMe: s.quotedMe ?? false,
      nameHit: s.nameHit ?? ((!!s.mentionedMe || !!s.quotedMe) || /senap/i.test(s.text)),
      isOwner: false,
      recentOurs,
      secsSinceLastOurs: recentOurs > 0 ? 120 : null,
      humanAnsweredJustBefore: false,
      sameSenderBurst: false,
    }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
    if ("error" in decision) {
      console.log(`brain: FAILED — ${(decision as { error: string }).error}`);
      console.log("Verdict: WOULD STAY SILENT (brain down → fallback needs model → outage path). Check [providers]/[ping].");
      continue;
    }
    const d = decision as { speak: boolean; action: string; confidence: number; needsTools: boolean; draft: string; reason: string };
    console.log(
      `brain: speak=${d.speak} action=${d.action} conf=${d.confidence} needsTools=${d.needsTools} reason=${d.reason}`,
    );
    if (d.draft) console.log(`draft: "${d.draft.slice(0, 160)}"`);
    if (!modelAlive) {
      console.log("Verdict: WOULD STAY SILENT — brain may say speak, but the model is down so the reply path dies. Fix [ping] first.");
    } else if (!d.speak) {
      console.log("Verdict: WOULD STAY SILENT by decision (background chatter — correct for a human-like bot).");
    } else if (!d.needsTools && d.draft) {
      console.log("Verdict: WOULD REPLY via fast path (1 cheap call, draft sent directly, no tool loop).");
    } else {
      console.log("Verdict: WOULD REPLY via full agent loop (facts/tools grounded, then sent).");
    }
  }
  console.log("\nDone. If [ping] FAILs in production, every text scenario above ends silent — that is the break.");
  try {
    const { default: mongoose } = await import("mongoose");
    await mongoose.disconnect().catch(() => {});
  } catch {
    /* done anyway */
  }
  process.exit(0);
}

void main();

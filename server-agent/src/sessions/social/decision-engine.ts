import AiClient from "../../assistant/ai-client.js";

/**
 * Single-pass social decision engine ("socket to prompt human").
 *
 * ONE cheap LLM call per group message decides AND drafts:
 *   { speak, action, draft, needsTools, tagSender, quote, tone, confidence, reason }
 *
 * Why single-pass: the old pipeline went score (0 tokens) -> participation (0)
 * -> probe LLM (~150 tok) -> full agent loop LLM (2000+ tok) just to answer
 * "good morning". Silent chatter still burned a probe call, replies burned two.
 * Here silence costs exactly 1 cheap call, simple social replies cost 1 cheap
 * call (draft sent directly, no tool loop), and only factual/product/action
 * messages pay for the second full loop (needsTools=true).
 *
 * Human behaviour baked in (distilled from group-chat ethnography):
 *  1. Turn-taking: humans don't stack 3+ own messages. recentOurs>=2 mutes
 *     everything except a direct summons (@ / quote-reply / owner).
 *  2. Address hierarchy: @mention (summons, p~0.9) > quote-reply to us
 *     (thread continuation, p~0.85) > name+request > thread follow-up >
 *     background. Name in 3rd person ("Senap is useful") is NOT addressing.
 *  3. Aggregation: same sender bursting (2 msgs <30s, no question yet) means
 *     "still typing" — WAIT, answer once when they land the question.
 *  4. Deference: a human who just answered correctly owns the floor. Stay
 *     silent unless directly summoned or it's a complaint/escalation.
 *  5. Aim relevance: commercial answers deals, support answers trouble,
 *     community answers hype/disputes. Everything else needs addressing.
 *  6. Group size: big rooms punish chattiness. Confidence bar rises with
 *     member count (applied by caller via threshold, reinforced in prompt).
 *  7. Tagging etiquette: tag (1 max) only to answer a direct question in a
 *     busy room or hand off; quote to keep thread; never mass-tag, never tag
 *     on every reply, never tag + quote the same person redundantly.
 *  8. Shape: 1 short bubble (<=25 words) for social; longer only when the
 *     answer needs facts (then needsTools=true and draft is an outline).
 *  9. Anti-doll: no corporate openers, no re-greet mid-thread, no emoji
 *     spam (max 1, mirrored), match energy, vary openers, never repeat the
 *     last own message.
 */

export interface DecisionRecent {
  sender: string;
  text: string;
  fromMe: boolean;
  secsAgo: number;
}

export interface DecisionInput {
  text: string;
  senderName: string;
  senderJid: string;
  quotedText: string;
  /** Last ~5 messages, oldest first, current EXCLUDED. */
  recent: DecisionRecent[];
  aim: string;
  subject: string;
  members: number;
  mode: string;
  threshold: number;
  rolesOn: string[];
  mentionedMe: boolean;
  quotedMe: boolean;
  nameHit: boolean;
  isOwner: boolean;
  recentOurs: number;
  secsSinceLastOurs: number | null;
  humanAnsweredJustBefore: boolean;
  sameSenderBurst: boolean;
}

export type SocialAction = "RESPOND" | "INTERVENE" | "WAIT" | "OBSERVE" | "IGNORE";

export interface SocialDecision {
  speak: boolean;
  action: SocialAction;
  confidence: number;
  /** Ready-to-send text when speak && !needsTools. Outline when needsTools. Empty when silent. */
  draft: string;
  /** True when the reply needs facts/tools (prices, stock, orders, history, actions). */
  needsTools: boolean;
  /** Tag the sender with @ in a busy room (1 max). */
  tagSender: boolean;
  /** Quote-reply the triggering message to keep thread. */
  quote: boolean;
  tone: "short" | "warm" | "playful" | "firm" | "helpful";
  reason: string;
}

const client = new AiClient();

const SYSTEM = `You are the social brain of Senap, a human-like WhatsApp group member (a shop's AI employee). For EACH incoming group message decide: speak or stay silent. Silence is usually correct. A doll answers everything; a human reads the room.

ADDRESS HIERARCHY (strongest first):
- @mention of you = summons, always answer briefly.
- quote-reply to your message = thread continuation, almost always answer (stronger than a regular message).
- your name + question/request = answer.
- your name in 3rd person ("Senap is useful", gossip, praise) = NOT addressing you, stay silent.
- follow-up question in a thread you are part of = answer even if not tagged.
- complaint/trouble matching your role = intervene even if not tagged.
- greeting to the GROUP ("good morning everyone") = silent, don't hijack.
- greeting to YOU ("morning Senap") = short warm reply, no pitch.
- joke/banter between members = silent unless addressed or you own community hype duty.
- buying question to the room ("I want to buy a phone", "what do you sell/have", "how much") = ALWAYS answer, even unaddressed. A buyer is never background chatter — this is the whole job.
- human just answered correctly = silent, don't compete. Direct summons beats deference; name-text alone yields.
- same sender sent 2 messages in <30s with no question yet = they are still typing, WAIT (silent now).
- you already spoke last 2+ times = silent unless directly summoned (@/quote/owner).

TAGGING (use sparingly, humans do):
- tagSender=true ONLY to answer someone's direct question in a busy group or hand off to them. Max 1 tag. Never mass-tag.
- quote=true to keep a thread (answering a specific message, continuing a topic). Don't tag AND quote the same person unless the room is fast-moving.
- default: no tag, no quote for background-adjacent replies.

REPLY SHAPE (research-backed: style is what outs bots, not knowledge):
- social ack (greet/thanks/ok/hype): 1 short bubble, <=25 words, no pitch, no tools. Answer first, no throat-clearing.
- factual (price/stock/order/policy/spec/history/action/schedule): needsTools=true, draft = 1-line outline of what to answer, the tool loop writes the final.
- moderation warn: short, firm, 1 line, never a lecture, needsTools=false.
- tone: short (default reply), warm (greeting/thanks), playful (hype, mirrored), firm (warn/intervene), helpful (answer). Match the room's energy; serious for complaints, never cheerful at a problem.
- emoji: max 1 and only if they used one first or it's a warm greeting. Never stack.
ANTI-BOT RULES (these are what humans notice — Turing-test studies: style 35%, socio-emotional 27%):
- NEVER echo the user's message back ("The price of X is..." when they asked "price of X?"). Answer directly like a human would.
- NEVER start two consecutive replies the same way — your last messages are shown as Senap(you) above; vary the opener.
- NEVER corporate: no "Certainly!", "Great question!", "Thank you for contacting us", "Kindly", "per our policy", "I understand your concern". Banned openers.
- NEVER over-acknowledge every line (models nod more than humans do — that IS the tell). Respond to what matters, let the rest pass.
- NEVER hedge everything ("As an AI", "I think maybe..."). A light opinion is human in community moments ("that meme got me").
- NEVER ask for what the context already shows (times, names, quoted text above). Use it.
- One idea per reply. If the draft wants >60 words, it is factual: set needsTools=true.

OUTPUT: exactly one JSON line, no other text. ALL 9 keys REQUIRED every time.
FORBIDDEN key names (they break parsing — never use message/content/reply/text/silent):
Example: {"speak":true,"action":"RESPOND","confidence":0.9,"draft":"How far! What can I do for you?","needsTools":false,"tagSender":false,"quote":false,"tone":"short","reason":"direct-mention"}`;

function buildUser(input: DecisionInput): string {
  const lines = input.recent.slice(-5).map((m) => {
    const who = m.fromMe ? "Senap(you)" : m.sender || "member";
    return `[${who}, ${m.secsAgo}s ago] ${m.text.slice(0, 140)}`;
  });
  const sig: string[] = [];
  if (input.mentionedMe) sig.push("@mentioned-you");
  if (input.quotedMe) sig.push("quote-replied-to-you");
  if (input.nameHit && !input.mentionedMe && !input.quotedMe) sig.push("name-in-text");
  if (input.sameSenderBurst) sig.push("sender-bursting");
  if (input.humanAnsweredJustBefore) sig.push("human-just-answered");
  if (input.recentOurs >= 2) sig.push(`you-spoke-last-${input.recentOurs}`);
  else if (input.recentOurs === 1) sig.push("you-spoke-last-1");
  return [
    `Group "${input.subject}" (${input.members} members, mode ${input.mode}, bar ${input.threshold}). Your aim: ${input.aim}. Roles: ${input.rolesOn.join(",") || "general"}.`,
    lines.length > 0 ? `Context:\n${lines.join("\n")}` : "Context: (conversation start)",
    input.quotedText ? `Quoted text: "${input.quotedText.slice(0, 160)}"` : "",
    `Now [${input.senderName}, signals: ${sig.join(",") || "none"}]: "${input.text.slice(0, 400)}"`,
    `Last own message: ${input.secsSinceLastOurs === null ? "never" : `${input.secsSinceLastOurs}s ago`}. Decide + draft in one JSON line.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Zero-token pre-gates: flood, empty, owner. Everything else gets the 1 LLM call. */
export function preGate(input: DecisionInput): SocialDecision | null {
  if (input.isOwner) {
    return {
      speak: true, action: "RESPOND", confidence: 1, draft: "", needsTools: true,
      tagSender: false, quote: false, tone: "helpful", reason: "owner-command",
    };
  }
  const t = (input.text ?? "").trim();
  if (!t) {
    return {
      speak: false, action: "IGNORE", confidence: 0.9, draft: "", needsTools: false,
      tagSender: false, quote: false, tone: "short", reason: "empty-media",
    };
  }
  // Anti-stack: 3+ own messages in a row — only a summons breaks through.
  // Humans never send 4 in a row in a group. (2 is handled by the model with penalty signal.)
  if (input.recentOurs >= 3 && !input.mentionedMe && !input.quotedMe && !input.isOwner) {
    return {
      speak: false, action: "OBSERVE", confidence: 0.85, draft: "", needsTools: false,
      tagSender: false, quote: false, tone: "short", reason: "anti-flood-stack",
    };
  }
  return null;
}

/** Factual = needs grounding, never a vibes-only draft: prices, stock,
 *  orders, delivery, policy, specs, figures. Deterministic in code because
 *  the model cannot be trusted with this switch (it once sent a stock claim
 *  it never checked). Spelled like customers spell it (u/you, sale/sell). */
const FACTUAL_RE = /(price|cost|how much|stock|available|in stock|have.*stock|we (have|sell|stock|just got)|just arrived|back in stock|new arrival|do (you|u|ya) (have|sell)|what do (you|u|ya) (have|sell|sale|deal)|wetin (you|u) (get|dey)|deliver|order|pay|account|hour|open|close|discount|promo|location|address|size|colou?r|model|battery|ram|storage|\bgb\b|₦|NGN|\d[\d,]{3,})/i;

/** Buying intent in any spelling ("I want to buy a phone", "what do u sale",
 *  "what do you have"). A buyer asking the room is asking the shop — this
 *  must never die as background chatter. */
const BUY_RE = /(how much|price|cost|stock|available|do (you|u|ya) (have|sell)|what do (you|u|ya) (sell|sale|have|deal)|i (need|want)|looking for|want to buy|\bbuy\b)/i;

export function looksFactual(text: string, draft: string): boolean {
  return FACTUAL_RE.test(text) || FACTUAL_RE.test(draft);
}

export function looksLikeBuyer(text: string): boolean {
  return BUY_RE.test(text ?? "");
}

/**
 * Strict contract: speak must be boolean, action must be a valid (or mapped)
 * member, confidence a number, reason non-empty. Draft accepts the model's
 * favorite wrong key names (message/content/reply) — everything else must
 * match, or it returns null and the caller runs ONE repair retry.
 */
function parseLine(line: string): SocialDecision | null {
  try {
    const start = line.indexOf("{");
    const end = line.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const o = JSON.parse(line.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof o.speak !== "boolean") return null;
    const speak = o.speak;
    const actionRaw = String(o.action ?? "").toUpperCase();
    // Accept the model's most common alias; anything else unmapped is malformed.
    const mapped = actionRaw === "REPLY" ? "RESPOND" : actionRaw === "SILENT" || actionRaw === "SILENCE" ? "OBSERVE" : actionRaw;
    if (
      mapped !== "RESPOND" && mapped !== "INTERVENE" && mapped !== "WAIT" &&
      mapped !== "OBSERVE" && mapped !== "IGNORE"
    ) {
      return null;
    }
    const action: SocialAction = mapped;
    if (typeof o.confidence !== "number" || !(o.confidence >= 0) || !(o.confidence <= 1)) return null;
    const confidence = o.confidence;
    const draftRaw = [o.draft, o.message, o.content, o.reply, o.text].find((v) => typeof v === "string") as string | undefined;
    const draft = (draftRaw ?? "").slice(0, 400).trim();
    if (typeof o.reason !== "string" || !o.reason.trim()) return null;
    const reason = o.reason.trim().slice(0, 60);
    const toneRaw = String(o.tone ?? "short").toLowerCase();
    const tone: SocialDecision["tone"] =
      toneRaw === "warm" || toneRaw === "playful" || toneRaw === "firm" || toneRaw === "helpful" ? toneRaw : "short";
    const tagSender = o.tagSender === true && speak;
    const quote = o.quote === true && speak;
    // needsTools: explicit bool wins; otherwise infer factually (a spoken
    // factual answer without tools is a hallucination risk → force the loop).
    let needsTools = o.needsTools === true;
    // Hygiene: silent must carry no draft; spoken social must carry one.
    if (!speak) return { speak, action, confidence, draft: "", needsTools: false, tagSender: false, quote: false, tone, reason };
    if (!draft) return null; // spoken with nothing to say — malformed
    return { speak, action, confidence, draft, needsTools, tagSender, quote, tone, reason };
  } catch {
    return null;
  }
}

/** Deterministic fallback when the model is down: old participation rules, no tokens. */
async function fallback(input: DecisionInput): Promise<SocialDecision> {
  try {
    const { decideParticipation, maySpeak } = await import("./participation.js");
    const part = decideParticipation(
      {
        mentionedMe: input.mentionedMe,
        quotedMe: input.quotedMe,
        nameHit: input.nameHit,
        isDirectMessage: false,
        isOwner: input.isOwner,
        managed: input.mode !== "off",
        recentOurs: input.recentOurs,
        humanAnsweredJustBefore: input.humanAnsweredJustBefore,
        sameSenderBurst: input.sameSenderBurst,
      },
      {
        text: input.text,
        recent: input.recent.map((r) => r.text),
        aim: input.aim,
        rolesOn: input.rolesOn,
        addressedInHistory: input.recentOurs > 0 || input.quotedMe,
      },
    );
    const speak = maySpeak(part.action);
    // Close the old probe hole: the deterministic rules return OBSERVE
    // ("ambiguous-probe") for unaddressed buying signals, expecting an
    // aim-aware LLM probe that no longer exists in the single-pass engine.
    // A buyer must never die as background chatter — route them to the full
    // loop, which grounds facts and answers properly.
    if (!speak && looksLikeBuyer(input.text)) {
      return {
        speak: true,
        action: "RESPOND",
        confidence: 0.65,
        draft: "",
        needsTools: true,
        tagSender: input.mentionedMe || input.quotedMe,
        quote: input.quotedMe,
        tone: "helpful",
        reason: `fallback-ambiguous-buyer(${part.reason})`,
      };
    }
    return {
      speak,
      action: part.action,
      confidence: part.confidence,
      draft: speak ? "" : "",
      needsTools: speak, // fallback can't draft — route spoken through the tool loop
      tagSender: speak && (input.mentionedMe || input.quotedMe),
      quote: input.quotedMe,
      tone: "short",
      reason: `fallback-${part.reason}`,
    };
  } catch {
    // Fail silent for background, speak for summons — never mute a summons.
    const summoned = input.mentionedMe || input.quotedMe;
    return {
      speak: summoned, action: summoned ? "RESPOND" : "OBSERVE", confidence: 0.4,
      draft: "", needsTools: summoned, tagSender: false, quote: input.quotedMe,
      tone: "short", reason: "fallback-down",
    };
  }
}

/**
 * Run the single-pass decision. Always resolves (never throws): model failure
 * degrades to the deterministic fallback so a model blip never mutes/never
 * spams the group.
 */
const REPAIR_PROMPT =
  "Your last reply broke the required JSON schema. Return ONLY this exact JSON object with ALL 9 keys and no other text or key names: " +
  '{"speak":true|false,"action":"RESPOND|INTERVENE|WAIT|OBSERVE|IGNORE","confidence":0-1,"draft":"...","needsTools":true|false,"tagSender":true|false,"quote":true|false,"tone":"short|warm|playful|firm|helpful","reason":"<8 words"}';

async function askBrain(input: DecisionInput, extra?: string): Promise<string> {
  const res = await client.chat(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: buildUser(input) },
      ...(extra ? [{ role: "user" as const, content: extra }] : []),
    ],
    [],
      { timeoutMs: 15_000, maxTokens: 320, reasoningEffort: "medium" },
  );
  return (res.content ?? "").trim().split("\n")[0] ?? "";
}

export async function decideSocial(input: DecisionInput): Promise<SocialDecision> {
  const gate = preGate(input);
  if (gate) return gate;
  const debug = process.env.SOCIAL_DEBUG === "1";
  try {
    const line = await askBrain(input);
    // SOCIAL_DEBUG=1 dumps the raw verdict (input signals + model output) —
    // the fastest way to see why a message was silenced. Safe for logs: no
    // keys, just the classification exchange.
    if (debug) {
      console.log(`[social-brain:raw] signals=${JSON.stringify(buildUser(input)).slice(0, 500)}`);
      console.log(`[social-brain:raw] model=${(line ?? "").slice(0, 400)}`);
    }
    let parsed = parseLine(line ?? "");
    if (!parsed) {
      // One repair retry: the schema is strict and small models fumble key
      // names on the first pass. Costs one more cheap call, only on malformed.
      const line2 = await askBrain(input, REPAIR_PROMPT).catch(() => "");
      if (debug) console.log(`[social-brain:raw] repair=${(line2 ?? "").slice(0, 400)}`);
      parsed = parseLine(line2 ?? "");
      if (parsed) parsed = { ...parsed, reason: `repaired-${parsed.reason}` };
    }
    if (parsed) {
      // Factual answers must NEVER go out as vibes-only drafts — a stock
      // claim the loop never checked is a lie. Force the tool loop whenever
      // the question or the draft smells factual (deterministic, not trusted
      // to the model). Long drafts get the same treatment.
      if (
        parsed.speak && !parsed.needsTools &&
        (looksFactual(input.text, parsed.draft) ||
          parsed.draft.split(/\s+/).filter(Boolean).length > 60)
      ) {
        return { ...parsed, needsTools: true, reason: `ground-${parsed.reason}` };
      }
      // Caller bar still applies: below-threshold speech becomes OBSERVE unless
      // it's a direct summons, which always breaks through. A name-call
      // carrying a question or buying intent IS a summons ("@Wifi Number
      // what do u have" typed as plain text has no mention tag, but it is
      // unmistakably addressed). Quote-reply carries a +0.1 continuity bonus.
      const summoned =
        input.mentionedMe || input.quotedMe ||
        (input.nameHit && (/\?\s*$/.test(input.text.trim()) || looksLikeBuyer(input.text)));
      const bonus = input.quotedMe && !input.mentionedMe ? 0.1 : 0;
      if (parsed.speak && !summoned && parsed.confidence + bonus < input.threshold) {
        // Anti-numb presence nudge: a managed non-quiet room where we have
        // been silent for 4h+ and the model is close (within 0.12) still gets
        // ONE voice so the line never looks dead. Quiet mode is exempt.
        const silentHours = input.secsSinceLastOurs === null ? 999 : input.secsSinceLastOurs / 3600;
        if (input.mode !== "quiet" && silentHours >= 4 && parsed.confidence + 0.12 >= input.threshold) {
          return { ...parsed, reason: `presence-nudge-${parsed.reason}` };
        }
        return { ...parsed, speak: false, action: "OBSERVE", draft: "", needsTools: false, tagSender: false, reason: `below-bar-${parsed.reason}` };
      }
      return parsed;
    }
    return fallback(input);
  } catch {
    return fallback(input);
  }
}

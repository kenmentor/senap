import OpenAI from "openai";
import { toFile } from "openai/uploads";
import { downloadMediaMessage, type WAMessage } from "@whiskeysockets/baileys";
import { groqKeys } from "../assistant/ai-client.js";

// WhatsApp voice notes are tiny opus files; anything bigger is either very
// long or not a voice note at all — don't burn transcription budget on it.
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SECONDS = 300;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) senap-agent/1.0";

function timeoutAfter<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("transcription timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Groq Whisper transcription for a WhatsApp voice note. Returns trimmed
 * text, or null when anything fails (caller falls back to the "type am"
 * reply). Bytes are transient — transcribed then dropped, never stored.
 */
export async function transcribeVoiceNote(msg: WAMessage): Promise<string | null> {
  const audio = msg.message?.audioMessage ?? null;
  if (!audio) return null;
  const seconds = Number(audio.seconds ?? 0);
  if (seconds > MAX_SECONDS) return null;
  const keys = groqKeys();
  if (keys.length === 0) return null;
  try {
    const buf = (await timeoutAfter(
      downloadMediaMessage(msg, "buffer", {}),
      TRANSCRIBE_TIMEOUT_MS,
    )) as Buffer;
    if (!buf || buf.length === 0 || buf.length > MAX_BYTES) return null;
    const client = new OpenAI({
      apiKey: keys[0],
      baseURL: GROQ_BASE_URL,
      defaultHeaders: { "User-Agent": BROWSER_UA },
    });
    const file = await toFile(buf, "voice.ogg", { type: "audio/ogg" });
    const out = (await timeoutAfter(
      client.audio.transcriptions.create({
        file,
        model: "whisper-large-v3-turbo",
        response_format: "text",
      }),
      TRANSCRIBE_TIMEOUT_MS,
    )) as unknown;
    const text = (typeof out === "string" ? out : String((out as { text?: unknown })?.text ?? "")).trim();
    if (!text) return null;
    return text.slice(0, 2000);
  } catch (e) {
    console.warn(`[voice] transcription failed: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

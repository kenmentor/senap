import type makeWASocket from "@whiskeysockets/baileys";
import { prepareCustomerMessage } from "./message-skill.js";

type WASocket = ReturnType<typeof makeWASocket>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send with a VISIBLE typing indicator. The agent types fast, but the
 * customer must at least see "typing…" — otherwise replies feel robotic.
 * Delay scales lightly with length and is capped so it never feels slow.
 * Presence updates carry a 5s ceiling: a hung socket must never wedge the
 * per-chat send chain — the message send below still throws on real failure.
 */
export default async function sendWithTyping(
  socket: WASocket | null,
  remoteJid: string,
  text: string,
  mentions?: string[],
): Promise<void> {
  if (!socket) {
    throw new Error("Socket is not connected");
  }
  const clean = prepareCustomerMessage(text);
  // Fast typer: ~1.2s base + length, capped at 3.5s.
  const typingMs = Math.min(1200 + clean.length * 15 + Math.random() * 600, 3500);
  const withCeiling = <T>(p: Promise<T>, ms: number): Promise<T> => {
    let t!: ReturnType<typeof setTimeout>;
    const ceiling = new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error("Presence update timed out.")), ms);
    });
    return Promise.race([p, ceiling]).finally(() => clearTimeout(t));
  };
  try {
    await withCeiling(socket.sendPresenceUpdate("composing", remoteJid), 5000).catch(() => {});
    await sleep(typingMs);
  } catch {
    /* typing indicator is cosmetic — never block the send */
  }
  try {
    await withCeiling(socket.sendPresenceUpdate("paused", remoteJid), 5000).catch(() => {});
    await socket.sendMessage(
      remoteJid,
      mentions && mentions.length > 0 ? { text: clean, mentions } : { text: clean },
    );
    console.log("Message delivered");
  } catch (error) {
    console.error("Message failed:", error);
    throw error;
  }
}

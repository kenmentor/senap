import { PACKS, packById } from "./packs.js";
import type { SkillPack } from "./types.js";

export type { SkillPack } from "./types.js";

/**
 * Resolve the vertical skill pack for a line. Order:
 *  1. Explicit business.category (dashboard Settings → Business profile).
 *  2. Catalog inference: top product categories/names matched against each
 *     pack's keywords (read-only distinct scan, 1h cached). Keeps existing
 *     phone dealers on the phones pack without anyone touching settings.
 *  3. General retail. Honest default: never invents trade details.
 */

const packCache = new Map<string, { at: number; pack: SkillPack; source: string }>();
const PACK_TTL_MS = 60 * 60_000;

function matchPack(text: string): SkillPack | null {
  const t = (text ?? "").toLowerCase();
  if (!t.trim()) return null;
  // Specific packs first: general words like "shop"/"store" match almost
  // everything, so they must never shadow the niched packs.
  const ordered = [...Object.values(PACKS)].sort((a, b) =>
    a.id === "general" ? 1 : b.id === "general" ? -1 : 0,
  );
  for (const pack of ordered) {
    if (pack.match.some((m) => t.includes(m))) return pack;
  }
  return null;
}

export async function loadSkillPack(userId: string): Promise<{ pack: SkillPack; source: string }> {
  const key = (userId ?? "").trim();
  const hit = packCache.get(key);
  if (hit && Date.now() - hit.at < PACK_TTL_MS) return { pack: hit.pack, source: "cache" };
  try {
    const { loadBusiness } = await import("../agent-tools/store.js");
    const business = await loadBusiness(key).catch(() => null);
    const explicit = String((business as { category?: unknown } | null)?.category ?? "").trim().toLowerCase();
    if (explicit) {
      const pack = packById(explicit);
      packCache.set(key, { at: Date.now(), pack, source: "business.category" });
      return { pack, source: "business.category" };
    }
    // Catalog inference: read-only distinct scan, no writes.
    try {
      const mongoose = (await import("mongoose")).default;
      const { ensureMongo } = await import("../mongo.js");
      await ensureMongo();
      const { ownerIdForLine } = await import("../agent-tools/store.js");
      const owner = await ownerIdForLine(key).catch(() => null);
      if (owner && mongoose.connection.db) {
        const cats = (await mongoose.connection.db
          .collection("products")
          .distinct("category", { ownerId: owner } as never)
          .catch(() => [] as unknown[])) as unknown[];
        const names = (await mongoose.connection.db
          .collection("products")
          .distinct("name", { ownerId: owner } as never)
          .catch(() => [] as unknown[])) as unknown[];
        const hay = [...cats, ...names].map((v) => String(v ?? "")).join(" ");
        const inferred = matchPack(hay);
        if (inferred && inferred.id !== "general") {
          packCache.set(key, { at: Date.now(), pack: inferred, source: "catalog-inference" });
          console.log(`[skills] line ${key}: inferred "${inferred.id}" pack from catalog.`);
          return { pack: inferred, source: "catalog-inference" };
        }
      }
    } catch {
      /* inference is best-effort — general is always safe */
    }
  } catch {
    /* fall through to general */
  }
  const pack = PACKS.general;
  packCache.set(key, { at: Date.now(), pack, source: "default" });
  return { pack, source: "default" };
}

/**
 * Vertical skill packs: one shop, one voice. The core agent is deliberately
 * vertical-free (no phones, no Nala, no Computer Village) — everything that
 * smells like a specific trade lives in exactly one pack file, chosen per
 * business. Default is general retail; nothing invents trade details.
 */

export type SkillPackId = "general" | "phones" | "office" | "care";

export interface SkillPack {
  id: SkillPackId;
  /** Dashboard label. */
  label: string;
  /** Category keywords that auto-select this pack (lowercase match). */
  match: string[];
  /** Short system block injected verbatim into the seller prompt. */
  block: string;
}

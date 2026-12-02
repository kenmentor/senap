import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongoose";
import { LinkedAccount } from "@/lib/db/models/LinkedAccount";
import { agentBase, agentHeaders } from "@/lib/agent";
import { sessionUser, signedOut } from "@/lib/auth-helpers";

type AgentSession = { userId?: string; status?: string; connected?: boolean; me?: string | null };

/**
 * Aggregate agent sessions visible to this workspace: mine (linked here),
 * plus unclaimed ones (no LinkedAccount row anywhere — the "connected but
 * invisible" case) so the Link page can offer a one-tap Claim. Lines
 * claimed by OTHER workspaces are never listed.
 */
export async function GET() {
  const me = await sessionUser();
  if (!me) return signedOut();
  try {
    await dbConnect();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    const res = await fetch(`${agentBase()}/sessions`, { headers: agentHeaders(), signal: ctrl.signal }).finally(() =>
      clearTimeout(timer),
    );
    if (!res.ok) {
      return NextResponse.json({ error: "Agent unreachable — is it running?" }, { status: 502 });
    }
    const all = (await res.json().catch(() => [])) as AgentSession[];
    const rows = await LinkedAccount.find({
      $or: [
        { ownerId: me.id },
        { $or: [{ ownerId: "" }, { ownerId: { $exists: false } }] },
      ],
    })
      .select("engineId ownerId")
      .lean();
    const mine = new Set(
      rows.filter((r) => String(r.ownerId ?? "") === me.id).map((r) => String(r.engineId ?? "").trim().toLowerCase()),
    );
    const claimedElsewhere = new Set(
      rows.filter((r) => String(r.ownerId ?? "") !== "" && String(r.ownerId ?? "") !== me.id).map((r) => String(r.engineId ?? "").trim().toLowerCase()),
    );
    const visible = (Array.isArray(all) ? all : [])
      .filter((s) => {
        const id = String(s?.userId ?? "").trim().toLowerCase();
        if (!id || claimedElsewhere.has(id)) return false;
        return true;
      })
      .map((s) => {
        const id = String(s?.userId ?? "").trim();
        return {
          userId: id,
          status: s?.status ?? "unknown",
          connected: s?.connected === true,
          me: typeof s?.me === "string" ? s.me : null,
          claimed: mine.has(id.toLowerCase()),
        };
      });
    return NextResponse.json(visible);
  } catch {
    return NextResponse.json({ error: "Agent unreachable — is it running?" }, { status: 502 });
  }
}

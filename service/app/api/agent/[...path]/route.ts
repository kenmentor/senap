import { NextResponse } from "next/server";
import { agentBase, agentHeaders } from "@/lib/agent";
import { sessionUser, lineVisible } from "@/lib/auth-helpers";

/**
 * Server-side proxy to the WhatsApp agent. Browser pages must call the agent
 * through here (`/api/agent/...`) instead of hitting :3001 directly — the
 * AGENT_API_KEY stays secret on the server and every call carries it, so
 * nothing 401s silently and contacts/groups/QR actually load.
 *
 * Lock-in: every line-scoped path is checked against the signed-in owner's
 * linked lines. One owner can never touch another owner's session.
 */

const LINE_FREE = new Set(["recent", "tools", "stats"]);

async function forward(req: Request, path: string[]) {
  const url = new URL(req.url);
  const target = `${agentBase()}/${path.map(encodeURIComponent).join("/")}${url.search}`;
  const headers: Record<string, string> = { ...agentHeaders() };
  const init: RequestInit = { method: req.method, headers };
  if (req.method !== "GET" && req.method !== "HEAD") {
    const buf = await req.arrayBuffer().catch(() => null);
    if (buf && buf.byteLength > 0) {
      init.body = buf;
      const ct = req.headers.get("content-type");
      if (ct) headers["content-type"] = ct;
    }
  }
  // Slow paths: fresh Baileys dial + QR + pairing can take 45-90s on a cold
  // container. The default 20s abort turned every cold link into a 502 while
  // the agent was still dialling in the background.
  const joined = path.join("/").toLowerCase();
  const isSlow =
    joined.includes("start") || joined.includes("qr") || joined.includes("pairing-code");
  const timeoutMs = isSlow ? 95000 : 20000;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  init.signal = ctrl.signal;
  try {
    const res = await fetch(target, init);
    clearTimeout(t);
    const body = await res.arrayBuffer();
    return new Response(body, {
      status: res.status,
      headers: {
        "content-type": res.headers.get("content-type") ?? "application/json",
      },
    });
  } catch {
    clearTimeout(t);
    return NextResponse.json({ error: "Agent unreachable — is it running?" }, { status: 502 });
  }
}

async function allowed(path: string[]): Promise<"ok" | "signed-out" | "foreign"> {
  // Only line-scoped session paths, and only the caller's own lines.
  // (Aggregate endpoints like sessions/recent are served by /api/activity,
  // which scopes server-side — they stay unreachable from the browser.)
  if (path[0] !== "sessions" || !path[1] || LINE_FREE.has(path[1])) return "foreign";
  const me = await sessionUser();
  if (!me) return "signed-out";
  return (await lineVisible(me.id, path[1])) ? "ok" : "foreign";
}

function gate(path: string[]) {
  return (async () => {
    const verdict = await allowed(path);
    if (verdict === "ok") return null;
    return NextResponse.json(
      verdict === "signed-out"
        ? { error: "Session expired — sign in again.", code: "signed-out" }
        : { error: "That device name belongs to another account — pick a different name.", code: "foreign-line" },
      { status: verdict === "signed-out" ? 401 : 403 },
    );
  })();
}

export async function GET(req: Request, { params }: { params: { path: string[] } }) {
  return (await gate(params.path)) ?? forward(req, params.path);
}

export async function POST(req: Request, { params }: { params: { path: string[] } }) {
  return (await gate(params.path)) ?? forward(req, params.path);
}

export async function PUT(req: Request, { params }: { params: { path: string[] } }) {
  return (await gate(params.path)) ?? forward(req, params.path);
}

export async function DELETE(req: Request, { params }: { params: { path: string[] } }) {
  return (await gate(params.path)) ?? forward(req, params.path);
}

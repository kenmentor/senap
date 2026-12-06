"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Copy, Check, PlugZap, Unplug, Trash2, RefreshCw, QrCode, KeyRound, UserRound } from "lucide-react";
import ConfirmDialog from "@/components/ui/confirm-dialog";

type Account = { id: string; number: string; name: string; linkedAt: string; engineId?: string; unlinked?: boolean };
type EngineState = {
  status: string;
  connected: boolean;
  awaitingScan?: boolean;
  hasQr?: boolean;
  pairingCode?: string | null;
  lastError?: string | null;
  me?: string | null;
  waVersion?: string | null;
  reconnectFailures?: number;
  streak405?: number;
  decryptFailures?: number;
  lastDecryptFailAgeSec?: number | null;
  lastTouchAgeSec?: number;
};

const engineIdOf = (a: Account) => (a.engineId ?? a.number ?? "").trim();

function ageText(sec?: number): string {
  if (sec === undefined || sec === null) return "—";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function statusOf(a: Account | undefined, s: EngineState | undefined, serverUp: boolean): { word: string; color: string; pulse: boolean } {
  if (!a || a.unlinked) return { word: "Unlinked", color: "#8a949b", pulse: false };
  if (!serverUp) return { word: "Server offline — retrying", color: "#8a949b", pulse: true };
  if (!s) return { word: "Starting…", color: "#8a949b", pulse: true };
  if (s.awaitingScan) return { word: "Waiting for scan", color: "#e0a100", pulse: true };
  switch (s.status) {
    case "open":
      return { word: "Connected", color: "#00a884", pulse: false };
    case "qr":
    case "starting":
      return { word: "Waiting for scan", color: "#e0a100", pulse: true };
    case "logged_out":
      return { word: "Expired — tap Relink", color: "#e66a6a", pulse: false };
    default:
      return { word: "Offline — retrying", color: "#8a949b", pulse: true };
  }
}

function healthVerdict(s: EngineState | undefined): { title: string; body: string; tone: "ok" | "warn" | "bad" } {
  if (!s) return { title: "Waking up", body: "Waiting for the first status from the agent.", tone: "warn" };
  if (s.awaitingScan) return { title: "Waiting for first scan", body: "This line has never been linked. The QR on the Link page refreshes on its own — scan it (or use a pairing code) and this page turns green.", tone: "warn" };
  if (s.status === "open") {
    const dec = (s.decryptFailures ?? 0) > 0
      ? ` ${s.decryptFailures} message(s) arrived that couldn't be decrypted — if this climbs, check for a second agent copy running somewhere.`
      : "";
    return { title: "Healthy", body: `Connected and answering.${dec}`, tone: "ok" };
  }
  if (s.status === "logged_out") return { title: "Session expired", body: "WhatsApp logged this device out (this also happens if the phone itself is inactive for a long stretch, ~14 days). Relink on the Link page — no data is lost.", tone: "bad" };
  if ((s.streak405 ?? 0) >= 3) return { title: "Version wave", body: "WhatsApp is rejecting the client version on every dial. The agent backs itself off automatically; if this persists, the WA version pin needs a refresh.", tone: "bad" };
  return { title: "Reconnecting", body: s.lastError ? `Last word from WhatsApp: ${s.lastError}` : "The agent is redialling. Give the 60s reconciler two ticks.", tone: "warn" };
}

export default function LineDetailPage() {
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id ?? "");
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [state, setState] = useState<EngineState | undefined>(undefined);
  const [avatar, setAvatar] = useState<string | null>(null);
  const [serverUp, setServerUp] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState<{ kind: "unlink" | "delete" } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [aRes, sRes] = await Promise.all([
        fetch("/api/accounts"),
        fetch(`/api/agent/sessions/${encodeURIComponent(id)}`),
      ]);
      if (aRes.ok) {
        const list: Account[] = await aRes.json();
        setAccount(list.find((a) => engineIdOf(a) === id) ?? null);
      }
      if (sRes.ok) {
        setServerUp(true);
        setState(await sRes.json());
      } else if (sRes.status === 404) {
        setState(undefined);
      }
    } catch {
      setServerUp(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    pollRef.current = window.setInterval(() => void load(), 5000);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, [load]);

  useEffect(() => {
    fetch(`/api/line-avatar?line=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.url === "string" && d.url.startsWith("http")) setAvatar(d.url);
      })
      .catch(() => {});
  }, [id]);

  const refreshQr = async () => {
    setBusy("qr");
    try {
      const startRes = await fetch(`/api/agent/sessions/${encodeURIComponent(id)}/start?wait=0`, { method: "POST" });
      if (startRes.status === 401) {
        router.push("/signin?next=/dashboard/link");
        return;
      }
      const res = await fetch(`/api/agent/sessions/${encodeURIComponent(id)}/qr`);
      if (res.ok) {
        const data = await res.json();
        setQr(typeof data.qr === "string" ? data.qr : null);
      }
      await load();
    } finally {
      setBusy(null);
    }
  };

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      /* clipboard blocked */
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const doUnlink = async () => {
    setBusy("unlink");
    try {
      await fetch(`/api/agent/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" }).catch(() => {});
      const res = await fetch(`/api/accounts/${account?.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unlinked: true }) });
      if (res.ok) router.push("/dashboard/link");
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const doDelete = async () => {
    setBusy("delete");
    try {
      await fetch(`/api/agent/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
      const res = await fetch(`/api/accounts/${account?.id}`, { method: "DELETE" });
      if (res.ok) router.push("/dashboard/link");
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const st = statusOf(account ?? undefined, state, serverUp);
  const verdict = healthVerdict(state);
  const toneColor = verdict.tone === "ok" ? "#00a884" : verdict.tone === "bad" ? "#e66a6a" : "#e0a100";
  const row: React.CSSProperties = { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, padding: "9px 0" };
  const key: React.CSSProperties = { fontSize: 12.5, color: "#8a949b" };
  const val: React.CSSProperties = { fontSize: 13, color: "#e9edef", textAlign: "right", wordBreak: "break-word" };

  return (
    <div className="mx-auto w-full max-w-[560px]">
      <button onClick={() => router.back()} className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: "#8a949b" }}>
        <ArrowLeft size={15} /> Back
      </button>

      <div className="rounded-2xl p-4" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.025)" }}>
        <div className="flex items-center gap-3">
          <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full text-[15px] font-bold" style={{ background: "rgba(0,168,132,0.14)", color: "#00d19f", border: "1px solid rgba(0,168,132,0.4)" }}>
            {avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatar} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              (account?.number ?? id).replace(/\D/g, "").slice(-2) || "•"
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[16px] font-semibold" style={{ color: "#e9edef" }}>{account?.number ?? id}</span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[12px]" style={{ color: "#8a949b" }}>
              <span className={`h-1.5 w-1.5 rounded-full ${st.pulse ? "animate-pulse" : ""}`} style={{ background: st.color }} />
              {st.word}
            </span>
          </span>
        </div>
        <button onClick={copyId} title="Copy engine id" className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[12px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", color: "#8a949b" }}>
          <span className="truncate font-mono">{id}</span>
          {copied ? <Check size={14} style={{ color: "#00d19f" }} /> : <Copy size={14} />}
        </button>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Link href={`/dashboard/agent?account=${encodeURIComponent(id)}`} className="flex items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold" style={{ background: "rgba(0,168,132,0.14)", color: "#00d19f", border: "1px solid rgba(0,168,132,0.4)" }}>
            <UserRound size={14} /> Persona settings
          </Link>
          <Link href="/dashboard/link" className="flex items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "#aebac1" }}>
            {state?.status === "logged_out" ? <PlugZap size={14} /> : state?.status === "open" ? <QrCode size={14} /> : <KeyRound size={14} />}
            {state?.status === "logged_out" ? "Relink" : state?.status === "open" ? "Link page" : "Scan / code"}
          </Link>
        </div>
      </div>

      <div className="mt-3 rounded-2xl p-4" style={{ border: `1px solid ${toneColor}55`, background: `${toneColor}0d` }}>
        <p className="text-[13.5px] font-bold" style={{ color: toneColor }}>{verdict.title}</p>
        <p className="mt-1 text-[12.5px] leading-relaxed" style={{ color: "#cfd6db" }}>{verdict.body}</p>
      </div>

      <div className="mt-3 rounded-2xl px-4 py-2" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.025)" }}>
        <p className="pt-2 text-[12px] font-bold uppercase tracking-wide" style={{ color: "#636c73" }}>Live connection</p>
        <div style={row}><span style={key}>Status</span><span style={val}>{state ? `${state.status}${state.connected ? " · connected" : ""}` : "unknown"}</span></div>
        <div style={row}><span style={key}>WhatsApp Web version</span><span style={val} className="font-mono">{state?.waVersion ?? "—"}</span></div>
        <div style={row}><span style={key}>Last activity</span><span style={val}>{ageText(state?.lastTouchAgeSec)}</span></div>
        <div style={row}><span style={key}>Failed reconnects</span><span style={val}>{state?.reconnectFailures ?? 0}</span></div>
        <div style={row}><span style={key}>Version rejections (405)</span><span style={val}>{state?.streak405 ?? 0}</span></div>
        <div style={row}><span style={key}>Undecrypted messages (428)</span><span style={val}>{state?.decryptFailures ?? 0}{state?.lastDecryptFailAgeSec !== null && state?.lastDecryptFailAgeSec !== undefined ? ` · last ${ageText(state.lastDecryptFailAgeSec)}` : ""}</span></div>
        {state?.me ? <div style={row}><span style={key}>Linked as</span><span style={{ ...val, fontSize: 11.5 }} className="font-mono">{state.me}</span></div> : null}
        {state?.lastError ? <div style={row}><span style={key}>Last error</span><span style={{ ...val, color: "#e8b45b" }}>{state.lastError}</span></div> : null}
        <div className="flex gap-2 pb-2 pt-1">
          <button onClick={refreshQr} disabled={busy !== null} className="flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-[12.5px] font-semibold transition disabled:opacity-50" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "#aebac1" }}>
            <RefreshCw size={14} className={busy === "qr" ? "animate-spin" : ""} /> {busy === "qr" ? "Refreshing…" : "Refresh status / QR"}
          </button>
        </div>
        {qr && (
          <div className="flex flex-col items-center pb-3">
            <p className="mb-2 text-[12px]" style={{ color: "#8a949b" }}>Scan with WhatsApp → Settings → Linked devices</p>
            <div className="rounded-2xl bg-white p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qr)}`} alt="Pairing QR" width={200} height={200} />
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 rounded-2xl px-4 py-2" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.025)" }}>
        <p className="pt-2 text-[12px] font-bold uppercase tracking-wide" style={{ color: "#636c73" }}>Line details</p>
        <div style={row}><span style={key}>Number</span><span style={val}>{account?.number ?? "—"}</span></div>
        <div style={row}><span style={key}>Name</span><span style={val}>{account?.name ?? "—"}</span></div>
        <div style={row}><span style={key}>Linked</span><span style={val}>{account?.linkedAt ?? "—"}</span></div>
        <div style={row}><span style={key}>Workspace id</span><span style={val} className="font-mono">{account?.id ? String(account.id).slice(-8) : "—"}</span></div>
      </div>

      <div className="mt-3 rounded-2xl p-4" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.025)" }}>
        <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: "#636c73" }}>Session & expiry</p>
        <p className="mt-2 text-[12.5px] leading-relaxed" style={{ color: "#aebac1" }}>
          A linked line stays connected indefinitely — there is no countdown on our side. WhatsApp itself may log a device
          out after long phone inactivity (roughly 14 days with the phone offline), which shows here as <b>Expired</b>.
          Relinking takes a minute and nothing is lost: chats, persona and memory live on.
        </p>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 pb-6">
        <button onClick={() => setPending({ kind: "unlink" })} disabled={busy !== null || !account} className="flex items-center justify-center gap-2 rounded-xl py-2.5 text-[12.5px] font-medium transition disabled:opacity-50" style={{ color: "#aebac1", border: "1px solid rgba(255,255,255,0.12)" }}>
          <Unplug size={14} /> Unlink
        </button>
        <button onClick={() => setPending({ kind: "delete" })} disabled={busy !== null || !account} className="flex items-center justify-center gap-2 rounded-xl py-2.5 text-[12.5px] font-medium transition disabled:opacity-50" style={{ color: "#e66a6a", border: "1px solid rgba(230,106,106,0.3)" }}>
          <Trash2 size={14} /> Delete
        </button>
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === "delete" ? `Delete ${account?.number}?` : "Unlink this number?"}
        description={pending?.kind === "delete" ? "This stops the line and removes it. Linking again needs a fresh scan." : "The line stops answering. Relink any time — no re-scan needed."}
        confirmLabel={pending?.kind === "delete" ? "Delete" : "Unlink"}
        danger={pending?.kind === "delete"}
        icon={pending?.kind === "delete" ? Trash2 : Unplug}
        busy={busy !== null}
        onCancel={() => (busy === null ? setPending(null) : undefined)}
        onConfirm={() => {
          if (!pending || busy !== null) return;
          if (pending.kind === "delete") void doDelete();
          else void doUnlink();
        }}
      />
    </div>
  );
}

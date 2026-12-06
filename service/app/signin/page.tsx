"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import ChatWallpaper from "@/components/story/ChatWallpaper";
import {
  firebaseConfigured,
  missingFirebaseKeys,
  beginGoogleSignIn,
  awaitRedirectResult,
  subscribeGoogleUser,
  authErrorCode,
  clearRedirectState,
} from "@/lib/firebase-client";

function GoogleMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.1h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.6 2.8c2.2-2 3.8-5 3.8-8.5z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.8-2.9c-1 .7-2.4 1.2-4.1 1.2-3.1 0-5.8-2.1-6.8-5l-3.6 2.8C3.5 21.3 7.5 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4L1.6 6.9C.6 8.6 0 10.2 0 12s.6 3.4 1.6 4.9l3.6-2.5z"
      />
      <path
        fill="#EA4335"
        d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.5 0 3.5 2.7 1.6 6.9l3.6 2.8c1-2.9 3.7-5 6.8-5z"
      />
    </svg>
  );
}

function SigninForm() {
  const search = useSearchParams();
  const next = search.get("next");
  const dest = next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  const [missingKeys, setMissingKeys] = useState<string[]>([]);
  const [serverIssue, setServerIssue] = useState<null | "missing" | "invalid">(null);
  const [serverDetail, setServerDetail] = useState<string | null>(null);
  const [serverMeta, setServerMeta] = useState<{
    serverProject: string | null;
    clientProject: string | null;
    envLen: number | null;
  }>({ serverProject: null, clientProject: null, envLen: null });
  // True when Google already signed this browser in but the app session never
  // stuck (bounced back here with ?next=). That combination used to fail
  // silently — now it gets a plain-English explanation instead.
  const [bounced, setBounced] = useState(false);
  // True while we wait for a Google redirect to resolve after it sent us back.
  const [returning, setReturning] = useState(false);
  // True when the auto path hit a wall (popup blocked / redirect died) — the
  // error block below turns into explicit recovery buttons instead of advice.
  const [deadEnd, setDeadEnd] = useState(false);
  const [stage, setStage] = useState<"idle" | "redirecting" | "completing">("idle");
  const [error, setError] = useState<string | null>(null);
  const redirectTimer = useRef<number | null>(null);
  // Single flight: popup path and observer path must never exchange twice.
  const busyRef = useRef(false);

  // Safety net: if Google neither opens nor returns within 12s, hand the
  // button back with a plain message instead of hanging on a spinner.
  // Skipped while the window is blurred — that means the popup is open and
  // the user is busy in it, not that anything is blocked.
  useEffect(() => {
    if (stage !== "redirecting") return;
      redirectTimer.current = window.setTimeout(() => {
        setStage((s) => {
          if (s === "redirecting") {
            if (typeof document !== "undefined" && !document.hasFocus()) return s;
            setDeadEnd(true);
            setError("Google didn't open — pick a way in below.");
          }
          return s === "redirecting" ? "idle" : s;
        });
      }, 12000);
    return () => {
      if (redirectTimer.current !== null) {
        window.clearTimeout(redirectTimer.current);
        redirectTimer.current = null;
      }
    };
  }, [stage]);

  useEffect(() => {
    setMissingKeys(missingFirebaseKeys());
    // Firebase email-action links (apiKey + oobCode: verification, reset,
    // email-link sign-in) sometimes land here from an old inbox tab or a
    // restored session. This app signs in with Google only, so scrub the
    // dead params (keeping ?next=) and let the button work — a stuck error
    // here reads as "sign-in is broken" when it isn't.
    const params = new URLSearchParams(window.location.search);
    const isEmailAction =
      params.has("oobCode") || (params.has("mode") && params.has("apiKey"));
    if (isEmailAction) {
      try {
        const keep = new URLSearchParams();
        const nextParam = search.get("next");
        if (nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")) {
          keep.set("next", nextParam);
        }
        const clean = `${window.location.pathname}${keep.toString() ? `?${keep.toString()}` : ""}`;
        window.history.replaceState(null, "", clean);
        window.sessionStorage.removeItem("senap-redirect-pending");
      } catch {
        /* ignore */
      }
      setError(
        "That tab held an old email link, so it was cleared — tap “Sign in with Google” below to continue.",
      );
    }
    // Did we just come back from a Google redirect? If so, something must
    // resolve within seconds (redirect result or observer) — otherwise the
    // redirect died silently, and we say so instead of "refreshing".
    let giveUpTimer: number | null = null;
    try {
      if (!isEmailAction && window.sessionStorage.getItem("senap-redirect-pending")) {
        window.sessionStorage.removeItem("senap-redirect-pending");
        setReturning(true);
        setError(null); // stale popup-blocked error must not linger into the retry
        setDeadEnd(false);
        giveUpTimer = window.setTimeout(() => {
          setReturning(false);
          setDeadEnd(true);
          setError(
            "Google sent you back but sign-in didn't complete in this browser. Pick a way in below — the pop-up window usually works where the redirect dies.",
          );
        }, 15000);
      }
    } catch {
      /* private mode — skip the diagnosis hint */
    }
    const clearGiveUp = () => {
      if (giveUpTimer !== null) {
        window.clearTimeout(giveUpTimer);
        giveUpTimer = null;
      }
    };
    fetch("/api/auth/firebase")
      .then((r) => r.json())
      .then((d) => {
        if (d.configured === true) {
          setServerIssue(null);
          setServerDetail(null);
          setServerMeta({
            serverProject: typeof d.serverProject === "string" ? d.serverProject : null,
            clientProject: typeof d.clientProject === "string" ? d.clientProject : null,
            envLen: typeof d.envLen === "number" ? d.envLen : null,
          });
        } else if (d.reason === "invalid" || d.reason === "missing") {
          setServerIssue(d.reason);
          // detail/hint are sanitized server-side (no key material).
          const bits = [d.detail, d.hint].filter(
            (x): x is string => typeof x === "string" && x.length > 0,
          );
          setServerDetail(bits.length > 0 ? bits.join(": ") : null);
          setServerMeta({
            serverProject: typeof d.serverProject === "string" ? d.serverProject : null,
            clientProject: typeof d.clientProject === "string" ? d.clientProject : null,
            envLen: typeof d.envLen === "number" ? d.envLen : null,
          });
        } else {
          setServerIssue(null);
          setServerDetail(null);
        }
      })
      .catch(() => setServerIssue(null));
    // 1) Redirect errors surface here (account-exists, unauthorized domain…).
    awaitRedirectResult()
      .then((r) => {
        if (r) {
          clearGiveUp();
          setReturning(false);
          void finish(r.idToken, r.next);
        }
      })
      .catch((e) => {
        clearGiveUp();
        setReturning(false);
        const code = authErrorCode(e);
        const base = e instanceof Error ? e.message : "Google sign-in failed — try again.";
        setError(code ? `${base} (${code})` : base);
      });
    // 2) Observer catches the user even when the redirect handshake yields
    // null (localhost quirk, partitioned storage) — and forwards anyone
    // already signed in straight to the app.
    const unsub = subscribeGoogleUser((user) => {
      clearGiveUp();
      setReturning(false);
      setError(null); // a fresh exchange is starting; old errors must not linger
      // Google session exists. If we arrived here with ?next=, a previous
      // login bounced: Google is fine, the app session didn't stick.
      if (search.get("next")) setBounced(true);
      user
        .getIdToken()
        .then((t) => {
          let to = dest;
          try {
            const raw = window.sessionStorage.getItem("senap-next");
            if (raw && raw.startsWith("/") && !raw.startsWith("//")) to = raw;
          } catch {
            /* ignore */
          }
          void finish(t, to);
        })
        .catch(() => {
          /* token unreadable — stay on sign in */
        });
    });
    return () => {
      clearGiveUp();
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = async (idToken: string, to: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setStage("completing");
    try {
      const res = await fetch("/api/auth/firebase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      // Full-page navigation (not router.push): it carries the fresh session
      // cookie through the middleware check and resets all in-memory guards.
      // A client-side push could bounce back here with the button permanently
      // dead (busyRef stuck) and zero feedback — that failure mode is gone.
      busyRef.current = false;
      setStage("idle");
      setBounced(false);
      window.location.assign(to);
    } catch (e) {
      busyRef.current = false;
      setStage("idle");
      setBounced(false);
      const code = authErrorCode(e);
      const base = e instanceof Error ? e.message : "Something went wrong.";
      setError(code ? `${base} (${code})` : base);
    }
  };

  const go = async () => {
    if (busyRef.current) return;
    if (!firebaseConfigured()) {
      setError("Google sign-in isn't set up yet.");
      return;
    }
    setError(null);
    setBounced(false);
    setDeadEnd(false);
    setStage("redirecting");
    try {
      const started = await beginGoogleSignIn(dest);
      if ("idToken" in started) {
        // Popup path resolves right here — single-flight guarded like the rest.
        await finish(started.idToken, started.next);
        return;
      }
      // Redirect path: the page navigates away. If we're still here the
      // redirect was blocked — offer the explicit ways in, not a dead end.
      setStage("idle");
      setDeadEnd(true);
      setError("The Google window was blocked — pick a way in below.");
    } catch (e) {
      setStage("idle");
      const code = authErrorCode(e);
      const base = e instanceof Error ? e.message : "Google sign-in failed — try again.";
      setError(code ? `${base} (${code})` : base);
    }
  };

  // Recovery path 1 — pop-up window only (no silent redirect fallback, so a
  // blocked pop-up says so immediately instead of looping into the void).
  // A pop-up opened from this tap works even where redirects die from
  // blocked third-party storage, which is the usual desktop failure.
  const goPopup = async () => {
    if (busyRef.current) return;
    if (!firebaseConfigured()) {
      setError("Google sign-in isn't set up yet.");
      return;
    }
    setError(null);
    setBounced(false);
    setStage("redirecting");
    try {
      const started = await beginGoogleSignIn(dest, { mode: "popup-only" });
      if ("idToken" in started) {
        setDeadEnd(false);
        await finish(started.idToken, started.next);
      }
    } catch (e) {
      setStage("idle");
      const code = authErrorCode(e);
      const base = e instanceof Error ? e.message : "Google sign-in failed — try again.";
      setError(code ? `${base} (${code})` : base);
    }
  };

  // Recovery path 2 — a fresh redirect with a clean handshake (stale pending
  // flags from the dead attempt are cleared first so the diagnosis is honest).
  const goRedirect = async () => {
    if (busyRef.current) return;
    if (!firebaseConfigured()) {
      setError("Google sign-in isn't set up yet.");
      return;
    }
    clearRedirectState();
    setError(null);
    setBounced(false);
    setDeadEnd(false);
    setStage("redirecting");
    try {
      await beginGoogleSignIn(dest, { mode: "redirect-only" });
      // The page navigates away from here. Still here = blocked.
      setStage("idle");
      setDeadEnd(true);
      setError("The redirect didn't leave this page — allow redirects for this site, or use the pop-up button.");
    } catch (e) {
      setStage("idle");
      const code = authErrorCode(e);
      const base = e instanceof Error ? e.message : "Google sign-in failed — try again.";
      setError(code ? `${base} (${code})` : base);
    }
  };

  return (
    <div className="w-full max-w-[400px] rounded-3xl p-7 sm:p-8" style={{ background: "rgba(17,26,33,0.85)", border: "1px solid rgba(255,255,255,0.1)", backdropFilter: "blur(18px)" }}>
      <Link href="/" className="flex items-center gap-3" aria-label="Senap home">
        <span
          className="flex h-10 w-10 items-center justify-center rounded-xl text-[19px] font-extrabold"
          style={{ background: "#00a884", color: "#04241d" }}
          aria-hidden
        >
          S
        </span>
        <span className="font-display block text-[19px] font-bold leading-tight" style={{ color: "#e9edef" }}>Senap</span>
      </Link>

      <h1 className="font-display mt-6 text-[26px] font-bold" style={{ color: "#e9edef" }}>Sign in</h1>
      <p className="mt-1 text-[13.5px]" style={{ color: "#8a949b" }}>Continue with your Google account.</p>

      {missingKeys.length > 0 && (
        <p className="mt-3 rounded-xl p-3 text-[12px]" style={{ background: "rgba(232,180,91,0.08)", color: "#e8b45b", border: "1px solid rgba(232,180,91,0.3)" }}>
          Google sign-in is unavailable — missing client key{missingKeys.length > 1 ? "s" : ""}: {missingKeys.join(", ")}.
          Set {missingKeys.length > 1 ? "them" : "it"} in .env.local (local) or the dashboard env vars (hosted), then restart/redeploy.
        </p>
      )}

      {missingKeys.length === 0 && serverIssue === "missing" && (
        <p className="mt-3 rounded-xl p-3 text-[12px]" style={{ background: "rgba(232,180,91,0.08)", color: "#e8b45b", border: "1px solid rgba(232,180,91,0.3)" }}>
          Client keys are fine — FIREBASE_SERVICE_ACCOUNT is empty on the server. Add it where the app runs, then restart
          (local) or redeploy (hosted).
        </p>
      )}

      {missingKeys.length === 0 && serverIssue === "invalid" && (
        <div className="mt-3 rounded-xl p-3 text-[12px]" style={{ background: "rgba(232,180,91,0.08)", color: "#e8b45b", border: "1px solid rgba(232,180,91,0.3)" }}>
          {/require\(\) of ES Module|jose|jwks-rsa/i.test(serverDetail ?? "") ? (
            <>
              <p>Client keys are fine — the server crashed loading auth libraries (jose / jwks-rsa), not your key.</p>
              {serverDetail && <p className="mt-1 opacity-90">Cause: {serverDetail}</p>}
              <p className="mt-1">
                Fix: the compatible library pin is pushed — redeploy the dashboard (pick up the lockfile change),
                ideally with Node 22.
              </p>
            </>
          ) : (
            <>
              <p>Client keys are fine — FIREBASE_SERVICE_ACCOUNT is present but invalid.</p>
              {serverDetail && <p className="mt-1 opacity-90">Cause: {serverDetail}</p>}
              <p className="mt-1 opacity-90">
                Key: FIREBASE_SERVICE_ACCOUNT
                {typeof serverMeta.envLen === "number" ? ` (length ${serverMeta.envLen})` : ""}
                {serverMeta.serverProject ? ` · project “${serverMeta.serverProject}”` : ""}
                {serverMeta.clientProject ? ` · app uses “${serverMeta.clientProject}”` : ""}
                {serverMeta.serverProject &&
                serverMeta.clientProject &&
                serverMeta.serverProject !== serverMeta.clientProject
                  ? " — these two projects don't match"
                  : ""}
                .
              </p>
              <p className="mt-1">Re-paste the full one-line service-account JSON, then restart or redeploy.</p>
            </>
          )}
        </div>
      )}

      {bounced && !error && (
        <p className="mt-3 rounded-xl p-3 text-[12px]" style={{ background: "rgba(232,180,91,0.08)", color: "#e8b45b", border: "1px solid rgba(232,180,91,0.3)" }}>
          Google signed you in, but the app session didn&apos;t stick, so you landed back here. This is almost always
          the server database: allow Vercel in Atlas Network Access and confirm MONGODB_URI is set for Production,
          then try again.
        </p>
      )}

      {returning && !error && stage === "idle" && (
        <p className="mt-3 flex items-center gap-2 rounded-xl p-3 text-[12px]" style={{ background: "rgba(255,255,255,0.06)", color: "#e9edef", border: "1px solid rgba(255,255,255,0.12)" }}>
          <Loader2 size={14} className="animate-spin" /> Completing Google sign-in…
        </p>
      )}

      {error && (
        <div className="mt-4 rounded-xl p-3 text-[13px]" style={{ background: "rgba(230,106,106,0.1)", color: "#e66a6a", border: "1px solid rgba(230,106,106,0.35)" }}>
          <p>{error}</p>
          {deadEnd && stage === "idle" && (
            <div className="mt-3 grid gap-2">
              <button
                onClick={goPopup}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl text-[14px] font-bold transition active:scale-[0.99]"
                style={{ background: "#ffffff", color: "#1f1f1f" }}
              >
                <GoogleMark size={18} /> Open Google in a pop-up
              </button>
              <button
                onClick={goRedirect}
                className="flex min-h-[44px] w-full items-center justify-center rounded-xl text-[13px] font-semibold transition active:bg-white/10"
                style={{ border: "1px solid rgba(255,255,255,0.18)", color: "#e9edef" }}
              >
                Retry the redirect instead
              </button>
              <p className="text-center text-[11px] leading-relaxed" style={{ color: "#8a949b" }}>
                Still stuck? Allow popups for this site and turn off strict tracking prevention (or Shields) — desktop blockers are the usual cause.
              </p>
            </div>
          )}
        </div>
      )}

      <button
        onClick={go}
        disabled={stage !== "idle"}
        className="mt-5 flex min-h-[52px] w-full items-center justify-center gap-3 rounded-xl text-[15px] font-semibold transition active:scale-[0.99] disabled:opacity-70"
        style={{ background: "#ffffff", color: "#1f1f1f" }}
      >
        {stage === "idle" ? (
          <>
            <GoogleMark size={20} /> <span>Sign in with Google</span>
          </>
        ) : (
          <>
            <Loader2 size={18} className="animate-spin" /> {stage === "completing" ? "Signing you in…" : "Opening Google…"}
          </>
        )}
      </button>
      <p className="mt-4 text-center text-[11.5px] leading-relaxed" style={{ color: "#636c73" }}>
        New here? Signing in creates your workspace automatically.
      </p>
    </div>
  );
}

export default function SigninPage() {
  return (
    <main className="dark relative flex min-h-screen items-center justify-center p-4" style={{ background: "#000000", color: "#e9edef" }}>
      <div className="pointer-events-none fixed inset-0 z-0" style={{ background: "#000000" }}>
        <ChatWallpaper opacity={0.38} image="/bg-chat-tile-dark.png" />
        <div className="pointer-events-none absolute inset-0" style={{ background: "rgba(0,0,0,0.76)" }} />
      </div>
      <div className="relative z-10 flex w-full justify-center">
        <Suspense>
          <SigninForm />
        </Suspense>
      </div>
    </main>
  );
}

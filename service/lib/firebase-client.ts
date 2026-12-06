"use client";

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  browserLocalPersistence,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  type Auth,
  type User,
} from "firebase/auth";

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let persistenceSet = false;

/** True only when the Firebase web config is present. */
export function firebaseConfigured(): boolean {
  return missingFirebaseKeys().length === 0;
}

/** Exact env-var names of whichever public Firebase keys are absent (for setup hints). */
export function missingFirebaseKeys(): string[] {
  const missing: string[] = [];
  if (!process.env.NEXT_PUBLIC_FIREBASE_API_KEY) missing.push("NEXT_PUBLIC_FIREBASE_API_KEY");
  if (!process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN) missing.push("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN");
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) missing.push("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
  if (!process.env.NEXT_PUBLIC_FIREBASE_APP_ID) missing.push("NEXT_PUBLIC_FIREBASE_APP_ID");
  return missing;
}

function getClientAuth(): Auth | null {
  if (typeof window === "undefined" || !firebaseConfigured()) return null;
  if (!app) {
    const apps = getApps();
    app =
      apps[0] ??
      initializeApp({
        apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
        projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
      });
  }
  auth ??= getAuth(app);
  // Pin local persistence up front: the redirect handshake + the observer
  // both depend on it, and some desktop setups (strict tracking prevention)
  // would otherwise drop the session between Google and the return trip.
  if (!persistenceSet) {
    persistenceSet = true;
    setPersistence(auth, browserLocalPersistence).catch(() => {
      persistenceSet = false;
    });
  }
  return auth;
}

const NEXT_KEY = "senap-next";

function validNext(raw: string | null): string {
  if (raw && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  return "/dashboard";
}

function loadNext(fallback: string): string {
  try {
    return validNext(window.sessionStorage.getItem(NEXT_KEY) ?? fallback);
  } catch {
    return validNext(fallback);
  }
}

export type GoogleStart = { idToken: string; next: string } | { redirected: true };

export type GoogleStartMode = "auto" | "popup-only" | "redirect-only";

/**
 * Popup first on every platform (redirect dies silently in partitioned mobile
 * browsers when hosted off Firebase Hosting). Redirect stays as the fallback
 * for environments where popups are blocked — and as an explicit choice on
 * the recovery buttons, where a blind auto-fallback would just loop failure.
 */
export async function beginGoogleSignIn(next: string, opts?: { mode?: GoogleStartMode }): Promise<GoogleStart> {
  const mode = opts?.mode ?? "auto";
  const a = getClientAuth();
  if (!a) throw new Error("Google sign-in isn't set up yet.");
  try {
    window.sessionStorage.setItem(NEXT_KEY, next);
  } catch {
    /* private mode — falls back to /dashboard */
  }
  // Stale pending flags from a dead attempt make the return-trip diagnosis
  // lie on the next try — a fresh attempt starts with a clean slate.
  const clearRedirectFlag = () => {
    try {
      window.sessionStorage.removeItem("senap-redirect-pending");
    } catch {
      /* ignore */
    }
  };
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const markRedirect = () => {
    try {
      window.sessionStorage.setItem("senap-redirect-pending", String(Date.now()));
    } catch {
      /* private mode — diagnosis hint just won't show */
    }
  };
  if (mode === "redirect-only") {
    clearRedirectFlag();
    markRedirect();
    await signInWithRedirect(a, provider);
    return { redirected: true };
  }
  try {
    const cred = await signInWithPopup(a, provider);
    return { idToken: await cred.user.getIdToken(), next: loadNext(next) };
  } catch (e) {
    const code = codeOf(e);
    if (mode === "popup-only") throw new Error(friendlyAuthError(e));
    if (
      code.includes("auth/popup-blocked") ||
      code.includes("auth/operation-not-supported-in-this-environment")
    ) {
      clearRedirectFlag();
      markRedirect();
      await signInWithRedirect(a, provider);
      return { redirected: true };
    }
    throw new Error(friendlyAuthError(e));
  }
}

/** Forget a dead redirect handshake (stale pending flag included). */
export function clearRedirectState(): void {
  try {
    window.sessionStorage.removeItem("senap-redirect-pending");
  } catch {
    /* ignore */
  }
}

/**
 * One-shot redirect result. Returns null when this load isn't a redirect
 * callback — including the documented localhost case where the handshake
 * yields nothing. Throws a readable error for real failures.
 */
export async function awaitRedirectResult(): Promise<{ idToken: string; next: string } | null> {
  const a = getClientAuth();
  if (!a || typeof window === "undefined") return null;
  try {
    const result = await getRedirectResult(a);
    if (!result) return null;
    return { idToken: await result.user.getIdToken(), next: loadNext("/dashboard") };
  } catch (e) {
    throw new Error(friendlyAuthError(e));
  }
}

/** Observer fallback: fires with the user even when the redirect handshake yields null. */
export function subscribeGoogleUser(cb: (user: User) => void): () => void {
  const a = getClientAuth();
  if (!a) return () => {};
  return onAuthStateChanged(a, (user) => {
    if (user) cb(user);
  });
}

/**
 * Sign out everywhere: drops the Firebase Google session (plus stored
 * next-link/email leftovers) so the next visit can't silently re-authenticate
 * behind the user's back. Never throws — call it alongside the API signout.
 */
export async function firebaseSignOut(): Promise<void> {
  try {
    const a = getClientAuth();
    if (a) {
      const { signOut } = await import("firebase/auth");
      await signOut(a);
    }
  } catch {
    /* best effort */
  }
  try {
    window.localStorage.removeItem(NEXT_KEY);
    window.localStorage.removeItem("senap-email-draft");
  } catch {
    /* ignore */
  }
}

function codeOf(e: unknown): string {
  return typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
}

/** Raw Firebase error code (e.g. auth/unauthorized-domain) for precise reports. */
export function authErrorCode(e: unknown): string {
  return codeOf(e);
}

function friendlyAuthError(e: unknown): string {
  const code = codeOf(e);
  if (code.includes("auth/unauthorized-domain"))
    return "This domain isn't allowed for sign-in yet — contact support.";
  if (code.includes("auth/network-request-failed"))
    return "No connection — check your internet and retry.";
  if (code.includes("auth/account-exists-with-different-credential"))
    return "That Google account is linked another way — contact support.";
  if (code.includes("auth/user-disabled")) return "This account is disabled.";
  if (code.includes("auth/popup-blocked")) return "The Google window was blocked — allow popups for this site, then use the pop-up button below.";
  if (code.includes("auth/popup-closed-by-user")) return "Sign-in was closed before finishing — try again.";
  if (code.includes("auth/cancelled-popup-request")) return "Sign-in was interrupted — try again.";
  if (e instanceof Error && e.message) return e.message;
  return "Google sign-in failed — try again.";
}

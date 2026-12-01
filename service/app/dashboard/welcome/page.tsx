"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Loader2, QrCode, ShoppingBag, Sparkles, Store } from "lucide-react";

const CATEGORIES = ["Phones & Gadgets", "Fashion", "Food & Drinks", "Beauty", "Electronics", "General store"];
const TONES = [
  { id: "naija", label: "Friendly Naija", desc: "Warm, sharp, simple English. Like a good market seller." },
  { id: "simple", label: "Simple & short", desc: "Plain words, one question at a time. No fluff." },
  { id: "formal", label: "Formal", desc: "Polite, clean English. For premium customers." },
] as const;
const APPROACHES = [
  { id: "guide", label: "Guide me", desc: "Discovers my need, narrows to 2 options, closes gently." },
  { id: "closer", label: "Close fast", desc: "Confirms need quickly, recommends, moves to delivery." },
] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const STEPS = ["Your shop", "Voice", "Reach", "Hours", "Ready"] as const;

const cardStyle = {
  background: "rgba(0,0,0,0.45)",
  border: "1px solid rgba(255,255,255,0.08)",
  backdropFilter: "blur(12px)",
  WebkitBackdropFilter: "blur(12px)",
} as const;
const cardActiveStyle = {
  background: "rgba(0,168,132,0.12)",
  border: "1px solid rgba(0,168,132,0.5)",
  backdropFilter: "blur(12px)",
  WebkitBackdropFilter: "blur(12px)",
} as const;

export default function WelcomePage() {
  const [step, setStep] = useState(0);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ storeSlug: string; ai: boolean } | null>(null);

  const [businessName, setBusinessName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [phone, setPhone] = useState("");
  const [category, setCategory] = useState("Phones & Gadgets");
  const [tone, setTone] = useState<string>("naija");
  const [approach, setApproach] = useState<string>("guide");
  const [postStatus, setPostStatus] = useState(true);
  const [replyDM, setReplyDM] = useState(true);
  const [replyGroups, setReplyGroups] = useState(false);
  const [promos, setPromos] = useState(true);
  const [days, setDays] = useState<string[]>(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  const [open, setOpen] = useState("08:00");
  const [close, setClose] = useState("21:00");

  const nameOk = businessName.trim().length > 0;

  const next = () => {
    if (step === 0 && !nameOk) {
      setTried(true);
      return;
    }
    setTried(false);
    setStep(Math.min(4, step + 1));
  };

  const toggleDay = (d: string) =>
    setDays((v) => (v.includes(d) ? v.filter((x) => x !== d) : [...v, d]));

  const finish = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessName, ownerName, phone, category, tone, approach, postStatus, replyDM, replyGroups, promos, days, open, close }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not finish setup.");
      setDone({ storeSlug: data.storeSlug || "shop", ai: data.ai === true });
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not finish setup.");
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <div className="mx-auto w-full max-w-[560px]">
        <div className="rounded-3xl p-6 text-center sm:p-8" style={{ background: "rgba(0,168,132,0.07)", border: "1px solid rgba(0,168,132,0.4)" }}>
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "#00a884", color: "#04241d" }}>
            <Check size={26} strokeWidth={3} />
          </span>
          <h1 className="font-display mt-4 text-[22px] font-bold" style={{ color: "#fff" }}>
            {businessName.trim()} is ready
          </h1>
          <p className="mx-auto mt-2 max-w-[380px] text-[13.5px] leading-relaxed" style={{ color: "#aebac1" }}>
            Your shop profile, store link and agent voice are set{done.ai ? ", tuned by AI for your trade" : ""}.
            Next: link WhatsApp so she can start replying.
          </p>
          <div className="mt-5 grid gap-2.5">
            <Link
              href="/dashboard/link"
              className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl text-[15px] font-bold"
              style={{ background: "#00a884", color: "#04241d" }}
            >
              <QrCode size={18} strokeWidth={2.5} /> Link WhatsApp
            </Link>
            <div className="flex gap-2.5">
              <Link
                href="/dashboard/products"
                className="flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl text-[14px] font-semibold"
                style={{ border: "1px solid rgba(255,255,255,0.12)", color: "#e9edef" }}
              >
                <ShoppingBag size={16} /> Add products
              </Link>
              <a
                href={`/${done.storeSlug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl text-[14px] font-semibold"
                style={{ border: "1px solid rgba(255,255,255,0.12)", color: "#e9edef" }}
              >
                <Store size={16} /> View store
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[560px]">
      <p className="flex items-center gap-1.5 text-[13px]" style={{ color: "#00d19f" }}>
        <Sparkles size={14} /> Guided setup — 2 minutes, no typing marathons
      </p>
      <h1 className="font-display mt-1 text-[22px] font-bold" style={{ color: "#fff" }}>
        Let&apos;s set up your shop
      </h1>

      <div className="mt-4 flex items-center gap-1.5" aria-label={`Step ${step + 1} of 5`}>
        {STEPS.map((label, i) => (
          <div key={label} className="flex flex-1 flex-col gap-1.5">
            <span className="h-1 rounded-full" style={{ background: i <= step ? "#00a884" : "rgba(255,255,255,0.12)" }} />
            <span className="truncate text-[11px] font-semibold" style={{ color: i === step ? "#e9edef" : "#636c73" }}>
              {i + 1}. {label}
            </span>
          </div>
        ))}
      </div>

      <div className="mt-5 rounded-3xl p-5 sm:p-6" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.025)" }}>
        {step === 0 && (
          <div className="grid gap-4">
            <label className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Shop name *</span>
              <input
                value={businessName}
                onChange={(e) => { setBusinessName(e.target.value); setTried(false); }}
                placeholder="e.g. Nala Phones"
                autoFocus
                className="rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]"
                style={{ background: "rgba(255,255,255,0.04)", border: `1px solid ${tried && !nameOk ? "rgba(230,106,106,0.6)" : "rgba(255,255,255,0.09)"}`, color: "#e9edef", height: 48 }}
              />
              {tried && !nameOk && <span className="text-[12px]" style={{ color: "#e66a6a" }}>Give your shop a name to continue.</span>}
            </label>
            <div className="grid grid-cols-1 gap-4 min-[400px]:grid-cols-2">
              <label className="grid gap-1.5">
                <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Your name</span>
                <input value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="Adaeze" className="w-full rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.09)", color: "#e9edef", height: 48 }} />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>WhatsApp number</span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="0803…" className="w-full rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.09)", color: "#e9edef", height: 48 }} />
              </label>
            </div>
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>What do you sell?</span>
              <div className="flex flex-wrap gap-2">
                {CATEGORIES.map((c) => (
                  <button
                    key={c}
                    onClick={() => setCategory(c)}
                    className="rounded-full px-4 py-2.5 text-[13px] font-semibold transition active:scale-[0.97]"
                    style={category === c ? { background: "#00a884", color: "#04241d" } : { background: "rgba(0,0,0,0.4)", color: "#8a949b", border: "1px solid rgba(255,255,255,0.08)" }}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>How should she talk to customers?</span>
              <div className="grid gap-2">
                {TONES.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setTone(t.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={tone === t.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {tone === t.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{t.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{t.desc}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>How should she sell?</span>
              <div className="grid gap-2">
                {APPROACHES.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setApproach(a.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={approach === a.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {approach === a.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{a.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{a.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Do you post your business on your WhatsApp Status?</span>
              <div className="grid gap-2">
                {[
                  { id: true, label: "Yes, I post", desc: "New status posts become products by themselves. She can also post for you." },
                  { id: false, label: "No, not really", desc: "Status stays manual — nothing auto-lists, nothing auto-posts." },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setPostStatus(o.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={postStatus === o.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {postStatus === o.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{o.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{o.desc}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>When a customer messages you directly?</span>
              <div className="grid gap-2">
                {[
                  { id: true, label: "She replies", desc: "Answers buyers herself, day and night within your hours." },
                  { id: false, label: "Only takes notes", desc: "She stays quiet and hands you a summary to reply yourself." },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setReplyDM(o.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={replyDM === o.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {replyDM === o.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{o.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{o.desc}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>And inside your WhatsApp groups?</span>
              <div className="grid gap-2">
                {[
                  { id: true, label: "Yes, in groups too", desc: "She answers when mentioned or when it helps the group." },
                  { id: false, label: "DMs only", desc: "Groups stay human — she only watches quietly." },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setReplyGroups(o.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={replyGroups === o.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {replyGroups === o.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{o.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{o.desc}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Should she chase sales — follow-ups, restocks, promos?</span>
              <div className="grid gap-2">
                {[
                  { id: true, label: "Yes, keep selling", desc: "Nudges unfinished orders, back-in-stock, agreed promos." },
                  { id: false, label: "Only when I say so", desc: "No unprompted messages — promos need your go-ahead." },
                ].map((o) => (
                  <button
                    key={o.label}
                    onClick={() => setPromos(o.id)}
                    className="rounded-2xl p-3.5 text-left transition active:scale-[0.99]"
                    style={promos === o.id ? cardActiveStyle : cardStyle}
                  >
                    <span className="flex items-center gap-2 text-[14px] font-bold" style={{ color: "#e9edef" }}>
                      {promos === o.id && <Check size={15} strokeWidth={3} style={{ color: "#00d19f" }} />}{o.label}
                    </span>
                    <span className="mt-0.5 block text-[12.5px]" style={{ color: "#8a949b" }}>{o.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Selling days</span>
              <div className="flex flex-wrap gap-2">
                {DAYS.map((d) => (
                  <button
                    key={d}
                    onClick={() => toggleDay(d)}
                    className="rounded-full px-4 py-2.5 text-[13px] font-semibold transition active:scale-[0.97]"
                    style={days.includes(d) ? { background: "#00a884", color: "#04241d" } : { background: "rgba(0,0,0,0.4)", color: "#8a949b", border: "1px solid rgba(255,255,255,0.08)" }}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3.5">
              <label className="grid gap-1.5">
                <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Opens</span>
                <input value={open} onChange={(e) => setOpen(e.target.value)} type="time" className="w-full rounded-xl px-3.5 text-[15px] outline-none" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.09)", color: "#e9edef", height: 48, colorScheme: "dark" }} />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[13px] font-medium" style={{ color: "#aebac1" }}>Closes</span>
                <input value={close} onChange={(e) => setClose(e.target.value)} type="time" className="w-full rounded-xl px-3.5 text-[15px] outline-none" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.09)", color: "#e9edef", height: 48, colorScheme: "dark" }} />
              </label>
            </div>
            <p className="text-[12px] leading-relaxed" style={{ color: "#636c73" }}>
              Outside these hours she stays quiet and notes messages for the morning.
            </p>
          </div>
        )}

        {step === 4 && (
          <div className="grid gap-3">
            {[
              ["Shop", `${businessName.trim()} · ${category}`],
              ["Voice", `${TONES.find((t) => t.id === tone)?.label} · ${APPROACHES.find((a) => a.id === approach)?.label}`],
              ["Reach", `${replyDM ? "Replies in DMs" : "DMs noted only"} · ${replyGroups ? "groups too" : "no groups"} · ${postStatus ? "status auto-lists" : "status manual"}${promos ? "" : " · no promos"}`],
              ["Hours", `${days.length > 0 ? days.join(", ") : "Closed"} · ${open}–${close}`],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3" style={{ background: "rgba(0,0,0,0.45)", border: "1px solid rgba(255,255,255,0.08)", backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)" }}>
                <span className="text-[12.5px]" style={{ color: "#8a949b" }}>{k}</span>
                <span className="truncate text-[13px] font-semibold" style={{ color: "#e9edef" }}>{v}</span>
              </div>
            ))}
            <p className="flex items-start gap-1.5 text-[12.5px] leading-relaxed" style={{ color: "#8a949b" }}>
              <Sparkles size={14} className="mt-0.5 shrink-0" style={{ color: "#00d19f" }} />
              One tap tunes everything: shop profile, store link, her voice, her hours. You can fine-tune later in Agent &amp; Settings.
            </p>
            {error && (
              <p className="rounded-xl p-3 text-[13px]" style={{ background: "rgba(230,106,106,0.1)", color: "#e66a6a", border: "1px solid rgba(230,106,106,0.35)" }}>
                {error}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 flex gap-2.5">
          {step > 0 ? (
            <button onClick={() => { setError(null); setStep(step - 1); }} className="flex min-h-[50px] items-center gap-1.5 rounded-2xl px-5 text-[14px] font-semibold" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "#aebac1" }}>
              <ArrowLeft size={16} /> Back
            </button>
          ) : null}
          {step < 4 ? (
            <button onClick={next} className="flex min-h-[50px] flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-bold" style={{ background: "#00a884", color: "#04241d" }}>
              Continue <ArrowRight size={16} strokeWidth={2.5} />
            </button>
          ) : (
            <button onClick={() => void finish()} disabled={saving} className="flex min-h-[50px] flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-bold disabled:opacity-60" style={{ background: "#00a884", color: "#04241d" }}>
              {saving ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
              {saving ? "Setting up…" : "Set up my shop"}
            </button>
          )}
        </div>
      </div>
      <button
        onClick={() => {
          try {
            window.sessionStorage.setItem("senap-onboarding-skipped", "1");
          } catch {
            /* ignore */
          }
          window.location.assign("/dashboard");
        }}
        className="mx-auto mt-3 block py-2 text-[12.5px] font-medium"
        style={{ color: "#636c73" }}
      >
        Skip for now — I&apos;ll do this later
      </button>
    </div>
  );
}

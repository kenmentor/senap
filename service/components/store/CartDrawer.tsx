"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import { useCart } from "./CartContext";
import { formatPrice } from "@/lib/store";
import type { StoreBusiness } from "@/lib/storefront";

type Placed = {
  id: string;
  shortId: string;
  total: number;
  currency: string;
  trackUrl: string;
  waUrl: string;
  message: string | null;
};

export default function CartDrawer({
  shopSlug,
  business,
}: {
  shopSlug: string;
  business: StoreBusiness;
}) {
  const { lines, total, open, setOpen, setQty, remove, clear } = useCart();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);

  if (!open) return null;

  const close = () => {
    setOpen(false);
    setError(null);
    if (placed) {
      setPlaced(null);
      clear();
    }
  };

  const place = async () => {
    if (placing || lines.length === 0) return;
    // Open the tab synchronously in the tap chain (async window.open gets
    // popup-blocked) — the WhatsApp URL lands in it once the order saves.
    const waWin = window.open("", "_blank", "noopener") as Window | null;
    setPlacing(true);
    setError(null);
    try {
      const res = await fetch(`/api/store/${encodeURIComponent(shopSlug)}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: lines.map((l) => ({ productId: l.productId, qty: l.qty })),
          customer: { name, phone, address, note },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Checkout failed — retry.");
      const done = data as Placed;
      setPlaced(done);
      clear();
      // Straight to the vendor on WhatsApp with items, prices + links.
      if (waWin && !waWin.closed && done.waUrl) {
        waWin.location.href = done.waUrl;
      } else if (done.waUrl) {
        window.location.href = done.waUrl;
      }
    } catch (e) {
      try {
        waWin?.close();
      } catch {
        /* popup already gone */
      }
      setError(e instanceof Error ? e.message : "Checkout failed — retry.");
    } finally {
      setPlacing(false);
    }
  };

  // Above the quick-view modal (z-50) so adding from inside it visibly opens the cart.
  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-black/70" onClick={close}>
      <div
        className="flex h-full w-full max-w-[420px] flex-col"
        style={{ background: "#111b21", borderLeft: "1px solid var(--border)", paddingBottom: "env(safe-area-inset-bottom)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b px-5 py-4" style={{ borderColor: "var(--border)" }}>
          <ShoppingBag size={18} style={{ color: "var(--accent)" }} />
          <p className="text-[15px] font-bold" style={{ color: "var(--text)" }}>
            {placed ? `Order #${placed.shortId}` : `Your cart (${lines.length})`}
          </p>
          <button onClick={close} aria-label="Close cart" className="ml-auto flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/10" style={{ color: "var(--text-2)" }}>
            <X size={17} />
          </button>
        </div>

        {placed ? (
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-5">
            <div className="rounded-2xl p-4" style={{ background: "rgba(0,168,132,0.1)", border: "1px solid rgba(0,168,132,0.35)" }}>
              <p className="text-[14px] font-bold" style={{ color: "#00d19f" }}>Order saved — {formatPrice(placed.total, placed.currency)}</p>
              <p className="mt-1 text-[12.5px] leading-relaxed" style={{ color: "var(--text-2)" }}>
                WhatsApp should have opened with your order for {business.name}. Didn't open? Tap below.
                {placed.message ? ` Note: ${placed.message}` : ""}
              </p>
            </div>
            <a
              href={placed.waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[52px] items-center justify-center rounded-2xl text-[14px] font-bold"
              style={{ background: "var(--accent)", color: "#04241d" }}
            >
              Resend order on WhatsApp
            </a>
            <Link
              href={placed.trackUrl}
              onClick={close}
              className="flex min-h-[52px] items-center justify-center rounded-2xl text-[14px] font-semibold"
              style={{ border: "1px solid var(--border)", color: "var(--text)" }}
            >
              Track order status
            </Link>
            <button onClick={close} className="mt-1 text-[13px] font-medium" style={{ color: "var(--text-3)" }}>
              Continue shopping
            </button>
          </div>
        ) : lines.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <ShoppingBag size={28} style={{ color: "var(--text-3)" }} />
            <p className="text-[14px] font-semibold" style={{ color: "var(--text-2)" }}>Your cart is empty</p>
            <button onClick={close} className="rounded-xl px-5 py-2.5 text-[13px] font-bold" style={{ background: "var(--accent)", color: "#04241d" }}>
              Browse products
            </button>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto p-4">
              {lines.map((l) => (
                <div key={l.productId} className="mb-2.5 flex items-center gap-3 rounded-2xl p-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
                  {l.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={l.image} alt="" className="h-14 w-14 shrink-0 rounded-xl object-cover" style={{ background: "#0e151a" }} />
                  ) : (
                    <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl text-[14px] font-extrabold" style={{ background: "#0e151a", color: "rgba(255,255,255,0.3)" }}>
                      {l.name.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-bold" style={{ color: "var(--text)" }}>{l.name}</p>
                    <p className="text-[12.5px] font-bold tabular-nums" style={{ color: "#00d19f" }}>{formatPrice(l.price, business.currency)}</p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <button onClick={() => setQty(l.productId, l.qty - 1)} aria-label="Decrease" className="flex h-7 w-7 items-center justify-center rounded-full" style={{ background: "rgba(255,255,255,0.07)", color: "var(--text)" }}>
                        <Minus size={13} />
                      </button>
                      <span className="min-w-[20px] text-center text-[13px] font-bold tabular-nums" style={{ color: "var(--text)" }}>{l.qty}</span>
                      <button onClick={() => setQty(l.productId, l.qty + 1)} aria-label="Increase" className="flex h-7 w-7 items-center justify-center rounded-full" style={{ background: "rgba(255,255,255,0.07)", color: "var(--text)" }}>
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                  <button onClick={() => remove(l.productId)} aria-label={`Remove ${l.name}`} className="shrink-0 p-1.5" style={{ color: "var(--text-3)" }}>
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}

              <div className="mt-4 grid gap-2.5">
                <label className="grid gap-1.5">
                  <span className="text-[12px] font-medium" style={{ color: "var(--text-2)" }}>Your name *</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Adaeze" className="rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", color: "var(--text)", height: 44 }} />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-[12px] font-medium" style={{ color: "var(--text-2)" }}>Phone (WhatsApp) *</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="0803…" className="rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", color: "var(--text)", height: 44 }} />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-[12px] font-medium" style={{ color: "var(--text-2)" }}>Delivery address</span>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area, city" className="rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", color: "var(--text)", height: 44 }} />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-[12px] font-medium" style={{ color: "var(--text-2)" }}>Note (optional)</span>
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Color, size, delivery time…" className="rounded-xl px-3.5 text-[16px] outline-none sm:text-[14px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", color: "var(--text)", height: 44 }} />
                </label>
              </div>
              {error && (
                <p className="mt-3 rounded-xl p-3 text-[12.5px]" style={{ background: "rgba(230,106,106,0.08)", color: "#e66a6a", border: "1px solid rgba(230,106,106,0.3)" }}>
                  {error}
                </p>
              )}
            </div>
            <div className="border-t p-4" style={{ borderColor: "var(--border)", background: "rgba(0,0,0,0.3)" }}>
              <div className="mb-3 flex items-baseline justify-between">
                <span className="text-[13px]" style={{ color: "var(--text-2)" }}>Total</span>
                <span className="text-[20px] font-extrabold tabular-nums" style={{ color: "#fff" }}>{formatPrice(total, business.currency)}</span>
              </div>
              <button
                onClick={place}
                disabled={placing || lines.length === 0}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl text-[14px] font-bold disabled:opacity-50"
                style={{ background: "var(--accent)", color: "#04241d" }}
              >
                {placing ? <Loader2 size={16} className="animate-spin" /> : null}
                {placing ? "Placing order…" : "Place order"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

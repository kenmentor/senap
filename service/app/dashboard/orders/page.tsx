"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Package, RefreshCw, Truck, X } from "lucide-react";
import { formatPrice } from "@/lib/store";
import { NeedsLineGate, useHasLine } from "@/components/dashboard/needs-line";

type OrderItem = { productId: string; name: string; price: number; qty: number; image: string };
type Order = {
  id: string;
  shortId: string;
  status: string;
  total: number;
  currency: string;
  items: OrderItem[];
  customer: { name: string; phone: string; address: string; note: string };
  channel: string;
  createdAt: string;
};

const TABS = ["pending", "confirmed", "delivered", "cancelled", "all"] as const;

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export default function OrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<(typeof TABS)[number]>("pending");
  const [busy, setBusy] = useState<string | null>(null);
  const hasLine = useHasLine();

  const load = async (status: string) => {
    setLoading(true);
    try {
      const q = status === "all" ? "" : `?status=${status}`;
      const res = await fetch(`/api/orders${q}`);
      if (!res.ok) throw new Error("offline");
      setOrders(await res.json());
    } catch {
      setOrders([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const setStatus = async (id: string, status: string) => {
    if (busy) return;
    setBusy(`${id}:${status}`);
    try {
      const res = await fetch(`/api/orders/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("save failed");
      const updated: { status: string } = await res.json();
      if (tab === "all" || tab === updated.status) {
        setOrders((v) => v.map((o) => (o.id === id ? { ...o, status: updated.status } : o)));
      } else {
        setOrders((v) => v.filter((o) => o.id !== id));
      }
    } catch {
      window.alert("Couldn't update — is MongoDB running?");
    } finally {
      setBusy(null);
    }
  };

  const counts = useMemo(() => ({ shown: orders.length }), [orders.length]);

  if (hasLine === false) return <NeedsLineGate />;

  return (
    <div className="mx-auto w-full max-w-[720px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display flex items-center gap-2 text-[22px] font-bold" style={{ color: "var(--text)" }}>
            <Package size={22} style={{ color: "var(--accent)" }} /> Orders
          </h1>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--text-2)" }}>
            Same book the storefront and the agent share — {counts.shown} shown.
          </p>
        </div>
        <button onClick={() => load(tab)} aria-label="Refresh" className="flex h-10 w-10 items-center justify-center rounded-full transition hover:bg-white/10" style={{ color: "var(--text-2)" }}>
          <RefreshCw size={17} className={loading ? "animate-spin" : undefined} />
        </button>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className="rounded-full px-4 py-2 text-[12.5px] font-semibold capitalize transition active:scale-95"
            style={tab === t ? { background: "var(--accent)", color: "#04241d" } : { background: "rgba(255,255,255,0.05)", color: "var(--text-2)" }}
          >
            {t}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="mt-4 grid gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-2xl" style={{ background: "rgba(255,255,255,0.04)" }} />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="mt-4 flex flex-col items-center rounded-2xl py-16" style={{ border: "1px dashed var(--border)" }}>
          <Package size={22} style={{ color: "var(--text-3)" }} />
          <p className="mt-3 text-[14px] font-medium" style={{ color: "var(--text-2)" }}>
            {tab === "pending" ? "No pending orders — new cart checkouts land here." : `No ${tab} orders.`}
          </p>
        </div>
      ) : (
        <div className="mt-4 grid gap-3">
          {orders.map((o) => (
            <article key={o.id} className="rounded-2xl p-4 sm:p-5" style={{ border: "1px solid var(--border)", background: "rgba(255,255,255,0.025)" }}>
              <div className="flex items-center gap-2.5">
                <p className="text-[15px] font-bold" style={{ color: "var(--text)" }}>#{o.shortId}</p>
                <span className="rounded-full px-2.5 py-1 text-[11px] font-bold capitalize" style={o.status === "pending" ? { background: "rgba(232,180,91,0.12)", color: "#e8b45b" } : o.status === "cancelled" ? { background: "rgba(230,106,106,0.12)", color: "#e66a6a" } : { background: "rgba(0,168,132,0.12)", color: "#00d19f" }}>
                  {o.status}
                </span>
                <span className="ml-auto text-[11.5px]" style={{ color: "var(--text-3)" }}>{timeAgo(o.createdAt)}</span>
              </div>
              <p className="mt-1.5 text-[13px]" style={{ color: "var(--text-2)" }}>
                {o.customer.name} · {o.customer.phone}
                {o.customer.address ? ` · ${o.customer.address}` : ""}
              </p>
              <div className="mt-2.5 grid gap-1.5">
                {o.items.map((it) => (
                  <div key={it.productId} className="flex items-center gap-2.5 text-[13px]">
                    <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }}>{it.name} <span style={{ color: "var(--text-3)" }}>x{it.qty}</span></span>
                    <span className="font-bold tabular-nums" style={{ color: "var(--text)" }}>{formatPrice(it.price * it.qty, o.currency)}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between border-t pt-3" style={{ borderColor: "var(--border)" }}>
                <span className="text-[16px] font-extrabold tabular-nums" style={{ color: "#fff" }}>{formatPrice(o.total, o.currency)}</span>
                {o.customer.note && <span className="max-w-[45%] truncate text-[11.5px]" style={{ color: "var(--text-3)" }}>“{o.customer.note}”</span>}
              </div>
              {o.status === "pending" && (
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => setStatus(o.id, "confirmed")}
                    disabled={!!busy}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl text-[13.5px] font-bold disabled:opacity-50"
                    style={{ background: "var(--accent)", color: "#04241d" }}
                  >
                    {busy === `${o.id}:confirmed` ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} strokeWidth={2.5} />} Confirm
                  </button>
                  <button
                    onClick={() => setStatus(o.id, "cancelled")}
                    disabled={!!busy}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-5 text-[13.5px] font-semibold disabled:opacity-50"
                    style={{ border: "1px solid rgba(230,106,106,0.4)", color: "#e66a6a" }}
                  >
                    <X size={15} /> Cancel
                  </button>
                </div>
              )}
              {o.status === "confirmed" && (
                <button
                  onClick={() => setStatus(o.id, "delivered")}
                  disabled={!!busy}
                  className="mt-3 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl text-[13.5px] font-semibold disabled:opacity-50"
                  style={{ border: "1px solid var(--border)", color: "var(--text)" }}
                >
                  {busy === `${o.id}:delivered` ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />} Mark delivered
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

"use client";

import { ShoppingBag } from "lucide-react";
import { useCart } from "./CartContext";

export default function CartFab() {
  const { count, setOpen } = useCart();
  if (count === 0) return null;
  return (
    <button
      onClick={() => setOpen(true)}
      aria-label={`Open cart, ${count} items`}
      className="fixed bottom-6 left-4 z-20 flex h-14 items-center gap-2 rounded-full px-5 font-bold shadow-xl transition active:scale-95"
      style={{ background: "#fff", color: "#04241d", marginBottom: "env(safe-area-inset-bottom)" }}
    >
      <ShoppingBag size={20} strokeWidth={2.25} />
      <span className="text-[14px] tabular-nums">{count}</span>
    </button>
  );
}

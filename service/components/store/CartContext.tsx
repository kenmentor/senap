"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { cartCount, cartTotal, loadCart, saveCart, type Cart, type CartLine } from "@/lib/cart";
import type { StoreProduct } from "@/lib/storefront";

type CartCtx = {
  lines: CartLine[];
  count: number;
  total: number;
  open: boolean;
  setOpen: (v: boolean) => void;
  add: (p: StoreProduct, qty?: number) => void;
  remove: (productId: string) => void;
  setQty: (productId: string, qty: number) => void;
  clear: () => void;
};

const Ctx = createContext<CartCtx | null>(null);

export function CartProvider({ shopSlug, children }: { shopSlug: string; children: ReactNode }) {
  const [cart, setCart] = useState<Cart>({});
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setCart(loadCart(shopSlug));
  }, [shopSlug]);

  useEffect(() => {
    saveCart(shopSlug, cart);
  }, [shopSlug, cart]);

  const add = useCallback((p: StoreProduct, qty = 1) => {
    setCart((c) => {
      const cur = c[p.id];
      const next: Cart = {
        ...c,
        [p.id]: {
          productId: p.id,
          name: p.name,
          price: p.price,
          image: p.image || "",
          qty: Math.min(99, (cur?.qty || 0) + Math.max(1, qty)),
        },
      };
      return next;
    });
  }, []);

  const remove = useCallback((productId: string) => {
    setCart((c) => {
      const next = { ...c };
      delete next[productId];
      return next;
    });
  }, []);

  const setQty = useCallback((productId: string, qty: number) => {
    setCart((c) => {
      if (qty <= 0) {
        const next = { ...c };
        delete next[productId];
        return next;
      }
      const cur = c[productId];
      if (!cur) return c;
      return { ...c, [productId]: { ...cur, qty: Math.min(99, qty) } };
    });
  }, []);

  const clear = useCallback(() => setCart({}), []);

  const value = useMemo<CartCtx>(() => {
    const lines = Object.values(cart);
    return {
      lines,
      count: cartCount(cart),
      total: cartTotal(cart),
      open,
      setOpen,
      add,
      remove,
      setQty,
      clear,
    };
  }, [cart, open, add, remove, setQty, clear]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart(): CartCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCart must be used inside CartProvider");
  return v;
}

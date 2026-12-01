"use client";

import Link from "next/link";
import { MessageCircle, Plus } from "lucide-react";
import type { StoreBusiness, StoreProduct } from "@/lib/storefront";
import { formatPrice, isVideoUrl, orderLink, productSlug } from "@/lib/store";
import { statusOf, type Item } from "@/lib/demo/catalog";
import { useCart } from "./CartContext";

export function conditionColor(c: string | undefined): string {
  if (c === "UK Used") return "#e8b45b";
  if (c === "Used") return "#8a949b";
  return "#00a884";
}

const asItem = (p: StoreProduct): Item =>
  ({
    id: p.id,
    name: p.name,
    quantity: p.quantity,
  }) as Item;

export function productHref(shopSlug: string, p: StoreProduct): string {
  return `/${shopSlug}/${productSlug(p.name, p.id)}`;
}

/** Single aligned card: fixed media ratio, fixed title height, bottom-pinned CTA. */
export default function ProductCard({
  shopSlug,
  business,
  product,
  priority = false,
}: {
  shopSlug: string;
  business: StoreBusiness;
  product: StoreProduct;
  priority?: boolean;
}) {
  const p = product;
  const s = statusOf(asItem(p));
  const out = p.quantity <= 0;
  const price = formatPrice(p.price, business.currency);
  const href = productHref(shopSlug, p);
  const { add, setOpen } = useCart();

  return (
    <article
      className="group flex cursor-pointer flex-col overflow-hidden rounded-3xl transition outline-none hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-[#00a884]"
      style={{
        border: "1px solid var(--border)",
        background: "rgba(255,255,255,0.025)",
      }}
    >
      <Link
        href={href}
        aria-label={p.name}
        className="flex min-w-0 flex-1 flex-col outline-none"
      >
        <div className="relative aspect-[4/3] overflow-hidden" style={{ background: "#0e151a" }}>
          {p.image ? (
            isVideoUrl(p.image) ? (
              <video
                src={p.image}
                muted
                playsInline
                preload="metadata"
                className="pointer-events-none h-full w-full object-cover"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={p.image}
                alt=""
                draggable={false}
                loading={priority ? "eager" : "lazy"}
                className="pointer-events-none h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
              />
            )
          ) : (
            <span
              className="flex h-full w-full items-center justify-center text-[22px] font-extrabold"
              style={{ background: "#0e151a", color: "rgba(255,255,255,0.25)" }}
            >
              {p.name.slice(0, 2).toUpperCase()}
            </span>
          )}
          <span
            className="absolute left-2.5 top-2.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold"
            style={{
              background: "rgba(0,0,0,0.6)",
              color: out ? "#e66a6a" : "#00d19f",
              border: "1px solid rgba(255,255,255,0.14)",
              backdropFilter: "blur(6px)",
            }}
          >
            {s.label}
          </span>
          {p.sold > 0 && (
            <span
              className="absolute bottom-2.5 left-2.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold tabular-nums"
              style={{
                background: "rgba(0,0,0,0.6)",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.14)",
              }}
            >
              {p.sold.toLocaleString()} sold
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col p-4">
          <p className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: "var(--text-3)" }}>
            {p.category} · <span style={{ color: conditionColor(p.condition) }}>{p.condition || "New"}</span>
          </p>
          <h3 className="mt-1 line-clamp-2 min-h-[38px] text-[14px] font-bold leading-snug" style={{ color: "#fff" }}>
            {p.name}
          </h3>
          <p className="mt-auto pt-1 text-[17px] font-extrabold tabular-nums" style={{ color: "#fff" }}>
            {price}
          </p>
        </div>
      </Link>
      <div className="flex gap-2 px-4 pb-4">
        {!out && (
          <button
            onClick={(e) => { e.stopPropagation(); add(p); setOpen(true); }}
            aria-label={`Add ${p.name} to cart`}
            className="flex min-h-[44px] w-[52px] shrink-0 items-center justify-center rounded-2xl transition active:scale-[0.97]"
            style={{ background: "rgba(255,255,255,0.08)", color: "#fff" }}
          >
            <Plus size={18} strokeWidth={2.5} />
          </button>
        )}
        {out ? (
          <span
            className="flex min-h-[44px] flex-1 items-center justify-center whitespace-nowrap rounded-2xl px-2 text-[13px] font-bold"
            style={{ background: "rgba(255,255,255,0.06)", color: "var(--text-3)" }}
          >
            Out of stock
          </span>
        ) : (
          <a
            href={orderLink(business.phone, business.name, p.name, price)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl px-2 text-[13.5px] font-bold transition active:scale-[0.98]"
            style={{ background: "var(--accent)", color: "#04241d" }}
          >
            <MessageCircle size={16} strokeWidth={2.25} className="shrink-0" />
            <span className="truncate">Order now</span>
          </a>
        )}
      </div>
    </article>
  );
}

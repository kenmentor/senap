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

/** Shared square photo + badges (status pill, sold count). */
function CardMedia({
  p,
  s,
  out,
  priority,
}: {
  p: StoreProduct;
  s: { label: string };
  out: boolean;
  priority: boolean;
}) {
  return (
    <>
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
          className="flex h-full w-full flex-col items-center justify-center gap-1"
          style={{ background: "linear-gradient(135deg, #123b32 0%, #0e151a 70%)" }}
        >
          <span className="text-[34px] font-extrabold" style={{ color: "rgba(255,255,255,0.85)" }}>
            {p.name.slice(0, 2).toUpperCase()}
          </span>
          <span className="max-w-[80%] truncate text-[11px] font-semibold" style={{ color: "rgba(255,255,255,0.45)" }}>
            {p.category}
          </span>
        </span>
      )}
      <span
        className="absolute left-2.5 top-2.5 rounded-full px-2.5 py-1 text-[10.5px] font-bold"
        style={{
          background: "rgba(0,0,0,0.65)",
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
            background: "rgba(0,0,0,0.65)",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.14)",
          }}
        >
          {p.sold.toLocaleString()} sold
        </span>
      )}
    </>
  );
}

/** Single aligned card: fixed media ratio, fixed title height, bottom-pinned CTA. */
export default function ProductCard({
  shopSlug,
  business,
  product,
  priority = false,
  onQuickView,
}: {
  shopSlug: string;
  business: StoreBusiness;
  product: StoreProduct;
  priority?: boolean;
  /** When provided, tapping the photo opens a quick view instead of navigating. */
  onQuickView?: () => void;
}) {
  const p = product;
  const s = statusOf(asItem(p));
  const out = p.quantity <= 0;
  const price = formatPrice(p.price, business.currency);
  const href = productHref(shopSlug, p);
  const { add, setOpen } = useCart();

  return (
    <article
      className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl transition outline-none hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-[#00a884]"
      style={{
        border: "1px solid rgba(255,255,255,0.08)",
        background: "#111b21",
      }}
    >
      {/* Square photo like the market feeds — tap opens quick view when
          available, otherwise the whole card body below navigates */}
        {onQuickView ? (
          <div
            role="button"
            tabIndex={0}
            aria-label={`Quick view ${p.name}`}
            onClick={(e) => { e.stopPropagation(); onQuickView(); }}
            onKeyDown={(e) => { if (e.key === "Enter") onQuickView(); }}
            className="relative aspect-square cursor-pointer overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-[#00a884]"
            style={{ background: "#0e151a" }}
          >
            <CardMedia p={p} s={s} out={out} priority={priority} />
          </div>
        ) : (
          <Link
            href={href}
            aria-label={p.name}
            className="block min-w-0 outline-none"
          >
            <div className="relative aspect-square overflow-hidden" style={{ background: "#0e151a" }}>
              <CardMedia p={p} s={s} out={out} priority={priority} />
            </div>
          </Link>
        )}
        <Link
          href={href}
          aria-label={p.name}
          className="flex min-w-0 flex-1 flex-col outline-none"
        >
        {/* Jiji order: price first, then title, snippet, meta */}
        <div className="flex min-w-0 flex-1 flex-col p-3">
          <p className="text-[17px] font-extrabold tabular-nums leading-tight" style={{ color: "#00d19f" }}>
            {price}
          </p>
          <h3 className="mt-1 line-clamp-2 min-h-[38px] text-[13.5px] font-bold leading-snug" style={{ color: "#fff" }}>
            {p.name}
          </h3>
          {p.description ? (
            <p className="mt-0.5 line-clamp-1 text-[12px] leading-snug" style={{ color: "var(--text-3)" }}>
              {p.description}
            </p>
          ) : null}
          <p className="mt-1 truncate text-[11.5px]" style={{ color: "var(--text-2)" }}>
            <span style={{ color: conditionColor(p.condition) }}>{p.condition || "New"}</span>
            <span aria-hidden> · </span>
            {out ? <span style={{ color: "#e66a6a", fontWeight: 700 }}>Out of stock</span> : <span>{p.quantity} left</span>}
          </p>
        </div>
      </Link>
      <div className="flex min-w-0 gap-1.5 px-2.5 pb-3">
        {!out && (
          <button
            onClick={(e) => { e.stopPropagation(); add(p); setOpen(true); }}
            aria-label={`Add ${p.name} to cart`}
            className="flex min-h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl transition active:scale-[0.97]"
            style={{ background: "rgba(255,255,255,0.08)", color: "#fff" }}
          >
            <Plus size={17} strokeWidth={2.5} />
          </button>
        )}
        {out ? (
          <span
            className="flex min-h-[44px] min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-xl px-2 text-[12.5px] font-bold"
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
            className="flex min-h-[44px] min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl px-2 text-[12.5px] font-bold transition active:scale-[0.98]"
            style={{ background: "var(--accent)", color: "#04241d" }}
          >
            <MessageCircle size={14} strokeWidth={2.5} className="shrink-0" />
            <span className="truncate">Order now</span>
          </a>
        )}
      </div>
    </article>
  );
}

"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronLeft, ChevronRight, Copy, Eye, MapPin, MessageCircle, Phone, Plus, Share2, ShieldCheck } from "lucide-react";
import { BsPatchCheckFill } from "react-icons/bs";
import type { StoreBusiness, StoreProduct } from "@/lib/storefront";
import { formatPrice, isVideoUrl, orderLink, waDigits } from "@/lib/store";
import { conditionColor, productHref } from "./ProductCard";
import { initialsOf } from "./StoreHeader";
import { useCart } from "./CartContext";

function StockBadge({ quantity }: { quantity: number }) {
  if (quantity <= 0)
    return (
      <span className="inline-block rounded-full px-3 py-1 text-[12px] font-semibold" style={{ background: "rgba(230,106,106,0.12)", color: "#e66a6a" }}>
        Out of stock
      </span>
    );
  if (quantity <= 5)
    return (
      <span className="inline-block rounded-full px-3 py-1 text-[12px] font-semibold" style={{ background: "rgba(232,180,91,0.12)", color: "#e8b45b" }}>
        Only {quantity} left
      </span>
    );
  return (
    <span className="inline-block rounded-full px-3 py-1 text-[12px] font-semibold" style={{ background: "rgba(0,168,132,0.12)", color: "#00d19f" }}>
      In stock
    </span>
  );
}

/** Buyer product page in the Jiji shape: breadcrumbs, gallery, price block,
 *  seller card, specs, safety. Used full-page AND in the quick-view modal. */
export default function ProductDetail({
  shopSlug,
  business,
  product,
  related = [],
  onBack,
}: {
  shopSlug: string;
  business: StoreBusiness;
  product: StoreProduct;
  related?: StoreProduct[];
  onBack?: () => void;
}) {
  const out = product.quantity <= 0;
  const price = formatPrice(product.price, business.currency);
  const digits = waDigits(business.phone);
  const { add, setOpen } = useCart();
  const [copied, setCopied] = useState(false);
  const [contactShown, setContactShown] = useState(false);
  const chatHref = digits
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hello ${business.name}! I have a question about ${product.name} (${price}).`)}`
    : null;

  const shareUrl = () =>
    typeof window !== "undefined" ? window.location.href : "";

  const shareWhatsApp = () => {
    const url = shareUrl();
    window.open(
      `https://wa.me/?text=${encodeURIComponent(`${product.name} — ${price} at ${business.name}: ${url}`)}`,
      "_blank",
      "noopener",
    );
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl());
    } catch {
      /* clipboard blocked */
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const shareMore = async () => {
    try {
      if (typeof navigator !== "undefined" && "share" in navigator) {
        await navigator.share({ title: product.name, text: `${product.name} — ${price} at ${business.name}`, url: shareUrl() });
        return;
      }
    } catch {
      /* dismissed — fall through to copy */
    }
    await copyLink();
  };

  const specs: [string, string][] = [
    ["Condition", product.condition || "New"],
    ["Category", product.category || "General"],
    ["SKU", product.sku || "-"],
    ["Availability", out ? "Out of stock" : `${product.quantity} available`],
  ];
  if (product.sold > 0) specs.push(["Sold", `${product.sold.toLocaleString()}`]);

  return (
    <div>
      {/* Breadcrumbs */}
      <nav aria-label="Breadcrumb" className="mb-4 flex min-w-0 items-center gap-1 text-[12.5px]" style={{ color: "var(--text-3)" }}>
        <Link href={`/${shopSlug}`} className="shrink-0 font-semibold" style={{ color: "#00d19f" }}>{business.name}</Link>
        <ChevronRight size={13} className="shrink-0" />
        <span className="shrink-0">{product.category || "General"}</span>
        <ChevronRight size={13} className="shrink-0" />
        <span className="truncate" style={{ color: "var(--text-2)" }}>{product.name}</span>
      </nav>

      <div className="grid gap-6 md:grid-cols-[1.05fr_1fr]">
        {/* Gallery */}
        <div>
          <div
            className="relative overflow-hidden rounded-3xl"
            style={{ background: "#0e151a", border: "1px solid var(--border)" }}
          >
            {product.image ? (
              isVideoUrl(product.image) ? (
                <video src={product.image} controls playsInline preload="metadata" className="aspect-[4/3] w-full object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={product.image} alt={product.name} draggable={false} className="aspect-[4/3] w-full object-cover" />
              )
            ) : (
              <div className="flex aspect-[4/3] w-full items-center justify-center text-[42px] font-extrabold" style={{ color: "rgba(255,255,255,0.25)" }}>
                {product.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          {/* Seller card */}
          <div className="mt-3 rounded-2xl p-4" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full text-[15px] font-extrabold" style={{ background: "var(--accent)", color: "#04241d" }}>
                {business.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={business.avatarUrl} alt={business.name} draggable={false} className="h-full w-full object-cover" />
                ) : (
                  initialsOf(business.name)
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-[14px] font-bold" style={{ color: "var(--text)" }}>
                  <span className="truncate">{business.name}</span>
                  <BsPatchCheckFill size={14} title="Verified" aria-label="Verified" style={{ color: "#1D9BF0", flexShrink: 0 }} />
                </p>
                <p className="mt-0.5 flex items-center gap-1 truncate text-[12px]" style={{ color: "var(--text-3)" }}>
                  <MapPin size={12} className="shrink-0" />
                  <span className="truncate">{business.address || "Chat for pickup / delivery"}</span>
                </p>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                onClick={() => setContactShown((v) => !v)}
                className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl px-2 text-[13.5px] font-bold transition active:scale-[0.99]"
                style={{ background: "var(--accent)", color: "#04241d" }}
              >
                <Phone size={15} strokeWidth={2.5} />
                <span className="truncate">{contactShown ? (digits ? `+${digits}` : business.phone) : "Show contact"}</span>
              </button>
              {chatHref ? (
                <a
                  href={chatHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl px-2 text-[13.5px] font-bold transition active:scale-[0.99]"
                  style={{ border: "1px solid var(--accent)", color: "#00d19f" }}
                >
                  <MessageCircle size={15} strokeWidth={2.5} /> Chat
                </a>
              ) : null}
            </div>
          </div>
        </div>

        {/* Price + actions */}
        <div>
          <p className="text-[11px] font-semibold uppercase" style={{ color: "var(--text-3)", letterSpacing: "0.1em" }}>
            <span style={{ color: conditionColor(product.condition) }}>{product.condition || "New"}</span>
            {product.sold > 0 ? <span style={{ color: "var(--text-3)" }}> · {product.sold.toLocaleString()} sold</span> : null}
          </p>
          <h1 className="font-display mt-1.5 text-[22px] font-bold leading-tight" style={{ color: "var(--text)" }}>
            {product.name}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-[12px]" style={{ color: "var(--text-3)" }}>
            <Eye size={13} /> {business.address || shopSlug}
          </p>
          <p className="mt-3 text-[30px] font-extrabold tabular-nums leading-none" style={{ color: "#00d19f" }}>
            {price}
          </p>
          <div className="mt-2.5">
            <StockBadge quantity={product.quantity} />
          </div>

          <div className="mt-4 flex flex-col gap-2.5">
            {out ? (
              <span className="flex min-h-[52px] w-full items-center justify-center rounded-2xl px-4 text-[14px] font-bold" style={{ background: "rgba(255,255,255,0.05)", color: "var(--text-3)" }}>
                Out of stock
              </span>
            ) : (
              <>
                <div className="flex min-w-0 gap-2.5">
                  <button
                    onClick={() => { add(product); setOpen(true); }}
                    className="flex min-h-[52px] min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl px-3 text-[14px] font-bold transition active:scale-[0.99]"
                    style={{ background: "rgba(255,255,255,0.08)", color: "#fff" }}
                  >
                    <Plus size={17} strokeWidth={2.5} className="shrink-0" /> <span className="min-w-0 truncate">Add to cart</span>
                  </button>
                  <a
                    href={orderLink(business.phone, business.name, product.name, price)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[52px] min-w-0 flex-1 items-center justify-center gap-2 rounded-2xl px-3 text-[14px] font-bold transition active:scale-[0.99]"
                    style={{ background: "var(--accent)", color: "#04241d" }}
                  >
                    <MessageCircle size={17} strokeWidth={2.5} className="shrink-0" />
                    <span className="min-w-0 truncate">Order now</span>
                  </a>
                </div>
              </>
            )}
            <div className="flex min-w-0 gap-2.5">
              <button
                onClick={shareWhatsApp}
                className="flex min-h-[48px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-2xl px-3 text-[13.5px] font-bold transition active:scale-[0.99]"
                style={{ background: "rgba(0,168,132,0.14)", color: "#00d19f" }}
              >
                <MessageCircle size={16} strokeWidth={2.25} className="shrink-0" /> <span className="min-w-0 truncate">Share on WhatsApp</span>
              </button>
              <button
                onClick={() => void copyLink()}
                aria-label="Copy product link"
                className="flex min-h-[48px] w-[52px] shrink-0 items-center justify-center rounded-2xl transition active:scale-[0.97]"
                style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}
              >
                {copied ? <Check size={16} style={{ color: "#00d19f" }} /> : <Copy size={16} />}
              </button>
              <button
                onClick={() => void shareMore()}
                aria-label="More share options"
                className="flex min-h-[48px] w-[52px] shrink-0 items-center justify-center rounded-2xl transition active:scale-[0.97]"
                style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}
              >
                <Share2 size={16} />
              </button>
            </div>
            {onBack ? (
              <button
                onClick={onBack}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-[13px] font-semibold sm:hidden"
                style={{ color: "var(--text-3)" }}
              >
                <ChevronLeft size={16} /> Back to store
              </button>
            ) : null}
          </div>

          {/* Specs */}
          <div className="mt-5 overflow-hidden rounded-2xl" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
            {specs.map(([k, v], i) => (
              <div
                key={k}
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]"
                style={i > 0 ? { borderTop: "1px solid var(--border)" } : undefined}
              >
                <span style={{ color: "var(--text-3)" }}>{k}</span>
                <span className="truncate font-semibold" style={{ color: "var(--text)" }}>{v}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Description */}
      <div className="mt-5 rounded-2xl p-4" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
        <p className="text-[12px] font-semibold uppercase" style={{ color: "var(--text-3)", letterSpacing: "0.08em" }}>
          Description
        </p>
        <p className="mt-2 whitespace-pre-line text-[13.5px] leading-relaxed" style={{ color: "var(--text-2)" }}>
          {product.description || "Ask us anything about this on WhatsApp."}
        </p>
      </div>

      {/* Safety */}
      <div className="mt-3 flex gap-3 rounded-2xl p-4" style={{ background: "rgba(0,168,132,0.06)", border: "1px solid rgba(0,168,132,0.25)" }}>
        <ShieldCheck size={20} className="shrink-0" style={{ color: "#00d19f" }} />
        <div className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-2)" }}>
          <p className="font-bold" style={{ color: "var(--text)" }}>Buy safely</p>
          <p className="mt-1">Inspect the item before you pay · meet somewhere public · ask for a receipt and warranty · only pay when satisfied.</p>
        </div>
      </div>

      {related.length > 0 && (
        <div className="mt-8" style={{ borderTop: "1px solid var(--border)", paddingTop: 20 }}>
          <h3 className="font-display text-[15px] font-bold" style={{ color: "#fff" }}>
            You may also like
          </h3>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            {related.slice(0, 4).map((r) => (
              <Link
                key={r.id}
                href={productHref(shopSlug, r)}
                className="overflow-hidden rounded-2xl transition hover:-translate-y-0.5"
                style={{ border: "1px solid var(--border)", background: "rgba(255,255,255,0.025)" }}
              >
                <div className="relative aspect-[4/3] overflow-hidden" style={{ background: "#0e151a" }}>
                  {r.image && !isVideoUrl(r.image) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={r.image} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-[18px] font-extrabold" style={{ color: "rgba(255,255,255,0.25)" }}>
                      {r.name.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <p className="line-clamp-2 min-h-[36px] text-[12.5px] font-semibold leading-snug" style={{ color: "var(--text)" }}>
                    {r.name}
                  </p>
                  <p className="mt-1 text-[13px] font-extrabold tabular-nums" style={{ color: "#00d19f" }}>
                    {formatPrice(r.price, business.currency)}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

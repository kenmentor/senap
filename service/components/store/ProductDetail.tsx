"use client";

import Link from "next/link";
import { ChevronLeft, MessageCircle, Plus } from "lucide-react";
import type { StoreBusiness, StoreProduct } from "@/lib/storefront";
import { formatPrice, isVideoUrl, orderLink, waDigits } from "@/lib/store";
import { conditionColor, productHref } from "./ProductCard";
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

/** Shared buyer detail body — used in the quick-view modal AND the full product page. */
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
  const chatHref = digits
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hello ${business.name}! I have a question about ${product.name} (${price}).`)}`
    : null;

  return (
    <div>
      <div className="grid gap-6 md:grid-cols-[1.05fr_1fr]">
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
        </div>

        <div>
          <p className="text-[11px] font-semibold uppercase" style={{ color: "var(--text-3)", letterSpacing: "0.1em" }}>
            {product.category} · {product.sku} ·{" "}
            <span style={{ color: conditionColor(product.condition) }}>{product.condition || "New"}</span>
          </p>
          <h2 className="font-display mt-1.5 text-[24px] font-bold leading-tight" style={{ color: "var(--text)" }}>
            {product.name}
          </h2>
          <p className="mt-2 text-[12.5px]" style={{ color: "var(--text-2)" }}>
            {product.sold > 0 ? <>{product.sold.toLocaleString()} sold · </> : null}
            {out ? "Out of stock" : `${product.quantity} left`}
          </p>
          <p className="mt-3 text-[26px] font-extrabold tabular-nums" style={{ color: "var(--text)" }}>
            {price}
          </p>
          <div className="mt-2.5">
            <StockBadge quantity={product.quantity} />
          </div>
          <div className="mt-5 rounded-2xl p-4" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
            <p className="text-[12px] font-semibold uppercase" style={{ color: "var(--text-3)", letterSpacing: "0.08em" }}>
              About this product
            </p>
            <p className="mt-2 text-[13.5px] leading-relaxed" style={{ color: "var(--text-2)" }}>
              {product.description || "Ask us anything about this on WhatsApp."}
            </p>
          </div>
          <div className="mt-4 flex flex-col gap-2.5">
            {out ? (
              <span className="flex min-h-[52px] w-full items-center justify-center rounded-2xl px-4 text-[14px] font-bold" style={{ background: "rgba(255,255,255,0.05)", color: "var(--text-3)" }}>
                Out of stock
              </span>
            ) : (
              <>
                <div className="flex gap-2.5">
                  <button
                    onClick={() => { add(product); setOpen(true); }}
                    className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-2xl px-4 text-[14px] font-bold transition active:scale-[0.99]"
                    style={{ background: "rgba(255,255,255,0.08)", color: "#fff" }}
                  >
                    <Plus size={17} strokeWidth={2.5} /> Add to cart
                  </button>
                  <a
                    href={orderLink(business.phone, business.name, product.name, price)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-2xl px-4 text-[14px] font-bold transition active:scale-[0.99]"
                    style={{ background: "var(--accent)", color: "#04241d" }}
                  >
                    <MessageCircle size={17} strokeWidth={2.5} className="shrink-0" />
                    <span className="truncate">Order now</span>
                  </a>
                </div>
              </>
            )}
            {chatHref ? (
              <a
                href={chatHref}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-[14px] font-semibold transition active:bg-white/10"
                style={{ border: "1px solid var(--border)", color: "var(--text)" }}
              >
                Ask a question
              </a>
            ) : null}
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
                  <p className="mt-1 text-[13px] font-extrabold tabular-nums" style={{ color: "#fff" }}>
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

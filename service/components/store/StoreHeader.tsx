"use client";

import { MessageCircle } from "lucide-react";
import { BsPatchCheckFill } from "react-icons/bs";
import type { StoreBusiness } from "@/lib/storefront";
import { waDigits } from "@/lib/store";

export function initialsOf(name: string): string {
  return (
    (name || "?")
      .split(" ")
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

export default function StoreHeader({
  business,
  productCount,
  inStockCount,
}: {
  business: StoreBusiness;
  productCount: number;
  inStockCount: number;
}) {
  const digits = waDigits(business.phone);
  const chatHref = digits
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hello ${business.name}! I was browsing your store.`)}`
    : null;

  return (
    <div
      className="overflow-hidden rounded-b-3xl"
      style={{ borderBottom: "1px solid var(--border)" }}
    >
      <div
        className="relative h-20 w-full overflow-hidden sm:h-28"
        style={{
          background:
            "linear-gradient(135deg, #0b3d33 0%, #0e151a 55%, #111b21 100%)",
        }}
      >
        {(business.bannerImage ?? "").trim() ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={business.bannerImage as string}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover"
            loading="eager"
          />
        ) : null}
      </div>

      <div
        className="flex items-center gap-3 px-4 py-3 sm:px-5"
        style={{ background: "rgba(17,27,33,0.92)", backdropFilter: "blur(12px)" }}
      >
        <span
          className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full text-[17px] font-extrabold"
          style={{ background: "var(--accent)", color: "#04241d" }}
        >
          {business.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={business.avatarUrl}
              alt={business.name}
              draggable={false}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            initialsOf(business.name)
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h1
            className="font-display flex items-center gap-1.5 truncate text-[17px] font-bold leading-tight"
            style={{ color: "#fff" }}
          >
            <span className="truncate">{business.name}</span>
            <BsPatchCheckFill
              size={16}
              title="Verified"
              aria-label="Verified"
              style={{ color: "#1D9BF0", flexShrink: 0, display: "block" }}
            />
          </h1>
          <p className="mt-0.5 truncate text-[12px]" style={{ color: "var(--text-3)" }}>
            {productCount} products<span aria-hidden> · </span>
            <span style={{ color: inStockCount > 0 ? "#00d19f" : "var(--warning)" }}>
              {inStockCount > 0 ? `${inStockCount} in stock` : "Restocking"}
            </span>
          </p>
        </div>
        {chatHref ? (
          <a
            href={chatHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Chat with ${business.name} on WhatsApp`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition active:scale-95"
            style={{ background: "var(--accent)", color: "#04241d" }}
          >
            <MessageCircle size={20} strokeWidth={2} />
          </a>
        ) : null}
      </div>
    </div>
  );
}

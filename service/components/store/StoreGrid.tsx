"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { MessageCircle, Package, ChevronLeft } from "lucide-react";
import type { StoreBusiness, StoreProduct } from "@/lib/storefront";
import { formatPrice, waDigits } from "@/lib/store";
import ChatWallpaper from "@/components/story/ChatWallpaper";
import StoreHeader from "./StoreHeader";
import ProductCard, { productHref } from "./ProductCard";
import StoreFilters, { type SortKey } from "./StoreFilters";
import ProductDetail from "./ProductDetail";
import { CartProvider } from "./CartContext";
import CartDrawer from "./CartDrawer";
import CartFab from "./CartFab";

export default function StoreGrid({
  shopSlug,
  business,
  products,
}: {
  shopSlug: string;
  business: StoreBusiness;
  products: StoreProduct[];
}) {
  return (
    <CartProvider shopSlug={shopSlug}>
      <StoreGridInner
        shopSlug={shopSlug}
        business={business}
        products={products}
      />
      <CartDrawer shopSlug={shopSlug} business={business} />
      <CartFab />
    </CartProvider>
  );
}

function StoreGridInner({
  shopSlug,
  business,
  products,
}: {
  shopSlug: string;
  business: StoreBusiness;
  products: StoreProduct[];
}) {
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("All");
  const [condFilter, setCondFilter] = useState("All");
  const [sort, setSort] = useState<SortKey>("popular");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = products.filter((p) => {
      if (catFilter !== "All" && p.category !== catFilter) return false;
      if (condFilter !== "All" && (p.condition || "New") !== condFilter)
        return false;
      if (!q) return true;
      return [p.name, p.sku, p.category].join(" ").toLowerCase().includes(q);
    });
    const sorted = [...list];
    if (sort === "price-asc") sorted.sort((a, b) => a.price - b.price);
    else if (sort === "price-desc") sorted.sort((a, b) => b.price - a.price);
    else if (sort === "popular")
      sorted.sort((a, b) => (b.sold || 0) - (a.sold || 0));
    return sorted;
  }, [products, query, catFilter, condFilter, sort]);

  const categories = useMemo(
    () => [
      "All",
      ...Array.from(new Set(products.map((p) => p.category).filter(Boolean))),
    ],
    [products],
  );

  const selected = selectedId
    ? (products.find((p) => p.id === selectedId) ?? null)
    : null;
  const digits = waDigits(business.phone);
  const chatHref = digits
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hello ${business.name}! I was browsing your store.`)}`
    : null;
  const inStockCount = products.filter((p) => p.quantity > 0).length;
  const featured = useMemo(
    () =>
      [...products]
        .filter((p) => p.quantity > 0)
        .sort((a, b) => (b.sold || 0) - (a.sold || 0))
        .slice(0, 4),
    [products],
  );
  const related = useMemo(() => {
    if (!selected) return [];
    return products
      .filter(
        (p) =>
          p.id !== selected.id && (p.category === selected.category || true),
      )
      .slice(0, 4);
  }, [products, selected]);

  return (
    <main
      className="relative min-h-screen pb-28"
      style={{ background: "#000", color: "var(--text)" }}
    >
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{ background: "#000" }}
      >
        <ChatWallpaper opacity={0.38} image="/bg-chat-tile-dark.png" />
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: "rgba(0,0,0,0.76)" }}
        />
      </div>

      <div className="relative z-10 mx-auto w-full max-w-[1200px] px-4 sm:px-6">
        <StoreHeader
          business={business}
          productCount={products.length}
          inStockCount={inStockCount}
        />

        <div className="mt-4">
          <StoreFilters
            query={query}
            setQuery={setQuery}
            businessName={business.name}
            categories={categories}
            catFilter={catFilter}
            setCatFilter={setCatFilter}
            condFilter={condFilter}
            setCondFilter={setCondFilter}
            sort={sort}
            setSort={setSort}
            resultCount={filtered.length}
          />
        </div>

        {!query &&
          catFilter === "All" &&
          condFilter === "All" &&
          featured.length > 0 && (
            <section className="mt-6">
              <div className="flex items-baseline justify-between px-1">
                <h2
                  className="font-display text-[17px] font-bold"
                  style={{ color: "#fff" }}
                >
                  Featured picks
                </h2>
              </div>
              <div
                className="mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2"
                style={{ scrollbarWidth: "none" }}
              >
                {featured.map((p) => {
                  const price = formatPrice(p.price, business.currency);
                  return (
                    <Link
                      key={p.id}
                      href={productHref(shopSlug, p)}
                      className="flex w-[220px] shrink-0 snap-start items-center gap-3 rounded-2xl p-3 text-left transition active:scale-[0.98]"
                      style={{
                        background: "rgba(255,255,255,0.03)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      {p.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.image}
                          alt=""
                          draggable={false}
                          className="h-16 w-16 shrink-0 rounded-xl object-cover"
                          style={{ background: "#0e151a" }}
                        />
                      ) : (
                        <span
                          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl text-[16px] font-extrabold"
                          style={{
                            background: "#0e151a",
                            color: "rgba(255,255,255,0.3)",
                          }}
                        >
                          {p.name.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span
                          className="block truncate text-[13px] font-bold"
                          style={{ color: "#fff" }}
                        >
                          {p.name}
                        </span>
                        <span
                          className="mt-0.5 block text-[13px] font-bold tabular-nums"
                          style={{ color: "#00d19f" }}
                        >
                          {price}
                        </span>
                        <span
                          className="block text-[11px]"
                          style={{ color: "var(--text-3)" }}
                        >
                          {p.sold > 0
                            ? `${p.sold.toLocaleString()} sold`
                            : `${p.quantity} left`}
                        </span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

        <div className="mt-6 flex items-baseline justify-between px-1">
          <h2
            className="font-display text-[17px] font-bold"
            style={{ color: "#fff" }}
          >
            Shop all
          </h2>
          <p
            className="text-[12px] tabular-nums"
            style={{ color: "var(--text-3)" }}
          >
            {filtered.length} items
          </p>
        </div>

        {filtered.length === 0 ? (
          <div
            className="mt-4 flex flex-col items-center rounded-2xl py-20"
            style={{ border: "1px dashed var(--border)" }}
          >
            <Package
              size={22}
              strokeWidth={1.5}
              style={{ color: "var(--text-3)" }}
            />
            <p
              className="mt-3 text-[14px] font-medium"
              style={{ color: "var(--text-2)" }}
            >
              {query
                ? `No matches for “${query.trim()}”`
                : "Nothing here yet — check back soon."}
            </p>
            {query ? (
              <button
                onClick={() => setQuery("")}
                className="mt-4 rounded-xl px-4 py-2.5 text-[13px] font-semibold"
                style={{
                  background: "rgba(255,255,255,0.06)",
                  color: "var(--text)",
                }}
              >
                Clear search
              </button>
            ) : null}
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-4">
            {filtered.map((p, i) => (
              <ProductCard
                key={p.id}
                shopSlug={shopSlug}
                business={business}
                product={p}
                priority={i < 4}
                onQuickView={() => setSelectedId(p.id)}
              />
            ))}
          </div>
        )}

        <p
          className="mt-8 border-t py-5 text-center text-[12px]"
          style={{ borderColor: "var(--border)", color: "var(--text-3)" }}
        >
          Powered by{" "}
          <Link
            href="/"
            className="font-bold"
            style={{ color: "var(--accent)" }}
          >
            Senap
          </Link>
        </p>
      </div>

      {chatHref ? (
        <a
          href={chatHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Chat with ${business.name} on WhatsApp`}
          className="fixed bottom-6 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full text-white shadow-xl transition active:scale-95"
          style={{
            background: "var(--accent)",
            marginBottom: "env(safe-area-inset-bottom)",
          }}
        >
          <MessageCircle size={26} strokeWidth={2} />
        </a>
      ) : null}

      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-6"
          onClick={() => setSelectedId(null)}
        >
          <div
            className="max-h-[92dvh] w-full max-w-[880px] overflow-y-auto rounded-t-3xl p-5 sm:rounded-3xl md:p-7"
            style={{
              background: "rgba(17,27,33,0.97)",
              border: "1px solid var(--border)",
              paddingBottom: "calc(1.25rem + env(safe-area-inset-bottom))",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center gap-3">
              <button
                onClick={() => setSelectedId(null)}
                className="flex h-10 w-10 items-center justify-center rounded-full transition hover:bg-white/10"
                aria-label="Back to store"
                style={{ color: "var(--text-2)" }}
              >
                <ChevronLeft size={18} />
              </button>
              <p
                className="truncate text-[14px] font-semibold"
                style={{ color: "var(--text)" }}
              >
                {business.name} · {selected.name}
              </p>
              <Link
                href={productHref(shopSlug, selected)}
                className="ml-auto shrink-0 rounded-full px-4 py-2 text-[12.5px] font-bold"
                style={{
                  background: "rgba(255,255,255,0.07)",
                  color: "var(--text)",
                }}
              >
                Full page
              </Link>
            </div>
            <ProductDetail
              shopSlug={shopSlug}
              business={business}
              product={selected}
              related={related}
              onBack={() => setSelectedId(null)}
            />
          </div>
        </div>
      )}
    </main>
  );
}

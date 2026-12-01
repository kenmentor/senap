"use client";

import { Search, X } from "lucide-react";

const CONDITIONS = ["New", "UK Used", "Used"] as const;

export type SortKey = "popular" | "newest" | "price-asc" | "price-desc";

export default function StoreFilters({
  query,
  setQuery,
  businessName,
  categories,
  catFilter,
  setCatFilter,
  condFilter,
  setCondFilter,
  sort,
  setSort,
}: {
  query: string;
  setQuery: (v: string) => void;
  businessName: string;
  categories: string[];
  catFilter: string;
  setCatFilter: (v: string) => void;
  condFilter: string;
  setCondFilter: (v: string) => void;
  sort: SortKey;
  setSort: (v: SortKey) => void;
}) {
  return (
    <div>
      <div
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-4"
        style={{
          background: "rgba(255,255,255,0.04)",
          border: "1px solid var(--border)",
          height: 48,
        }}
      >
        <Search size={16} strokeWidth={1.75} style={{ color: "var(--text-3)" }} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search in ${businessName}…`}
          className="w-full bg-transparent text-[16px] outline-none placeholder:text-[#636c73] sm:text-[14px]"
          style={{ color: "#fff" }}
        />
        {query && (
          <button onClick={() => setQuery("")} aria-label="Clear search" style={{ color: "var(--text-3)" }}>
            <X size={15} />
          </button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {categories.map((c) => (
          <button
            key={c}
            onClick={() => setCatFilter(c)}
            className="rounded-full px-4 py-2 text-[12.5px] font-semibold transition active:scale-95"
            style={
              catFilter === c
                ? { background: "var(--accent)", color: "#04241d" }
                : { background: "rgba(255,255,255,0.05)", color: "var(--text-2)" }
            }
          >
            {c}
          </button>
        ))}
        <select
          value={condFilter}
          onChange={(e) => setCondFilter(e.target.value)}
          aria-label="Filter by condition"
          className="rounded-full px-3 text-[12.5px] font-semibold outline-none"
          style={{
            background: "rgba(255,255,255,0.05)",
            border: "1px solid var(--border)",
            color: "var(--text-2)",
            height: 34,
          }}
        >
          {["All", ...CONDITIONS].map((c) => (
            <option key={c} value={c} style={{ background: "#111b21" }}>
              {c === "All" ? "Any condition" : c}
            </option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="Sort products"
          className="rounded-full px-3 text-[12.5px] font-semibold outline-none"
          style={{
            background: "rgba(255,255,255,0.05)",
            border: "1px solid var(--border)",
            color: "var(--text-2)",
            height: 34,
          }}
        >
          <option value="popular" style={{ background: "#111b21" }}>Most popular</option>
          <option value="newest" style={{ background: "#111b21" }}>Newest</option>
          <option value="price-asc" style={{ background: "#111b21" }}>Price: low to high</option>
          <option value="price-desc" style={{ background: "#111b21" }}>Price: high to low</option>
        </select>
      </div>
    </div>
  );
}

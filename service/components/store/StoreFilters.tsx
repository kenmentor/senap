"use client";

import { useState } from "react";
import { Check, Search, SlidersHorizontal, X } from "lucide-react";

const CONDITIONS = ["New", "UK Used", "Used"] as const;

export type SortKey = "popular" | "newest" | "price-asc" | "price-desc";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "popular", label: "Most popular" },
  { key: "newest", label: "Newest" },
  { key: "price-asc", label: "Price: low to high" },
  { key: "price-desc", label: "Price: high to low" },
];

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
  resultCount,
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
  resultCount: number;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const activeCount = (catFilter !== "All" ? 1 : 0) + (condFilter !== "All" ? 1 : 0);
  const clearAll = () => {
    setCatFilter("All");
    setCondFilter("All");
    setSort("popular");
  };

  return (
    <div>
      <div className="flex min-w-0 items-center gap-2">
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
        <button
          onClick={() => setSheetOpen(true)}
          aria-label={`Filters${activeCount > 0 ? `, ${activeCount} active` : ""}`}
          className="relative flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-2xl transition active:scale-95"
          style={{
            background: activeCount > 0 ? "var(--accent)" : "rgba(255,255,255,0.06)",
            color: activeCount > 0 ? "#04241d" : "var(--text)",
            border: "1px solid var(--border)",
          }}
        >
          <SlidersHorizontal size={18} strokeWidth={2} />
          {activeCount > 0 && (
            <span
              className="absolute -right-1.5 -top-1.5 flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-extrabold tabular-nums"
              style={{ background: "#e66a6a", color: "#fff", border: "2px solid #000" }}
            >
              {activeCount}
            </span>
          )}
        </button>
      </div>

      {sheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-6" onClick={() => setSheetOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Filter products"
            className="flex max-h-[88dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl"
            style={{ background: "#111b21", border: "1px solid var(--border)", paddingBottom: "env(safe-area-inset-bottom)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b px-5 py-4" style={{ borderColor: "var(--border)" }}>
              <p className="text-[15px] font-bold" style={{ color: "#fff" }}>Filters</p>
              {activeCount > 0 && (
                <span className="rounded-full px-2.5 py-0.5 text-[11.5px] font-bold" style={{ background: "rgba(0,168,132,0.14)", color: "#00d19f" }}>
                  {activeCount} active
                </span>
              )}
              <button onClick={() => setSheetOpen(false)} aria-label="Close filters" className="ml-auto flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/10" style={{ color: "var(--text-2)" }}>
                <X size={17} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: "var(--text-3)" }}>Category</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {categories.map((c) => (
                  <button
                    key={c}
                    onClick={() => setCatFilter(c)}
                    className="rounded-full px-4 py-2 text-[13px] font-semibold transition active:scale-95"
                    style={
                      catFilter === c
                        ? { background: "var(--accent)", color: "#04241d" }
                        : { background: "rgba(255,255,255,0.05)", color: "var(--text-2)" }
                    }
                  >
                    {c}
                  </button>
                ))}
              </div>

              <p className="mt-5 text-[12px] font-bold uppercase tracking-wide" style={{ color: "var(--text-3)" }}>Condition</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {["All", ...CONDITIONS].map((c) => (
                  <button
                    key={c}
                    onClick={() => setCondFilter(c)}
                    className="rounded-full px-4 py-2 text-[13px] font-semibold transition active:scale-95"
                    style={
                      condFilter === c
                        ? { background: "var(--accent)", color: "#04241d" }
                        : { background: "rgba(255,255,255,0.05)", color: "var(--text-2)" }
                    }
                  >
                    {c === "All" ? "Any" : c}
                  </button>
                ))}
              </div>

              <p className="mt-5 text-[12px] font-bold uppercase tracking-wide" style={{ color: "var(--text-3)" }}>Sort by</p>
              <div className="mt-2 grid gap-1.5">
                {SORTS.map((s) => {
                  const on = sort === s.key;
                  return (
                    <button
                      key={s.key}
                      onClick={() => setSort(s.key)}
                      className="flex min-h-[48px] items-center gap-3 rounded-2xl px-4 text-left transition active:scale-[0.99]"
                      style={on ? { background: "rgba(0,168,132,0.1)", border: "1px solid rgba(0,168,132,0.4)" } : { background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}
                    >
                      <span className="flex-1 text-[13.5px] font-semibold" style={{ color: on ? "#00d19f" : "var(--text)" }}>
                        {s.label}
                      </span>
                      {on && <Check size={17} strokeWidth={2.5} style={{ color: "#00d19f" }} />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2.5 border-t px-5 py-4" style={{ borderColor: "var(--border)", background: "rgba(0,0,0,0.25)" }}>
              <button
                onClick={clearAll}
                disabled={activeCount === 0 && sort === "popular"}
                className="flex min-h-[48px] items-center justify-center rounded-2xl px-5 text-[13.5px] font-bold transition active:scale-[0.98] disabled:opacity-40"
                style={{ border: "1px solid var(--border)", color: "var(--text-2)" }}
              >
                Clear all
              </button>
              <button
                onClick={() => setSheetOpen(false)}
                className="flex min-h-[48px] flex-1 items-center justify-center rounded-2xl text-[14.5px] font-bold transition active:scale-[0.98]"
                style={{ background: "var(--accent)", color: "#04241d" }}
              >
                Show {resultCount} result{resultCount === 1 ? "" : "s"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

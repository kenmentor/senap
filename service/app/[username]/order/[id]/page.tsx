import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2, ChevronLeft, Clock, Package, Truck, XCircle } from "lucide-react";
import { getStoreData } from "@/lib/storefront";
import { formatPrice } from "@/lib/store";
import { dbConnect } from "@/lib/db/mongoose";
import { Order } from "@/lib/db/models/Order";
import ChatWallpaper from "@/components/story/ChatWallpaper";
import StoreHeader from "@/components/store/StoreHeader";

const STEPS = [
  { key: "pending", label: "Placed", icon: Clock },
  { key: "confirmed", label: "Confirmed", icon: CheckCircle2 },
  { key: "delivered", label: "Delivered", icon: Truck },
] as const;

export default async function OrderTrackPage({
  params,
}: {
  params: { username: string; id: string };
}) {
  const shopSlug = (params.username ?? "").toLowerCase().trim();
  const store = await getStoreData(shopSlug);
  if (!store) notFound();
  await dbConnect().catch(() => null);
  const doc = await Order.findOne({ _id: params.id, shopSlug }).lean().catch(() => null);
  if (!doc) notFound();

  const status = String((doc as { status?: string }).status ?? "pending");
  const items = (doc as { items?: { productId: string; name: string; price: number; qty: number; image: string }[] }).items ?? [];
  const total = Number((doc as { total?: number }).total ?? 0);
  const customer = (doc as { customer?: { name?: string; address?: string } }).customer ?? {};
  const shortId = String((doc as { _id: unknown })._id).slice(-6).toUpperCase();
  const inStockCount = store.products.filter((p) => p.quantity > 0).length;
  const stepIdx = status === "cancelled" ? -1 : status === "delivered" ? 2 : status === "confirmed" ? 1 : 0;

  return (
    <main className="relative min-h-screen pb-28" style={{ background: "#000", color: "var(--text)" }}>
      <div className="pointer-events-none fixed inset-0 z-0" style={{ background: "#000" }}>
        <ChatWallpaper opacity={0.38} image="/bg-chat-tile-dark.png" />
        <div className="pointer-events-none absolute inset-0" style={{ background: "rgba(0,0,0,0.76)" }} />
      </div>
      <div className="relative z-10 mx-auto w-full max-w-[720px] px-4 sm:px-6">
        <StoreHeader business={store.business} productCount={store.products.length} inStockCount={inStockCount} />
        <div className="mt-4">
          <Link
            href={`/${shopSlug}`}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-semibold"
            style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}
          >
            <ChevronLeft size={15} /> Back to {store.business.name}
          </Link>
        </div>

        <div className="mt-4 rounded-3xl p-5 sm:p-6" style={{ background: "rgba(17,27,33,0.92)", border: "1px solid var(--border)" }}>
          <div className="flex items-center gap-3">
            {status === "cancelled" ? (
              <XCircle size={22} style={{ color: "#e66a6a" }} />
            ) : (
              <Package size={22} style={{ color: "var(--accent)" }} />
            )}
            <div>
              <h1 className="font-display text-[18px] font-bold" style={{ color: "#fff" }}>Order #{shortId}</h1>
              <p className="text-[12.5px]" style={{ color: "var(--text-3)" }}>
                {customer.name ? `${customer.name} · ` : ""}{status === "cancelled" ? "Cancelled" : STEPS[Math.max(0, stepIdx)].label}
              </p>
            </div>
            <span className="ml-auto rounded-full px-3 py-1 text-[12px] font-bold" style={status === "cancelled" ? { background: "rgba(230,106,106,0.12)", color: "#e66a6a" } : { background: "rgba(0,168,132,0.12)", color: "#00d19f" }}>
              {status}
            </span>
          </div>

          {status !== "cancelled" && (
            <div className="mt-5 flex items-center">
              {STEPS.map((s, i) => {
                const done = i <= stepIdx;
                const Icon = s.icon;
                return (
                  <div key={s.key} className="flex flex-1 items-center last:flex-none">
                    <div className="flex flex-col items-center gap-1.5">
                      <span className="flex h-9 w-9 items-center justify-center rounded-full" style={done ? { background: "var(--accent)", color: "#04241d" } : { background: "rgba(255,255,255,0.07)", color: "var(--text-3)" }}>
                        <Icon size={16} />
                      </span>
                      <span className="text-[11px] font-semibold" style={{ color: done ? "var(--text)" : "var(--text-3)" }}>{s.label}</span>
                    </div>
                    {i < STEPS.length - 1 && (
                      <span className="mx-2 mb-5 h-[2px] flex-1 rounded" style={{ background: i < stepIdx ? "var(--accent)" : "rgba(255,255,255,0.1)" }} />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-5 grid gap-2.5">
            {items.map((it) => (
              <div key={it.productId} className="flex items-center gap-3 rounded-2xl p-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)" }}>
                {it.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={it.image} alt="" className="h-12 w-12 rounded-xl object-cover" style={{ background: "#0e151a" }} />
                ) : (
                  <span className="flex h-12 w-12 items-center justify-center rounded-xl text-[13px] font-extrabold" style={{ background: "#0e151a", color: "rgba(255,255,255,0.3)" }}>
                    {it.name.slice(0, 2).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-bold" style={{ color: "var(--text)" }}>{it.name}</p>
                  <p className="text-[12px]" style={{ color: "var(--text-3)" }}>x{it.qty}</p>
                </div>
                <p className="text-[13px] font-extrabold tabular-nums" style={{ color: "#fff" }}>{formatPrice(it.price * it.qty, store.business.currency)}</p>
              </div>
            ))}
          </div>

          <div className="mt-4 flex items-baseline justify-between border-t pt-4" style={{ borderColor: "var(--border)" }}>
            <span className="text-[13px]" style={{ color: "var(--text-2)" }}>Total</span>
            <span className="text-[20px] font-extrabold tabular-nums" style={{ color: "#fff" }}>{formatPrice(total, store.business.currency)}</span>
          </div>
          {customer.address && (
            <p className="mt-2 text-[12.5px]" style={{ color: "var(--text-3)" }}>Deliver to: {customer.address}</p>
          )}
        </div>
      </div>
    </main>
  );
}

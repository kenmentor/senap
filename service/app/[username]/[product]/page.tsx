import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, MessageCircle } from "lucide-react";
import { getStoreProduct } from "@/lib/storefront";
import { formatPrice, waDigits } from "@/lib/store";
import ChatWallpaper from "@/components/story/ChatWallpaper";
import StoreHeader from "@/components/store/StoreHeader";
import ProductDetail from "@/components/store/ProductDetail";
import { CartProvider } from "@/components/store/CartContext";
import CartDrawer from "@/components/store/CartDrawer";
import CartFab from "@/components/store/CartFab";

export async function generateMetadata({
  params,
}: {
  params: { username: string; product: string };
}): Promise<Metadata> {
  const data = await getStoreProduct(params.username ?? "", params.product ?? "");
  if (!data) return { title: "Product not found — Senap" };
  const price = formatPrice(data.product.price, data.business.currency);
  return {
    title: `${data.product.name} — ${data.business.name}`,
    description: `${data.product.name} at ${price}. ${data.product.description || `Order straight on WhatsApp from ${data.business.name}.`}`.slice(0, 160),
  };
}

export default async function StoreProductPage({
  params,
}: {
  params: { username: string; product: string };
}) {
  const shopSlug = (params.username ?? "").toLowerCase().trim();
  const data = await getStoreProduct(shopSlug, params.product ?? "");
  if (!data) notFound();
  const { business, product, products } = data;
  const inStockCount = products.filter((p) => p.quantity > 0).length;
  const related = products.filter((p) => p.id !== product.id && p.category === product.category).slice(0, 4);
  const fallbackRelated =
    related.length > 0 ? related : products.filter((p) => p.id !== product.id).slice(0, 4);
  const digits = waDigits(business.phone);
  const chatHref = digits
    ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hello ${business.name}! I was browsing your store.`)}`
    : null;

  return (
    <main className="relative min-h-screen pb-28" style={{ background: "#000", color: "var(--text)" }}>
      <div className="pointer-events-none fixed inset-0 z-0" style={{ background: "#000" }}>
        <ChatWallpaper opacity={0.38} image="/bg-chat-tile-dark.png" />
        <div className="pointer-events-none absolute inset-0" style={{ background: "rgba(0,0,0,0.76)" }} />
      </div>

      <div className="relative z-10 mx-auto w-full max-w-[1200px] px-4 sm:px-6">
        <CartProvider shopSlug={shopSlug}>
          <StoreHeader business={business} productCount={products.length} inStockCount={inStockCount} />

          <div className="mt-4">
            <Link
              href={`/${shopSlug}`}
              className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-semibold transition active:scale-95"
              style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}
            >
              <ChevronLeft size={15} /> Back to {business.name}
            </Link>
          </div>

          <div
            className="mt-4 rounded-3xl p-5 md:p-7"
            style={{ background: "rgba(17,27,33,0.92)", border: "1px solid var(--border)" }}
          >
            <ProductDetail shopSlug={shopSlug} business={business} product={product} related={fallbackRelated} />
          </div>
          <CartDrawer shopSlug={shopSlug} business={business} />
          <CartFab />
        </CartProvider>

        <p className="mt-8 border-t py-5 text-center text-[12px]" style={{ borderColor: "var(--border)", color: "var(--text-3)" }}>
          Sold by <Link href={`/${shopSlug}`} className="font-bold" style={{ color: "var(--accent)" }}>{business.name}</Link>
          {" · "}Powered by <Link href="/" className="font-bold" style={{ color: "var(--accent)" }}>Senap</Link>
        </p>
      </div>

      {chatHref ? (
        <a
          href={chatHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Chat with ${business.name} on WhatsApp`}
          className="fixed bottom-6 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full text-white shadow-xl transition active:scale-95"
          style={{ background: "var(--accent)", marginBottom: "env(safe-area-inset-bottom)" }}
        >
          <MessageCircle size={26} strokeWidth={2} />
        </a>
      ) : null}
    </main>
  );
}

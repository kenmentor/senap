import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongoose";
import { Product } from "@/lib/db/models/Product";
import { Order } from "@/lib/db/models/Order";
import { Settings } from "@/lib/db/models/Settings";
import { getStoreData } from "@/lib/storefront";
import { currencySymbol, productSlug, waDigits } from "@/lib/store";

/**
 * Public guest checkout — NO auth. Buyer sends { items: [{productId, qty}],
 * customer: {name, phone, address, note} }. Prices + stock are re-checked
 * live from the seller's catalog; the client total is never trusted.
 */
export async function POST(req: Request, { params }: { params: { slug: string } }) {
  const slug = (params.slug ?? "").toLowerCase().trim();
  if (!slug) return NextResponse.json({ error: "Unknown store." }, { status: 404 });
  let body: {
    items?: { productId?: string; qty?: number }[];
    customer?: { name?: string; phone?: string; address?: string; note?: string };
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const wanted = (Array.isArray(body.items) ? body.items : [])
    .map((i) => ({ productId: String(i?.productId ?? ""), qty: Math.max(1, Math.min(99, Math.floor(Number(i?.qty) || 1))) }))
    .filter((i) => i.productId);
  if (wanted.length === 0) return NextResponse.json({ error: "Your cart is empty." }, { status: 400 });
  if (wanted.length > 50) return NextResponse.json({ error: "Too many lines — keep it under 50." }, { status: 400 });

  const customer = {
    name: String(body.customer?.name ?? "").trim().slice(0, 80),
    phone: String(body.customer?.phone ?? "").trim().slice(0, 30),
    address: String(body.customer?.address ?? "").trim().slice(0, 300),
    note: String(body.customer?.note ?? "").trim().slice(0, 500),
  };
  if (!customer.name) return NextResponse.json({ error: "Add your name so the seller knows you." }, { status: 400 });
  if (!customer.phone) return NextResponse.json({ error: "Add your phone number for delivery." }, { status: 400 });

  try {
    await dbConnect();
    const store = await getStoreData(slug);
    if (!store) return NextResponse.json({ error: "Store not found or offline." }, { status: 404 });
    const settings = await Settings.findOne({ storeSlug: slug }).select("ownerId business").lean();
    const ownerId = String((settings as { ownerId?: unknown } | null)?.ownerId ?? "");
    if (!ownerId) return NextResponse.json({ error: "Store not found or offline." }, { status: 404 });

    const ids = Array.from(new Set(wanted.map((w) => w.productId)));
    const docs = await Product.find({ ownerId, _id: { $in: ids } }).lean().catch(() => []);
    // Fallback: string-id products (seed ids like "prod_x") won't match _id — match in-memory.
    const all = await Product.find({ ownerId }).select("_id name unitPrice quantity image").lean();
    const byId = new Map(all.map((d) => [String((d as { _id: unknown })._id), d]));

    const lines: { productId: string; name: string; price: number; qty: number; image: string }[] = [];
    const problems: string[] = [];
    for (const w of wanted) {
      const hit = byId.get(w.productId) ?? docs.find((d) => String((d as { _id: unknown })._id) === w.productId);
      if (!hit) {
        problems.push(`One item is no longer available.`);
        continue;
      }
      const qty = Number((hit as { quantity?: unknown }).quantity ?? 0);
      if (qty <= 0) {
        problems.push(`${String((hit as { name?: unknown }).name ?? "Item")} is out of stock.`);
        continue;
      }
      const take = Math.min(w.qty, qty);
      lines.push({
        productId: w.productId,
        name: String((hit as { name?: unknown }).name ?? "Item"),
        price: Math.max(0, Number((hit as { unitPrice?: unknown }).unitPrice ?? 0)),
        qty: take,
        image: String((hit as { image?: unknown }).image ?? ""),
      });
      if (take < w.qty) problems.push(`Only ${take} left of ${String((hit as { name?: unknown }).name ?? "item")} — adjusted.`);
    }
    if (lines.length === 0) {
      return NextResponse.json({ error: problems[0] ?? "Nothing available right now." }, { status: 400 });
    }

    const total = lines.reduce((n, l) => n + l.price * l.qty, 0);
    const doc = await Order.create({
      ownerId,
      shopSlug: slug,
      items: lines,
      total,
      currency: store.business.currency,
      customer,
      status: "pending",
      channel: "whatsapp",
    });

    const shortId = String(doc._id).slice(-6).toUpperCase();
    // Absolute store origin so product/track links are tappable in WhatsApp.
    const fwdHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "";
    const host = fwdHost.split(",")[0].trim();
    const proto =
      req.headers.get("x-forwarded-proto")?.split(",")[0].trim() ||
      (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
    const base = host ? `${proto}://${host}` : "";
    const sym = currencySymbol(store.business.currency);
    const itemText = lines
      .map((l) => {
        const line = `• ${l.name} x${l.qty} — ${sym}${(l.price * l.qty).toLocaleString("en-NG")}`;
        const url = base ? `${base}/${slug}/${productSlug(l.name, l.productId)}` : "";
        return url ? `${line}\n  ${url}` : line;
      })
      .join("\n");
    const trackAbs = base ? `${base}/${slug}/order/${String(doc._id)}` : `/${slug}/order/${String(doc._id)}`;
    const text =
      `Hello ${store.business.name}! New order #${shortId} from your store:\n${itemText}\nTotal: ${sym}${total.toLocaleString("en-NG")}\nName: ${customer.name}\nPhone: ${customer.phone}\nAddress: ${customer.address || "-"}` +
      (customer.note ? `\nNote: ${customer.note}` : "") +
      `\nTrack: ${trackAbs}` +
      (problems.length ? `\n(${problems[0]})` : "");
    const waUrl = `https://wa.me/${waDigits(store.business.phone)}?text=${encodeURIComponent(text)}`;

    return NextResponse.json(
      {
        id: String(doc._id),
        shortId,
        total,
        currency: store.business.currency,
        trackUrl: `/${slug}/order/${String(doc._id)}`,
        waUrl,
        adjusted: problems.length > 0,
        message: problems[0] ?? null,
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json({ error: "Checkout is offline — retry in a bit." }, { status: 503 });
  }
}

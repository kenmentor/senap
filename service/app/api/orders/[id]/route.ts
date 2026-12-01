import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongoose";
import { Order } from "@/lib/db/models/Order";
import { Product } from "@/lib/db/models/Product";
import { sessionUser, signedOut } from "@/lib/auth-helpers";

const NEXT = new Set(["pending", "confirmed", "delivered", "cancelled"]);

/**
 * Seller confirms / delivers / cancels. First confirm (or direct deliver
 * from pending) decrements stock once — same rule as the agent tool, so the
 * two can never double-sell.
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const me = await sessionUser();
  if (!me) return signedOut();
  let body: { status?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const next = String(body.status ?? "").trim().toLowerCase();
  if (!NEXT.has(next)) return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  try {
    await dbConnect();
    const doc = await Order.findOne({ _id: params.id, ownerId: me.id });
    if (!doc) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    const prev = String(doc.status ?? "pending");
    if (prev !== next) {
      doc.status = next as "pending" | "confirmed" | "delivered" | "cancelled";
      await doc.save();
      if (prev === "pending" && (next === "confirmed" || next === "delivered")) {
        for (const it of doc.items ?? []) {
          const qty = Math.max(1, Math.floor(Number(it.qty) || 1));
          const p = await Product.findOne({ _id: it.productId, ownerId: me.id }).select("quantity");
          if (!p) continue;
          const left = Math.max(0, (p.quantity ?? 0) - qty);
          p.quantity = left;
          p.sold = (p.sold ?? 0) + qty;
          p.status = left <= 0 ? "Out" : left <= 5 ? "Low" : "Available";
          p.updatedAt = Date.now();
          await p.save().catch(() => null);
        }
      }
    }
    return NextResponse.json({
      id: String(doc._id),
      shortId: String(doc._id).slice(-6).toUpperCase(),
      status: doc.status,
    });
  } catch {
    return NextResponse.json({ error: "Database is offline." }, { status: 503 });
  }
}

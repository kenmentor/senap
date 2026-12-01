import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongoose";
import { Order } from "@/lib/db/models/Order";

/** Public guest order tracking — id is unguessable, no auth. */
export async function GET(_req: Request, { params }: { params: { slug: string; id: string } }) {
  const slug = (params.slug ?? "").toLowerCase().trim();
  const id = (params.id ?? "").trim();
  if (!slug || !id) return NextResponse.json({ error: "Order not found." }, { status: 404 });
  try {
    await dbConnect();
    const doc = await Order.findOne({ _id: id, shopSlug: slug }).lean();
    if (!doc) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    const row = doc as unknown as Record<string, unknown>;
    const oid = String(row._id ?? row.id ?? id);
    const customer = (row.customer ?? {}) as { name?: string; address?: string };
    return NextResponse.json({
      id: oid,
      shortId: oid.slice(-6).toUpperCase(),
      items: row.items ?? [],
      total: Number(row.total ?? 0),
      currency: String(row.currency ?? "NGN ₦"),
      status: String(row.status ?? "pending"),
      customer: { name: customer.name ?? "", address: customer.address ?? "" },
      createdAt: row.createdAt ?? null,
    });
  } catch {
    return NextResponse.json({ error: "Order not found." }, { status: 404 });
  }
}

import { NextResponse } from "next/server";
import { dbConnect, docId } from "@/lib/db/mongoose";
import { Order } from "@/lib/db/models/Order";
import { sessionUser, signedOut } from "@/lib/auth-helpers";

/** Seller order inbox — newest first, optional ?status= filter. */
export async function GET(req: Request) {
  const me = await sessionUser();
  if (!me) return signedOut();
  try {
    await dbConnect();
    const { searchParams } = new URL(req.url);
    const status = (searchParams.get("status") ?? "").trim();
    const filter: Record<string, unknown> = { ownerId: me.id };
    if (["pending", "confirmed", "delivered", "cancelled"].includes(status)) filter.status = status;
    const docs = await Order.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    return NextResponse.json(
      docs.map((d) => {
        const row = docId(d as unknown as { _id: unknown });
        const id = (row as { id: string }).id;
        const r = row as unknown as Record<string, unknown>;
        const customer = (r.customer ?? {}) as { name?: string; phone?: string; address?: string; note?: string };
        return {
          id,
          shortId: id.slice(-6).toUpperCase(),
          status: r.status,
          total: r.total,
          currency: r.currency,
          items: r.items,
          customer,
          channel: r.channel,
          createdAt: r.createdAt,
        };
      }),
    );
  } catch {
    return NextResponse.json({ error: "Database is offline." }, { status: 503 });
  }
}

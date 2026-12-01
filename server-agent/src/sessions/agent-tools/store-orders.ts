import mongoose, { Schema } from "mongoose";
import type { ToolDefinition } from "./tool-types.js";
import { toolArgs } from "./tool-types.js";
import { ensureMongo } from "../mongo.js";
import { loadBusiness, currencySymbol, resolveScopeOwner } from "./store.js";

interface StoreOrderItem {
  productId: string;
  name: string;
  price: number;
  qty: number;
  image: string;
}

interface StoreOrderRow {
  ownerId: string;
  shopSlug: string;
  items: StoreOrderItem[];
  total: number;
  currency: string;
  customer: { name: string; phone: string; address: string; note: string };
  status: string;
  channel: string;
  createdAt: Date;
  updatedAt: Date;
}

const StoreOrderItemSchema = new Schema<StoreOrderItem>(
  { productId: String, name: String, price: Number, qty: Number, image: String },
  { _id: false },
);

const StoreOrderView =
  mongoose.models.ToolStoreOrder ??
  mongoose.model<StoreOrderRow>(
    "ToolStoreOrder",
    new Schema<StoreOrderRow>(
      {
        ownerId: String,
        shopSlug: String,
        items: { type: [StoreOrderItemSchema], default: [] },
        total: Number,
        currency: String,
        customer: { type: Schema.Types.Mixed, default: {} },
        status: String,
        channel: String,
        createdAt: Date,
        updatedAt: Date,
      },
      { collection: "store_orders" },
    ),
  );

const ProductStockView =
  mongoose.models.ToolStoreOrderProduct ??
  mongoose.model(
    "ToolStoreOrderProduct",
    new Schema(
      { quantity: Number, sold: Number, status: String, ownerId: String },
      { collection: "products", strict: false },
    ),
  );

function shortIdOf(id: string): string {
  return id.slice(-6).toUpperCase();
}

function shape(doc: StoreOrderRow & { _id: unknown }) {
  const id = String((doc as { _id: unknown })._id);
  const customer = (doc.customer ?? {}) as StoreOrderItem & {
    name?: string;
    phone?: string;
    address?: string;
    note?: string;
  };
  return {
    orderId: id,
    shortId: shortIdOf(id),
    status: doc.status,
    total: doc.total,
    currency: doc.currency,
    items: (doc.items ?? []).map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
    customer: {
      name: customer.name ?? "",
      phone: customer.phone ?? "",
      address: customer.address ?? "",
      note: customer.note ?? "",
    },
    createdAt: doc.createdAt,
  };
}

/**
 * Decrement stock once, on the first confirmation. Safe to re-run:
 * only fires when the previous status was still pending.
 */
async function decrementOnce(
  owner: string,
  orderId: string,
  prevStatus: string,
): Promise<boolean> {
  if (prevStatus !== "pending") return false;
  const doc = await StoreOrderView.findById(orderId).lean().catch(() => null);
  if (!doc) return false;
  for (const raw of doc.items ?? []) {
    const i = raw as StoreOrderItem;
    const qty = Math.max(1, Math.floor(Number(i.qty) || 1));
    const p = await ProductStockView.findOne({ _id: i.productId, ownerId: owner })
      .select("quantity sold")
      .lean()
      .catch(() => null);
    if (!p) continue;
    const left = Math.max(0, Number((p as { quantity?: unknown }).quantity ?? 0) - qty);
    await ProductStockView.updateOne(
      { _id: i.productId },
      {
        $set: {
          quantity: left,
          status: left <= 0 ? "Out" : left <= 5 ? "Low" : "Available",
          updatedAt: Date.now(),
        },
        $inc: { sold: qty },
      },
    ).catch(() => null);
  }
  return true;
}

async function findOrder(owner: string, ref: string) {
  const q = ref.trim();
  if (!q) return null;
  if (/^[a-f0-9]{24}$/i.test(q)) {
    return StoreOrderView.findOne({ _id: q, ownerId: owner }).lean().catch(() => null);
  }
  // Short #XXXXXX form from the buyer page / WhatsApp handoff.
  const tail = q.replace(/^#/, "").toUpperCase().slice(-6);
  if (tail.length < 4) return null;
  const recent = await StoreOrderView.find({ ownerId: owner })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean()
    .catch(() => []);
  return recent.find((d) => String((d as { _id: unknown })._id).slice(-6).toUpperCase() === tail) ?? null;
}

/**
 * P3 shared orders: the storefront (cart checkout) and WhatsApp share one
 * order book. Buyers place orders on the site; the agent reads/confirms
 * them here; the dashboard shows the same docs. Stock is decremented once
 * on first confirmation — never on browse, quote, or re-confirm.
 */
export const storeOrderTools: ToolDefinition[] = [
  {
    name: "store_order_status",
    description:
      "Check a STOREFRONT order (cart checkout on the buyer site) by its order id — full 24-char id or short #XXXXXX from the WhatsApp handoff. Returns items, total, customer name, and status (pending/confirmed/delivered/cancelled). Use when a customer asks 'where is my order'.",
    scope: "customer",
    parameters: {
      type: "object",
      properties: { orderId: { type: "string", description: "Full order id or short #XXXXXX." } },
      required: ["orderId"],
      additionalProperties: false,
    },
    execute: async (args, ctx) => {
      await ensureMongo();
      const owner = await resolveScopeOwner(ctx.userId).catch(() => null);
      if (!owner) return { error: "Store is not linked to this line yet." };
      const doc = await findOrder(owner, toolArgs.asString(args.orderId));
      if (!doc) return { error: "No store order matches that id — ask for the full order id or the #XXXXXX code." };
      const business = await loadBusiness(ctx.userId).catch(() => null);
      return { ...shape(doc as StoreOrderRow & { _id: unknown }), currency: (doc as StoreOrderRow).currency || currencySymbol(business?.currency) };
    },
  },
  {
    name: "get_store_orders",
    description:
      "OWNER ONLY. List recent STOREFRONT orders (cart checkouts from the buyer site) for this shop, newest first. Filter by status: pending (needs confirmation), confirmed, delivered, cancelled, or all. Returns short ids (#XXXXXX), totals, customer names, and item counts — use the short id with confirm_store_order.",
    scope: "owner",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "pending | confirmed | delivered | cancelled | all (default pending)." },
        limit: { type: "number", description: "How many (default 10, max 25)." },
      },
      additionalProperties: false,
    },
    execute: async (args, ctx) => {
      await ensureMongo();
      const owner = await resolveScopeOwner(ctx.userId).catch(() => null);
      if (!owner) return { error: "Store is not linked to this line yet." };
      const raw = toolArgs.asString(args.status, "pending").trim().toLowerCase();
      const filter: Record<string, unknown> = { ownerId: owner };
      if (["pending", "confirmed", "delivered", "cancelled"].includes(raw)) filter.status = raw;
      const limit = Math.min(25, Math.max(1, Math.floor(toolArgs.asNumber(args.limit, 10))));
      const docs = await StoreOrderView.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
      const business = await loadBusiness(ctx.userId).catch(() => null);
      return {
        currency: currencySymbol(business?.currency),
        count: docs.length,
        orders: docs.map((d) => shape(d as StoreOrderRow & { _id: unknown })),
      };
    },
  },
  {
    name: "confirm_store_order",
    description:
      "OWNER ONLY. Move a STOREFRONT order to confirmed, delivered, or cancelled (by full id or short #XXXXXX). Confirming decrements stock ONCE (first confirm only) and is how the seller accepts the order — then tell the customer it is confirmed with the total. Cancelling never touches stock. Delivered is for after handoff.",
    scope: "owner",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string", description: "Full order id or short #XXXXXX." },
        status: { type: "string", description: "confirmed | delivered | cancelled." },
      },
      required: ["orderId", "status"],
      additionalProperties: false,
    },
    execute: async (args, ctx) => {
      await ensureMongo();
      const owner = await resolveScopeOwner(ctx.userId).catch(() => null);
      if (!owner) return { error: "Store is not linked to this line yet." };
      const next = toolArgs.asString(args.status).trim().toLowerCase();
      if (!["confirmed", "delivered", "cancelled"].includes(next)) {
        return { error: 'Status must be "confirmed", "delivered", or "cancelled".' };
      }
      const doc = await findOrder(owner, toolArgs.asString(args.orderId));
      if (!doc) return { error: "No store order matches that id." };
      const prev = String((doc as StoreOrderRow).status ?? "pending");
      if (prev === next) return { ...shape(doc as StoreOrderRow & { _id: unknown }), note: "Already in that status — stock untouched." };
      await StoreOrderView.updateOne(
        { _id: (doc as { _id: unknown })._id },
        { $set: { status: next, updatedAt: new Date() } },
      ).catch(() => null);
      let decremented = false;
      if (next === "confirmed" || next === "delivered") {
        decremented = await decrementOnce(owner, String((doc as { _id: unknown })._id), prev).catch(() => false);
      }
      const fresh = await StoreOrderView.findById((doc as { _id: unknown })._id).lean().catch(() => null);
      return {
        ...(fresh ? shape(fresh as StoreOrderRow & { _id: unknown }) : shape(doc as StoreOrderRow & { _id: unknown })),
        stockDecremented: decremented,
        next:
          next === "confirmed"
            ? "Tell the customer their order is confirmed with the total — ask for delivery details if missing."
            : next === "delivered"
              ? "Order marked delivered."
              : "Order cancelled — offer an alternative if they still want to buy.",
      };
    },
  },
];

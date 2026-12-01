import mongoose, { Schema, type Document } from "mongoose";

export type OrderStatus = "pending" | "confirmed" | "delivered" | "cancelled";

export interface OrderItemDoc {
  productId: string;
  name: string;
  price: number;
  qty: number;
  image: string;
}

export interface OrderDoc extends Document {
  ownerId: string;
  shopSlug: string;
  items: OrderItemDoc[];
  total: number;
  currency: string;
  customer: { name: string; phone: string; address: string; note: string };
  status: OrderStatus;
  channel: string;
  createdAt: Date;
  updatedAt: Date;
}

const OrderItemSchema = new Schema<OrderItemDoc>(
  {
    productId: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    image: { type: String, default: "" },
  },
  { _id: false },
);

const OrderSchema = new Schema<OrderDoc>(
  {
    ownerId: { type: String, required: true, index: true },
    shopSlug: { type: String, required: true, index: true },
    items: { type: [OrderItemSchema], required: true },
    total: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "NGN ₦" },
    customer: {
      name: { type: String, default: "", trim: true },
      phone: { type: String, default: "", trim: true },
      address: { type: String, default: "", trim: true },
      note: { type: String, default: "", trim: true },
    },
    status: {
      type: String,
      enum: ["pending", "confirmed", "delivered", "cancelled"],
      default: "pending",
      index: true,
    },
    channel: { type: String, default: "whatsapp" },
  },
  {
    timestamps: true,
    versionKey: false,
    // NOT "orders": the agent's legacy chat orders (CustomerOrder) already
    // own that collection with a different shape. Storefront orders live here.
    collection: "store_orders",
  },
);

OrderSchema.index({ ownerId: 1, createdAt: -1 });

export const Order =
  (mongoose.models.Order as mongoose.Model<OrderDoc> | undefined) ??
  mongoose.model<OrderDoc>("Order", OrderSchema);

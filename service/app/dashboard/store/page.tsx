import { redirect } from "next/navigation";

/**
 * Retired: the shelf IS the store. /dashboard/products is now "Your store"
 * (buyer-mirror grid + share + address + banner), so this address forwards.
 */
export default function StoreRedirect() {
  redirect("/dashboard/products");
}

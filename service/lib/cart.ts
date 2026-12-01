export type CartLine = {
  productId: string;
  name: string;
  price: number;
  qty: number;
  image: string;
};

export type Cart = Record<string, CartLine>;

const keyFor = (shopSlug: string) => `senap-cart-${shopSlug.toLowerCase()}`;

export function loadCart(shopSlug: string): Cart {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(keyFor(shopSlug));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Cart;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

export function saveCart(shopSlug: string, cart: Cart): void {
  try {
    window.localStorage.setItem(keyFor(shopSlug), JSON.stringify(cart));
  } catch {
    /* storage full/blocked — cart just won't persist */
  }
}

export function cartCount(cart: Cart): number {
  return Object.values(cart).reduce((n, l) => n + (l.qty || 0), 0);
}

export function cartTotal(cart: Cart): number {
  return Object.values(cart).reduce((n, l) => n + (l.price || 0) * (l.qty || 0), 0);
}

export function cartLines(cart: Cart): CartLine[] {
  return Object.values(cart);
}

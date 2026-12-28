import type { Restaurant } from "@/lib/api";

/** Matches the storefront's permitted menu choices without letting design change service rules. */
export function websiteOrderChoicesAvailable(
  restaurant: Pick<Restaurant, "pickup_enabled" | "delivery_enabled" | "scheduling_enabled" | "batch_fulfillment_enabled">,
  checkout: unknown,
): boolean {
  const locked = checkout && typeof checkout === "object" && "lock_order_type" in checkout && checkout.lock_order_type;
  const canChoose = restaurant.delivery_enabled ||
    (restaurant.pickup_enabled && restaurant.scheduling_enabled && !restaurant.batch_fulfillment_enabled);
  return Boolean((restaurant.batch_fulfillment_enabled || !locked) && canChoose);
}

export type OrderEntry = "menu" | "choice" | "modal";

/** Reads existing published flags in the same order as FoodyWeb, including old pages without flags. */
export function orderEntry(value: Record<string, unknown> = {}, available = true, bothModes = true): OrderEntry {
  if (!available) return "menu";
  if (bothModes && value.choose_before_menu === true) return "choice";
  return value.prompt_on_entry === false ? "menu" : "modal";
}

/** One editor action writes both legacy fields atomically without introducing a third setting. */
export function orderEntryFields(entry: OrderEntry) {
  return { choose_before_menu: entry === "choice", prompt_on_entry: entry === "modal" };
}

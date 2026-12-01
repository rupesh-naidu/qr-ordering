export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export type Membership = {
  restaurant_id: string;
  slug: string;
  name: string;
  role: "owner" | "waiter" | "kitchen";
};

export type Me = {
  id: string;
  email: string | null;
  can_create_restaurant: boolean;
  memberships: Membership[];
};

export type StaffMember = {
  user_id: string;
  email: string;
  role: "waiter" | "kitchen";
};

export type MenuIssue = { row: number | null; column: string | null; message: string };

export type MenuPlan = {
  dishes: { name: string; status: "new" | "changed" | "same"; changes: string[]; sizes: number }[];
  hidden: string[];
  summary: { new: number; changed: number; same: number; hidden: number; total: number };
};

export type MenuPreview = {
  ok: boolean;
  errors: MenuIssue[];
  warnings: MenuIssue[];
  plan: MenuPlan | null;
};

export type SavedMenu = {
  currency: string;
  dishes: {
    id: string;
    name: string;
    category: string;
    description: string | null;
    tags: string[];
    allergens: string[] | null;
    is_bestseller: boolean;
    is_available: boolean;
    variants: { label: string | null; price: number; is_available: boolean }[];
  }[];
};

export type TableInfo = { table_number: number; token: string; path: string };

export type GuestDish = {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  allergens: string[] | null; // null = unknown (ask staff), [] = none declared
  is_bestseller: boolean;
  variants: { id: string; label: string | null; price: number }[];
};

export type GuestMenu = {
  restaurant: { name: string; currency: string; is_open: boolean };
  table: number;
  categories: { name: string; dishes: GuestDish[] }[];
};

export type OrderStatus =
  | "placed" | "accepted" | "preparing" | "ready" | "served" | "declined" | "cancelled";

export type GuestOrder = {
  id: string;
  order_number: number;
  status: OrderStatus;
  table: number;
  restaurant: { name: string; slug: string; currency: string };
  note: string | null;
  edited_by_waiter: boolean;
  created_at: string;
  items: { name: string; label: string | null; quantity: number; price: number; note: string | null }[];
  total: number;
  timeline: { status: OrderStatus; at: string }[];
  can_cancel: boolean;
  edits: { text: string; at: string }[];
};

export type StaffOrder = {
  id: string;
  order_number: number;
  status: OrderStatus;
  table: number;
  note: string | null;
  edited_by_waiter: boolean;
  created_at: string;
  accepted_at: string | null;
  items: { variant_id: string; name: string; label: string | null; quantity: number; price: number; note: string | null }[];
  total: number;
};

export type Orderable = {
  items: { variant_id: string; dish: string; category: string; label: string | null; price: number }[];
};

export type StaffOrders = { currency: string; orders: StaffOrder[] };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Calls our FastAPI backend with the logged-in user's token. */
export async function apiFetch<T>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        // For file uploads the browser must set the Content-Type itself.
        ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        Authorization: `Bearer ${token}`,
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
  }

  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = body?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : res.status === 422
          ? "Please check what you typed."
          : "Something went wrong.";
    throw new ApiError(res.status, message);
  }
  return body as T;
}

/** Calls a public endpoint (no login). Used by the guest pages. */
export async function publicFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      cache: "no-store",
      ...init,
      headers: init.body ? { "Content-Type": "application/json", ...init.headers } : init.headers,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = body?.detail;
    throw new ApiError(
      res.status,
      typeof detail === "string" ? detail : res.status === 422 ? "Please check your order and try again." : "Something went wrong.",
    );
  }
  return body as T;
}

export function formatMoney(paise: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    }).format(paise / 100);
  } catch {
    return `${(paise / 100).toFixed(2)} ${currency}`;
  }
}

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

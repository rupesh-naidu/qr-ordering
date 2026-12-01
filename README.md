# QR Dine-in Ordering Platform

**Guests scan the QR code on their table, order from their phone, and watch the order move from the waiter to the kitchen to their table. No app, no account.**
Restaurants set themselves up from an Excel sheet in minutes.

<p>
  <img src="docs/screenshots/guest-menu.png" width="220" alt="Guest menu on a phone">
  <img src="docs/screenshots/guest-cart.png" width="220" alt="Cart">
  <img src="docs/screenshots/guest-order-status.png" width="220" alt="Live order tracking">
</p>

## The problem

In a busy dine-in restaurant, orders travel through a waiter's memory, a paper slip and a shout across the kitchen.
Items get missed, the kitchen cooks the same dish five separate times, and guests wait without knowing what is happening.
Small restaurants rarely fix this, because the tools that do are built for large chains: they need hardware, installation, contracts and staff training.

## What this project does differently

Most "QR menu" tools stop at showing a menu. Full restaurant software handles ordering but is heavy and expensive for a small place.
This project is a small, complete ordering flow built around a few deliberate choices:

| Common approach | This project |
|---|---|
| A QR code opens a static PDF or photo of the menu. The guest still calls the waiter. | The QR code opens a live menu where the guest orders, and the order reaches staff screens within seconds. |
| Orders go straight to the kitchen, so wrong or unavailable items are only discovered later. | **A waiter confirms first.** They can edit or decline, and the guest sees exactly what changed. Only then does the kitchen see it. |
| A changing order after cooking has started causes waste and arguments. | The order is **frozen once accepted**, enforced by the database, so the kitchen never cooks something that then changes. |
| The kitchen sees one ticket per order. | A **batch view** adds up everything in progress ("5 x Chicken Biryani Half") so cooks can prepare in batches. |
| Setting up a menu means a vendor onboarding call or typing every dish into a form. | The owner uploads an **Excel sheet**, sees a **preview of what will change**, then confirms. Dishes missing from a new file are hidden, not deleted, so history stays intact. |
| Allergen data is guessed or absent. | **Allergens are never guessed.** A blank cell means "unknown" and the guest sees "Allergens not listed. Please ask staff", which is different from "none". |
| One restaurant per installation. | **Multi-tenant from the start**: many restaurants share one deployment, fully separated by restaurant id and role checks. |
| Security is added at the end. | Rules live **in the database** (triggers, row-level security) and **on the server**, backed by a 204-test suite that attacks the API. |

## Who uses it

| Who | What they can do |
|---|---|
| **Guest** (no login) | Scan the table QR, search and filter the menu (vegetarian, categories), see allergens, order, track the order live, cancel while it is still waiting for staff |
| **Waiter** | See new orders, accept or decline, edit items before accepting, mark served |
| **Kitchen** | First-in-first-out queue (turns amber, then red when an order waits too long), start and finish cooking, notes in red, batch view |
| **Owner** | Upload the menu from Excel with a preview, manage tables and a printable QR sheet, add staff by email, regenerate a leaked QR |

**Order lifecycle:** `placed -> accepted -> preparing -> ready -> served`, with `declined` and `cancelled` as exits.

## Screenshots

| Waiter: new orders | Kitchen: queue | Kitchen: batch view |
|---|---|---|
| <img src="docs/screenshots/waiter-new-orders.png" width="300"> | <img src="docs/screenshots/kitchen-queue.png" width="300"> | <img src="docs/screenshots/kitchen-batch.png" width="300"> |

| Waiter edits an order | Owner dashboard | Printable QR sheet |
|---|---|---|
| <img src="docs/screenshots/waiter-edit-items.png" width="300"> | <img src="docs/screenshots/owner-dashboard.png" width="300"> | <img src="docs/screenshots/qr-sheet.png" width="300"> |

## Architecture

```mermaid
flowchart LR
    G["Guest phone<br/>(scans table QR)"] -->|"menu, place order,<br/>track, cancel"| FE
    S["Waiter / Kitchen / Owner<br/>(logged in)"] --> FE
    FE["Next.js on Vercel"] -->|"REST + login token"| API["FastAPI on Render<br/>checks role on every request"]
    FE -.->|"login"| AUTH["Supabase Auth"]
    FE -.->|"live change signal"| RT["Supabase Realtime"]
    API -->|"SQL"| DB[("Supabase Postgres<br/>rules, triggers, RLS")]
    DB -.-> RT
    AUTH -.->|"signs tokens"| API
```

- The **browser never writes to the database directly.** Every change goes through the API, which checks the
  caller's role for that restaurant.
- **Realtime is only a "something changed" signal.** The screens then re-read from the API, so the same permission
  checks apply, and a 15-second refresh covers a dropped connection.
- The guest has no login. Their **table QR holds a secret token**, and their **order id** is the key to view or cancel it.

### Data model

```mermaid
erDiagram
    restaurants ||--o{ restaurant_staff : "has"
    restaurants ||--o{ tables : "has"
    restaurants ||--o{ dishes : "has"
    dishes ||--|{ dish_variants : "sizes and prices"
    restaurants ||--o{ orders : "receives"
    tables ||--o{ orders : "placed from"
    orders ||--|{ order_items : "contains"
    orders ||--o{ order_item_edits : "waiter changes"
    orders ||--o{ order_events : "status history"
    restaurants ||--o{ menu_uploads : "import history"
```

Every table carries the `restaurant_id`, so restaurants are fully separated (multi-tenant).

## Tech stack

Next.js 16 (React 19, TypeScript, Tailwind 4) on Vercel · FastAPI and psycopg connection pool on Render (Docker) ·
Supabase Postgres, Auth and Realtime · Docker Compose for local development · pytest · Playwright for browser checks.

## Testing and security

- **204 automated tests** (pytest, real Postgres): ordering rules, menu import, race conditions, permissions and attacker-style tests.
- The security suite covers: every route is locked unless deliberately public (a meta-test fails if someone adds an unlocked route),
  every role against every restaurant route, cross-restaurant access attempts, hostile input (SQL injection text, script tags, hidden NUL
  characters), secret leakage, and CORS. It found two real bugs (NUL characters crashing the server, missing safety headers), both fixed.
- **Invite-only owners:** anyone can sign up (staff must), but only emails on an owner invite list can create a restaurant. The server enforces it, and the list is not readable from the browser.
- Safety headers on the API and the website (`nosniff`, `no-referrer`, `X-Frame-Options: DENY`, no caching of API answers).
- Rules checked by hand against deliberately broken code: the tests fail when a rule is removed.

## Run it locally

You need Docker Desktop and Node.js 20+.

```bash
git clone <this-repo>
cd qr-ordering
docker compose up --build          # Postgres + API on http://localhost:8000
docker compose exec backend python -m pytest -q     # 204 passed
```

Frontend (second terminal):

```bash
cd frontend
npm install
# create frontend/.env.local with the three NEXT_PUBLIC_ values from the table below
npm run dev                        # http://localhost:3000
```

Environment variables:

| Where | Name | Purpose |
|---|---|---|
| Backend | `DATABASE_URL` | Postgres connection (Supabase session pooler in production) |
| Backend | `SUPABASE_URL` | Used to verify login tokens |
| Backend | `CORS_ORIGINS` | The website address allowed to call the API |
| Frontend | `NEXT_PUBLIC_API_URL` | Where the API lives |
| Frontend | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Login and live updates |

To try it: sign up, add your email to the owner invite list (`insert into owner_invites (email) values ('you@example.com');` in the SQL editor), create a restaurant, download the menu template, upload it, set up tables, print the QR sheet, and scan one.
A sample menu is in `sample/`.

## Project layout

```
db/            schema, seed data, migrations, SQL tests for the order rules and row-level security
backend/       FastAPI app (routes for guests, staff, menu import, tables) and the pytest suite
frontend/      Next.js app (guest menu and order pages, waiter, kitchen, owner dashboard, print sheet)
sample/        example Excel menus (one valid, one with deliberate mistakes)
docs/          screenshots and the archived day-by-day build notes
```

## Known limits (and what I would do next)

- Payment is at the counter, so there is no online payment. Adding Razorpay or Stripe would be the next step.
- One owner per restaurant and no multi-branch support. New owners are approved by hand (an invite list in the database), with no self-service onboarding yet.
- Ordering has no CAPTCHA or per-IP limit beyond the per-table cap, and there is no Content-Security-Policy yet.
- Free-tier hosting sleeps when idle, so the first request after a quiet spell can take up to a minute.
- Next ideas: sales analytics (best sellers, busy hours) on top of the order history, and push notifications for staff.

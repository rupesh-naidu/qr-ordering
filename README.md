# QR Dine-in Ordering Platform

Multi-restaurant web app. A customer scans the table QR, sees that restaurant's menu, orders from the menu or a read-only AI bot, and a waiter confirms the order at the table before it reaches the kitchen.

**Stack:** Next.js (Vercel) · FastAPI (Render) · Supabase Postgres, Auth, Realtime · Groq or Gemini (swappable)

**Order lifecycle:** `placed → accepted → preparing → ready → served` (side exits: `declined`, `cancelled`). The waiter can edit items while `placed`. After `accepted` the order is frozen.

---

## Day 1: foundation

### Folder layout

```
qr-ordering/
├── docker-compose.yml        # Postgres + backend for local development
├── .env.example
├── db/
│   ├── schema.sql            # all tables, order-number function, freeze + transition rules
│   ├── seed.sql              # two sample restaurants with different menus
│   └── smoke_test.sql        # proves the rules work (rolls back, leaves no data)
├── backend/                  # FastAPI
│   ├── app/{main,config,db}.py
│   └── tests/test_health.py
├── frontend_overrides/
│   └── page.tsx              # replaces the default Next.js home page (step 4)
└── frontend/                 # you create this in step 4
```

### Step 0: install and sign up (about 30 minutes)

Install: Git, Docker Desktop, Node.js 20+, Python 3.11+ (only needed if you run the backend outside Docker).
Create free accounts: GitHub, Supabase, Vercel, Render. (Groq / Google AI Studio keys can wait until Day 10.)

### Step 1: put it in Git

```bash
cd qr-ordering
git init
git add .
git commit -m "Day 1: database schema, backend skeleton, docker compose"
```

Create an empty repo on GitHub, then follow its "push an existing repository" instructions.

### Step 2: start the database and backend

```bash
docker compose up --build
```

First start takes a few minutes. Docker runs `schema.sql` and `seed.sql` automatically the first time the database is created.

Check it in a second terminal:

```bash
curl http://localhost:8000/health
# {"status":"ok"}

curl http://localhost:8000/health/db
# {"status":"ok","database":"PostgreSQL 16...","restaurants":2,"missing_tables":[]}
```

Run the checks:

```bash
docker compose exec backend pytest -q                                   # 2 passed
docker compose exec db psql -U postgres -d qrorder -f /smoke_test.sql   # ALL SMOKE TESTS PASSED
```

Want a fresh database? `docker compose down -v`, then `docker compose up`.

### Step 3: look around the data

```bash
docker compose exec db psql -U postgres -d qrorder
```

```sql
select slug, name from restaurants;

select d.name, v.label, v.price / 100.0 as rupees
from dishes d join dish_variants v on v.dish_id = d.id
where d.restaurant_id = '11111111-1111-1111-1111-111111111111'
order by d.name, v.price;
```

### Step 4: frontend hello-world

```bash
npx create-next-app@latest frontend --ts --tailwind --eslint --app --src-dir --import-alias "@/*"
cp frontend_overrides/page.tsx frontend/src/app/page.tsx
echo "NEXT_PUBLIC_API_URL=http://localhost:8000" > frontend/.env.local
cd frontend && npm run dev
```

Open http://localhost:3000. You should see two green ticks: backend running, database connected with 2 restaurants.

### Step 5: Supabase project (the hosted database)

1. supabase.com → New project. Pick the region closest to you, save the database password in a password manager.
2. SQL Editor → paste all of `db/schema.sql` → Run. Then paste `db/seed.sql` → Run.
3. Table Editor should show 12 tables, and `restaurants` should have 2 rows.
4. Do **not** commit keys. Day 2 wires the connection string into the deployed backend.

### Done when

- [ ] `curl localhost:8000/health/db` returns `"status":"ok"` and 2 restaurants
- [ ] `pytest` shows 2 passed
- [ ] smoke test prints `ALL SMOKE TESTS PASSED`
- [ ] http://localhost:3000 shows two green ticks
- [ ] Supabase has the 12 tables and sample data
- [ ] Everything is committed and pushed to GitHub

---

## What the database already enforces (so bugs in app code can't break it)

| Rule | How |
|---|---|
| Order numbers are sequential per restaurant per day, even for simultaneous orders | `next_order_number()` uses an upsert that locks the counter row. Tested with 40 simultaneous calls: numbers 1 to 40, no duplicates |
| Only legal status changes | Trigger rejects anything outside `placed → accepted/declined/cancelled`, `accepted → preparing → ready → served` |
| Frozen after accept | Trigger rejects inserting, editing or deleting `order_items` unless the order is `placed` |
| Cancel vs accept race | Backend uses `update ... where status = 'placed'`. Whoever runs second matches zero rows |
| Every status change is logged | Trigger writes to `order_events` automatically |
| One owner per restaurant | `restaurants.owner_id` is unique |
| Prices never drift | Integer paise; `price_at_order` and dish name are copied into each order item |
| Unknown allergens are not "no allergens" | `dishes.allergens` is `NULL` when unknown. The bot must say "ask staff" |

## Coming next

- **Day 2:** deploy to Vercel and Render, Supabase Auth, role policies (row-level security), foreign keys to `auth.users`
- **Day 3:** Excel menu import with a validation preview

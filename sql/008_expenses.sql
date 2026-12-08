-- =========================================================
-- star-trip 第八步：帳本（記帳、分帳、還款紀錄）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- 每趟航程的結算幣別（分帳最後都換算成這個幣別）
alter table public.trips add column if not exists base_currency text not null default 'TWD' check (base_currency ~ '^[A-Z]{3}$');
grant update (base_currency) on public.trips to authenticated;

-- 一筆花費
-- rate：1 單位「這筆的幣別」等於多少「結算幣別」
-- split_mode：equal 平均（shares 裡的人各 1）、amount 指定金額（以這筆的幣別）、shares 份數、personal 個人花費（只有自己看得到，不算分帳）
-- shares：{ "成員 id": 數值 }
create table if not exists public.expenses (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 60),
  amount      numeric(14, 2) not null check (amount > 0),
  currency    text not null check (currency ~ '^[A-Z]{3}$'),
  rate        numeric(18, 8) not null check (rate > 0),
  category    text not null default 'other' check (category in ('food', 'transport', 'stay', 'ticket', 'shopping', 'other')),
  day         int check (day between 1 and 60),
  paid_by     uuid not null references public.profiles(id) on delete cascade,
  split_mode  text not null default 'equal' check (split_mode in ('equal', 'amount', 'shares', 'personal')),
  shares      jsonb not null default '{}'::jsonb,
  note        text check (char_length(note) <= 300),
  created_by  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists expenses_trip_idx on public.expenses (trip_id, created_at);
alter table public.expenses enable row level security;

-- 成員都看得到分帳的花費；個人花費只有記的人自己看得到
drop policy if exists "expenses_select" on public.expenses;
create policy "expenses_select" on public.expenses for select to authenticated
  using (public.is_member(trip_id) and (split_mode <> 'personal' or created_by = auth.uid()));
-- 所有成員都能記帳；付款人必須是這趟的成員；個人花費的付款人只能是自己
drop policy if exists "expenses_insert" on public.expenses;
create policy "expenses_insert" on public.expenses for insert to authenticated
  with check (created_by = auth.uid() and public.is_member(trip_id)
    and exists (select 1 from public.trip_members m where m.trip_id = expenses.trip_id and m.user_id = paid_by)
    and (split_mode <> 'personal' or paid_by = auth.uid()));
-- 自己記的可以改；自己記的或團主可以刪
drop policy if exists "expenses_update" on public.expenses;
create policy "expenses_update" on public.expenses for update to authenticated
  using (created_by = auth.uid())
  with check (created_by = auth.uid()
    and exists (select 1 from public.trip_members m where m.trip_id = expenses.trip_id and m.user_id = paid_by)
    and (split_mode <> 'personal' or paid_by = auth.uid()));
drop policy if exists "expenses_delete" on public.expenses;
create policy "expenses_delete" on public.expenses for delete to authenticated
  using (created_by = auth.uid() or public.trip_role(trip_id) = 'owner');

revoke all on public.expenses from anon;
grant select, insert, delete on public.expenses to authenticated;
grant update (title, amount, currency, rate, category, day, paid_by, split_mode, shares, note, updated_at) on public.expenses to authenticated;

-- 還款紀錄：A 還給 B 多少（結算幣別）
create table if not exists public.settlements (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  from_user   uuid not null references public.profiles(id) on delete cascade,
  to_user     uuid not null references public.profiles(id) on delete cascade,
  amount      numeric(14, 2) not null check (amount > 0),
  created_by  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  check (from_user <> to_user)
);
create index if not exists settlements_trip_idx on public.settlements (trip_id, created_at);
alter table public.settlements enable row level security;
drop policy if exists "settlements_select" on public.settlements;
create policy "settlements_select" on public.settlements for select to authenticated
  using (public.is_member(trip_id));
-- 還錢的人或收錢的人都可以記一筆
drop policy if exists "settlements_insert" on public.settlements;
create policy "settlements_insert" on public.settlements for insert to authenticated
  with check (created_by = auth.uid() and public.is_member(trip_id) and auth.uid() in (from_user, to_user)
    and exists (select 1 from public.trip_members m where m.trip_id = settlements.trip_id and m.user_id = from_user)
    and exists (select 1 from public.trip_members m where m.trip_id = settlements.trip_id and m.user_id = to_user));
drop policy if exists "settlements_delete" on public.settlements;
create policy "settlements_delete" on public.settlements for delete to authenticated
  using (created_by = auth.uid() or public.trip_role(trip_id) = 'owner');
revoke all on public.settlements from anon;
grant select, insert, delete on public.settlements to authenticated;

-- 即時同步
do $$
begin
  begin alter publication supabase_realtime add table public.expenses; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.settlements; exception when duplicate_object then null; end;
end $$;

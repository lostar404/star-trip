-- =========================================================
-- star-trip 第三步：行程景點、即時同步、天數
-- 在 Supabase 的 SQL Editor 開一個新查詢，貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- 沒有填日期的航程，可以自己設定天數
alter table public.trips add column if not exists day_count int not null default 1
  check (day_count between 1 and 60);
grant update (day_count) on public.trips to authenticated;

-- 行程裡的每一個景點（一張卡片）
create table if not exists public.trip_items (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  day         int not null default 1 check (day between 1 and 60),
  position    double precision not null default 0,        -- 同一天裡的排序，數字小的在前面
  time        text check (time is null or time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  title       text not null check (char_length(title) between 1 and 60),
  place       text check (place is null or char_length(place) <= 120),   -- 用來開 Google Maps 的地點
  note        text check (note is null or char_length(note) <= 500),
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at  timestamptz not null default now()
);
create index if not exists trip_items_trip_idx on public.trip_items(trip_id, day, position);
alter table public.trip_items enable row level security;

-- 成員都能看；團主和船員可以新增、修改、刪除；乘客只能看
drop policy if exists "items_select" on public.trip_items;
create policy "items_select" on public.trip_items for select to authenticated
  using (public.is_member(trip_id));
drop policy if exists "items_insert" on public.trip_items;
create policy "items_insert" on public.trip_items for insert to authenticated
  with check (public.trip_role(trip_id) in ('owner', 'crew'));
drop policy if exists "items_update" on public.trip_items;
create policy "items_update" on public.trip_items for update to authenticated
  using (public.trip_role(trip_id) in ('owner', 'crew'))
  with check (public.trip_role(trip_id) in ('owner', 'crew'));
drop policy if exists "items_delete" on public.trip_items;
create policy "items_delete" on public.trip_items for delete to authenticated
  using (public.trip_role(trip_id) in ('owner', 'crew'));

revoke all on public.trip_items from anon;
grant select, insert, delete on public.trip_items to authenticated;
grant update (day, position, time, title, place, note, updated_at) on public.trip_items to authenticated;

-- 開啟即時同步：朋友改了行程、航程資料或成員，你的畫面會馬上更新
do $$
begin
  begin alter publication supabase_realtime add table public.trip_items; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.trips; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.trip_members; exception when duplicate_object then null; end;
end $$;

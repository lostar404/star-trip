-- =========================================================
-- star-trip 第十一步：行前清單、加入審核（團主同意才能加入）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- ---------- 行前清單 ----------
-- 每趟航程一份共用清單；所有成員都能新增、打勾、修改、刪除；可以指定誰負責
create table if not exists public.checklist_items (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 80),
  done        boolean not null default false,
  assignee    uuid references public.profiles(id) on delete set null,
  position    double precision not null default 0,
  created_by  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists checklist_trip_idx on public.checklist_items (trip_id, position);
alter table public.checklist_items enable row level security;
drop policy if exists "check_select" on public.checklist_items;
create policy "check_select" on public.checklist_items for select to authenticated using (public.is_member(trip_id));
drop policy if exists "check_insert" on public.checklist_items;
create policy "check_insert" on public.checklist_items for insert to authenticated
  with check (created_by = auth.uid() and public.is_member(trip_id)
    and (assignee is null or exists (select 1 from public.trip_members m where m.trip_id = checklist_items.trip_id and m.user_id = assignee)));
drop policy if exists "check_update" on public.checklist_items;
create policy "check_update" on public.checklist_items for update to authenticated
  using (public.is_member(trip_id))
  with check (public.is_member(trip_id)
    and (assignee is null or exists (select 1 from public.trip_members m where m.trip_id = checklist_items.trip_id and m.user_id = assignee)));
drop policy if exists "check_delete" on public.checklist_items;
create policy "check_delete" on public.checklist_items for delete to authenticated using (public.is_member(trip_id));
revoke all on public.checklist_items from anon;
grant select, insert, delete on public.checklist_items to authenticated;
grant update (title, done, assignee, position, updated_at) on public.checklist_items to authenticated;

-- ---------- 加入審核 ----------
alter table public.trips add column if not exists join_approval boolean not null default false;
grant update (join_approval) on public.trips to authenticated;

-- 加入申請：申請人看得到自己的；團主看得到自己航程的
create table if not exists public.join_requests (
  trip_id     uuid not null references public.trips(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  trip_name   text not null,
  created_at  timestamptz not null default now(),
  primary key (trip_id, user_id)
);
alter table public.join_requests enable row level security;
drop policy if exists "req_select" on public.join_requests;
create policy "req_select" on public.join_requests for select to authenticated
  using (user_id = auth.uid() or public.trip_role(trip_id) = 'owner');
-- 申請人可以取消；團主可以拒絕（新增只能透過 join_trip）
drop policy if exists "req_delete" on public.join_requests;
create policy "req_delete" on public.join_requests for delete to authenticated
  using (user_id = auth.uid() or public.trip_role(trip_id) = 'owner');
revoke all on public.join_requests from anon;
grant select, delete on public.join_requests to authenticated;

-- 申請中的雙方（申請人和團主）可以互相看到暱稱和頭像
create or replace function public.shares_request(other uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from join_requests r where
    (r.user_id = other and public.trip_role(r.trip_id) = 'owner') or
    (r.user_id = auth.uid() and exists (select 1 from trips t where t.id = r.trip_id and t.owner_id = other)))
$$;
drop policy if exists "profiles_select_requests" on public.profiles;
create policy "profiles_select_requests" on public.profiles for select to authenticated using (public.shares_request(id));

-- 用邀請碼加入：航程開啟審核時，改成送出申請（回傳 PENDING 錯誤讓 App 顯示「等待團主同意」）
create or replace function public.join_trip(p_code text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare inv trip_invites%rowtype; n int; t trips%rowtype;
begin
  if auth.uid() is null then raise exception 'NOT_SIGNED_IN'; end if;
  select * into inv from trip_invites where code = p_code;
  if not found then raise exception 'INVALID_CODE'; end if;
  if inv.expires_at < now() then raise exception 'EXPIRED'; end if;
  if exists (select 1 from trip_members where trip_id = inv.trip_id and user_id = auth.uid()) then
    return inv.trip_id;
  end if;
  select count(*) into n from trip_members where trip_id = inv.trip_id;
  if inv.max_members is not null and n >= inv.max_members then raise exception 'FULL'; end if;
  select * into t from trips where id = inv.trip_id;
  if t.join_approval then
    insert into join_requests (trip_id, user_id, trip_name) values (t.id, auth.uid(), t.name)
      on conflict (trip_id, user_id) do nothing;
    raise exception 'PENDING';
  end if;
  insert into trip_members (trip_id, user_id, role) values (inv.trip_id, auth.uid(), 'crew');
  return inv.trip_id;
end $$;

-- 團主同意或拒絕
create or replace function public.answer_request(p_trip uuid, p_user uuid, p_ok boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare n int; cap int;
begin
  if public.trip_role(p_trip) <> 'owner' then raise exception 'NOT_OWNER'; end if;
  if not exists (select 1 from join_requests where trip_id = p_trip and user_id = p_user) then return; end if;
  if p_ok then
    select count(*) into n from trip_members where trip_id = p_trip;
    select max_members into cap from trip_invites where trip_id = p_trip;
    if cap is not null and n >= cap then raise exception 'FULL'; end if;
    insert into trip_members (trip_id, user_id, role) values (p_trip, p_user, 'crew') on conflict do nothing;
  end if;
  delete from join_requests where trip_id = p_trip and user_id = p_user;
end $$;
revoke all on function public.answer_request(uuid, uuid, boolean) from public, anon;
grant execute on function public.answer_request(uuid, uuid, boolean) to authenticated;

-- 即時同步
do $$
begin
  begin alter publication supabase_realtime add table public.checklist_items; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.join_requests; exception when duplicate_object then null; end;
end $$;

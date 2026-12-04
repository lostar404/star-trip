-- =========================================================
-- star-trip 第一版資料庫結構
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- ---------- 資料表 ----------

-- 使用者公開資料（暱稱、頭像顏色）
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  nickname    text not null check (char_length(nickname) between 1 and 20),
  color       text not null default '#B9AEFF' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at  timestamptz not null default now()
);

-- 航程（一張機票）
create table if not exists public.trips (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(name) between 1 and 40),
  from_code     text not null default 'TPE' check (from_code ~ '^[A-Z]{3}$'),
  to_code       text not null check (to_code ~ '^[A-Z]{3}$'),
  start_date    date,
  end_date      date,
  color         text not null default '#FFC861' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  owner_id      uuid not null references public.profiles(id) on delete cascade,
  completed_at  timestamptz,
  created_at    timestamptz not null default now(),
  check (start_date is null or end_date is null or end_date >= start_date)
);

-- 航程成員
create table if not exists public.trip_members (
  trip_id    uuid not null references public.trips(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  role       text not null default 'crew' check (role in ('owner', 'crew', 'passenger')),
  joined_at  timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index if not exists trip_members_user_idx on public.trip_members(user_id);

-- 邀請碼（每趟航程一組，6 位數字）
create table if not exists public.trip_invites (
  trip_id      uuid primary key references public.trips(id) on delete cascade,
  code         text not null unique check (code ~ '^[0-9]{6}$'),
  expires_at   timestamptz not null default now() + interval '7 days',
  max_members  int check (max_members is null or max_members between 2 and 50),
  created_at   timestamptz not null default now()
);

alter table public.profiles     enable row level security;
alter table public.trips        enable row level security;
alter table public.trip_members enable row level security;
alter table public.trip_invites enable row level security;

-- ---------- 權限判斷用的小工具 ----------

-- 我是不是這趟航程的成員
create or replace function public.is_member(t uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from trip_members where trip_id = t and user_id = auth.uid());
$$;

-- 我在這趟航程的身份（不是成員就回傳 null）
create or replace function public.trip_role(t uuid)
returns text language sql stable security definer set search_path = public as $$
  select role from trip_members where trip_id = t and user_id = auth.uid();
$$;

-- 我跟這個人是不是有一起參加某趟航程
create or replace function public.shares_trip(other uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from trip_members a
    join trip_members b on a.trip_id = b.trip_id
    where a.user_id = auth.uid() and b.user_id = other
  );
$$;

-- ---------- 權限規則（RLS） ----------

drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_trip(id));
drop policy if exists "profiles_insert" on public.profiles;
create policy "profiles_insert" on public.profiles for insert to authenticated
  with check (id = auth.uid());
drop policy if exists "profiles_update" on public.profiles;
create policy "profiles_update" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "trips_select" on public.trips;
create policy "trips_select" on public.trips for select to authenticated
  using (public.is_member(id));
drop policy if exists "trips_update" on public.trips;
create policy "trips_update" on public.trips for update to authenticated
  using (public.trip_role(id) in ('owner', 'crew'))
  with check (public.trip_role(id) in ('owner', 'crew'));
drop policy if exists "trips_delete" on public.trips;
create policy "trips_delete" on public.trips for delete to authenticated
  using (owner_id = auth.uid());

drop policy if exists "members_select" on public.trip_members;
create policy "members_select" on public.trip_members for select to authenticated
  using (public.is_member(trip_id));
-- 團主可以調整其他人的身份（不能把人改成團主）
drop policy if exists "members_update" on public.trip_members;
create policy "members_update" on public.trip_members for update to authenticated
  using (public.trip_role(trip_id) = 'owner' and user_id <> auth.uid())
  with check (role in ('crew', 'passenger'));
-- 自己可以退出（團主不行）；團主可以移除其他人
drop policy if exists "members_delete" on public.trip_members;
create policy "members_delete" on public.trip_members for delete to authenticated
  using (
    (user_id = auth.uid() and role <> 'owner')
    or (public.trip_role(trip_id) = 'owner' and user_id <> auth.uid())
  );

-- 邀請碼只有團主看得到
drop policy if exists "invites_select" on public.trip_invites;
create policy "invites_select" on public.trip_invites for select to authenticated
  using (public.trip_role(trip_id) = 'owner');

-- ---------- 功能（RPC） ----------

-- 產生一組沒被用過的 6 位數字邀請碼
create or replace function public.new_invite_code()
returns text language plpgsql volatile security definer set search_path = public as $$
declare c text;
begin
  loop
    c := lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from trip_invites where code = c);
  end loop;
  return c;
end $$;

-- 建立航程：同時把自己設成團主、產生邀請碼
create or replace function public.create_trip(
  p_name text, p_from text, p_to text, p_start date, p_end date, p_color text
) returns table (trip_id uuid, code text)
language plpgsql volatile security definer set search_path = public as $$
declare t uuid; c text;
begin
  if auth.uid() is null then raise exception 'NOT_SIGNED_IN'; end if;
  insert into trips (name, from_code, to_code, start_date, end_date, color, owner_id)
    values (trim(p_name), upper(p_from), upper(p_to), p_start, p_end, p_color, auth.uid())
    returning id into t;
  insert into trip_members (trip_id, user_id, role) values (t, auth.uid(), 'owner');
  c := new_invite_code();
  insert into trip_invites (trip_id, code) values (t, c);
  return query select t, c;
end $$;

-- 重新產生邀請碼（舊碼立刻失效），並重設 7 天期限
create or replace function public.regenerate_invite(p_trip uuid)
returns text language plpgsql volatile security definer set search_path = public as $$
declare c text;
begin
  if trip_role(p_trip) is distinct from 'owner' then raise exception 'NOT_OWNER'; end if;
  c := new_invite_code();
  update trip_invites set code = c, expires_at = now() + interval '7 days' where trip_id = p_trip;
  return c;
end $$;

-- 設定人數上限（null = 不限）
create or replace function public.set_invite_limit(p_trip uuid, p_max int)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if trip_role(p_trip) is distinct from 'owner' then raise exception 'NOT_OWNER'; end if;
  update trip_invites set max_members = p_max where trip_id = p_trip;
end $$;

-- 輸入邀請碼後先預覽：航程名稱、團主
create or replace function public.preview_invite(p_code text)
returns table (trip_id uuid, name text, from_code text, to_code text,
               start_date date, end_date date, color text, owner_nickname text,
               member_count int, already_member boolean)
language plpgsql stable security definer set search_path = public as $$
declare inv trip_invites%rowtype;
begin
  if auth.uid() is null then raise exception 'NOT_SIGNED_IN'; end if;
  select * into inv from trip_invites where code = p_code;
  if not found then raise exception 'INVALID_CODE'; end if;
  if inv.expires_at < now() then raise exception 'EXPIRED'; end if;
  return query
    select t.id, t.name, t.from_code, t.to_code, t.start_date, t.end_date, t.color, p.nickname,
           (select count(*)::int from trip_members m where m.trip_id = t.id),
           exists (select 1 from trip_members m where m.trip_id = t.id and m.user_id = auth.uid())
    from trips t join profiles p on p.id = t.owner_id
    where t.id = inv.trip_id;
end $$;

-- 用邀請碼加入航程
create or replace function public.join_trip(p_code text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare inv trip_invites%rowtype; n int;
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
  insert into trip_members (trip_id, user_id, role) values (inv.trip_id, auth.uid(), 'crew');
  return inv.trip_id;
end $$;

-- ---------- 開放給 App 使用的權限 ----------

revoke all on public.profiles, public.trips, public.trip_members, public.trip_invites from anon;

grant select, insert on public.profiles to authenticated;
grant update (nickname, color) on public.profiles to authenticated;

grant select, delete on public.trips to authenticated;
grant update (name, from_code, to_code, start_date, end_date, color, completed_at) on public.trips to authenticated;

grant select, delete on public.trip_members to authenticated;
grant update (role) on public.trip_members to authenticated;

grant select on public.trip_invites to authenticated;

revoke execute on function public.is_member(uuid), public.trip_role(uuid), public.shares_trip(uuid),
  public.new_invite_code(), public.create_trip(text, text, text, date, date, text),
  public.regenerate_invite(uuid), public.set_invite_limit(uuid, int),
  public.preview_invite(text), public.join_trip(text) from public, anon;

grant execute on function public.is_member(uuid), public.trip_role(uuid), public.shares_trip(uuid),
  public.create_trip(text, text, text, date, date, text),
  public.regenerate_invite(uuid), public.set_invite_limit(uuid, int),
  public.preview_invite(text), public.join_trip(text) to authenticated;

-- =========================================================
-- star-trip 第四步：旅行紀錄（照片＋文字，可以掛在景點上）、愛心、留言
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- 一則紀錄：屬於某一天，可以選擇掛在某個景點上（景點刪掉後紀錄還在）
-- photos 是照片在 Storage 裡的路徑清單（大圖），縮圖路徑是把 .jpg 換成 _t.jpg
create table if not exists public.memories (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  item_id     uuid references public.trip_items(id) on delete set null,
  day         int  not null default 1 check (day between 1 and 60),
  body        text check (char_length(body) <= 1000),
  photos      text[] not null default '{}' check (cardinality(photos) <= 9),
  created_by  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (coalesce(char_length(body), 0) > 0 or cardinality(photos) > 0)
);
create index if not exists memories_trip_idx on public.memories (trip_id, day, created_at);
alter table public.memories enable row level security;

-- 成員都看得到；團主和船員可以新增；自己的可以改；自己的或團主可以刪
drop policy if exists "memories_select" on public.memories;
create policy "memories_select" on public.memories for select to authenticated
  using (public.is_member(trip_id));
drop policy if exists "memories_insert" on public.memories;
create policy "memories_insert" on public.memories for insert to authenticated
  with check (created_by = auth.uid() and public.trip_role(trip_id) in ('owner', 'crew'));
drop policy if exists "memories_update" on public.memories;
create policy "memories_update" on public.memories for update to authenticated
  using (created_by = auth.uid() and public.trip_role(trip_id) in ('owner', 'crew'))
  with check (created_by = auth.uid());
drop policy if exists "memories_delete" on public.memories;
create policy "memories_delete" on public.memories for delete to authenticated
  using (created_by = auth.uid() or public.trip_role(trip_id) = 'owner');

revoke all on public.memories from anon;
grant select, insert, delete on public.memories to authenticated;
grant update (item_id, day, body, photos, updated_at) on public.memories to authenticated;

-- 愛心：每人每則一顆，所有成員都能按
create table if not exists public.memory_likes (
  memory_id  uuid not null references public.memories(id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  trip_id    uuid not null references public.trips(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (memory_id, user_id)
);
alter table public.memory_likes enable row level security;
drop policy if exists "likes_select" on public.memory_likes;
create policy "likes_select" on public.memory_likes for select to authenticated
  using (public.is_member(trip_id));
drop policy if exists "likes_insert" on public.memory_likes;
create policy "likes_insert" on public.memory_likes for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(trip_id)
    and exists (select 1 from public.memories m where m.id = memory_id and m.trip_id = memory_likes.trip_id));
drop policy if exists "likes_delete" on public.memory_likes;
create policy "likes_delete" on public.memory_likes for delete to authenticated
  using (user_id = auth.uid());
revoke all on public.memory_likes from anon;
grant select, insert, delete on public.memory_likes to authenticated;

-- 留言：所有成員都能留；自己的或團主可以刪
create table if not exists public.memory_comments (
  id         uuid primary key default gen_random_uuid(),
  memory_id  uuid not null references public.memories(id) on delete cascade,
  trip_id    uuid not null references public.trips(id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists comments_memory_idx on public.memory_comments (memory_id, created_at);
alter table public.memory_comments enable row level security;
drop policy if exists "comments_select" on public.memory_comments;
create policy "comments_select" on public.memory_comments for select to authenticated
  using (public.is_member(trip_id));
drop policy if exists "comments_insert" on public.memory_comments;
create policy "comments_insert" on public.memory_comments for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(trip_id)
    and exists (select 1 from public.memories m where m.id = memory_id and m.trip_id = memory_comments.trip_id));
drop policy if exists "comments_delete" on public.memory_comments;
create policy "comments_delete" on public.memory_comments for delete to authenticated
  using (user_id = auth.uid() or public.trip_role(trip_id) = 'owner');
revoke all on public.memory_comments from anon;
grant select, insert, delete on public.memory_comments to authenticated;

-- 照片檔案：私人資料夾，路徑格式 <航程 id>/<上傳者 id>/<紀錄 id>/<編號>.jpg（縮圖 _t.jpg）
-- 單檔上限 3 MB，只收 JPEG（手機端會先壓縮好再上傳）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('memories', 'memories', false, 3145728, array['image/jpeg'])
  on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 從檔案路徑取出航程 id；格式不對就回傳 null（避免轉型錯誤）
create or replace function public.path_trip(p text)
returns uuid language sql immutable as $$
  select case when split_part(p, '/', 1) ~ '^[0-9a-f-]{36}$' then split_part(p, '/', 1)::uuid end
$$;

drop policy if exists "memories_files_select" on storage.objects;
create policy "memories_files_select" on storage.objects for select to authenticated
  using (bucket_id = 'memories' and public.is_member(public.path_trip(name)));
drop policy if exists "memories_files_insert" on storage.objects;
create policy "memories_files_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'memories' and split_part(name, '/', 2) = auth.uid()::text
    and public.trip_role(public.path_trip(name)) in ('owner', 'crew'));
drop policy if exists "memories_files_delete" on storage.objects;
create policy "memories_files_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'memories' and (split_part(name, '/', 2) = auth.uid()::text
    or public.trip_role(public.path_trip(name)) = 'owner'));

-- 即時同步：朋友新增紀錄、按愛心、留言，畫面馬上更新
do $$
begin
  begin alter publication supabase_realtime add table public.memories; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.memory_likes; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.memory_comments; exception when duplicate_object then null; end;
end $$;

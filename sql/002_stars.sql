-- =========================================================
-- star-trip 第二步：星星（每個人為每趟旅程畫一顆）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- 每個人、每趟旅程一顆星星；thumb 是存錢筒裡顯示的小縮圖
create table if not exists public.stars (
  trip_id     uuid not null references public.trips(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  thumb       text not null check (char_length(thumb) < 200000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (trip_id, user_id)
);
alter table public.stars enable row level security;

-- 只能看、改自己的星星，而且必須是這趟航程的成員
drop policy if exists "stars_select" on public.stars;
create policy "stars_select" on public.stars for select to authenticated
  using (user_id = auth.uid());
drop policy if exists "stars_insert" on public.stars;
create policy "stars_insert" on public.stars for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(trip_id));
drop policy if exists "stars_update" on public.stars;
create policy "stars_update" on public.stars for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "stars_delete" on public.stars;
create policy "stars_delete" on public.stars for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.stars from anon;
grant select, insert, update, delete on public.stars to authenticated;

-- 星星正面、背面的原始畫布圖片（重新塗色時讀回來）
-- 路徑格式：<使用者 id>/<航程 id>/front.png、back.png
insert into storage.buckets (id, name, public)
  values ('stars', 'stars', false)
  on conflict (id) do nothing;

drop policy if exists "stars_files_select" on storage.objects;
create policy "stars_files_select" on storage.objects for select to authenticated
  using (bucket_id = 'stars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "stars_files_insert" on storage.objects;
create policy "stars_files_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'stars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "stars_files_update" on storage.objects;
create policy "stars_files_update" on storage.objects for update to authenticated
  using (bucket_id = 'stars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "stars_files_delete" on storage.objects;
create policy "stars_files_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'stars' and (storage.foldername(name))[1] = auth.uid()::text);

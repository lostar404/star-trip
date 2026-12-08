-- =========================================================
-- star-trip 第七步：可更換的頭像（12 款太空動物，存編號 1～12；空白＝用暱稱第一個字）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================
alter table public.profiles add column if not exists avatar smallint check (avatar between 1 and 12);
grant update (avatar) on public.profiles to authenticated;

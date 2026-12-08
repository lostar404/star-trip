-- =========================================================
-- star-trip 第五步：出發地、目的地可以填中文地名（不一定要 3 碼代號）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================
alter table public.trips drop constraint if exists trips_from_code_check;
alter table public.trips drop constraint if exists trips_to_code_check;
alter table public.trips add constraint trips_from_code_check
  check (char_length(btrim(from_code)) between 1 and 12 and from_code !~ '[\r\n]');
alter table public.trips add constraint trips_to_code_check
  check (char_length(btrim(to_code)) between 1 and 12 and to_code !~ '[\r\n]');

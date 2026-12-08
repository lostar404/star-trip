-- =========================================================
-- star-trip：出發地、目的地改回只能填 3 個英文字母的代號
-- 如果你之前沒有執行過 005_place_names.sql，這個檔案可以不用執行
-- NOT VALID：已經存在的舊資料不檢查，之後新增或修改的才要符合格式
-- =========================================================
alter table public.trips drop constraint if exists trips_from_code_check;
alter table public.trips drop constraint if exists trips_to_code_check;
alter table public.trips add constraint trips_from_code_check check (from_code ~ '^[A-Z]{3}$') not valid;
alter table public.trips add constraint trips_to_code_check check (to_code ~ '^[A-Z]{3}$') not valid;

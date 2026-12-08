-- =========================================================
-- star-trip 第九步：訪客瀏覽連結（不用登入、只能看行程，不能修改）
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
-- =========================================================

-- 分享代碼：有值＝分享中；改成新的值＝舊連結失效；null＝關閉分享
alter table public.trips add column if not exists share_token text unique;

-- 開啟／重新產生／關閉分享（只有團主和船員可以）
create or replace function public.set_trip_share(p_trip uuid, p_on boolean)
returns text language plpgsql security definer set search_path = public as $$
declare tok text;
begin
  if public.trip_role(p_trip) not in ('owner', 'crew') then raise exception 'NOT_ALLOWED'; end if;
  if p_on then
    tok := replace(gen_random_uuid()::text, '-', '');   -- 32 碼隨機代碼
  end if;
  update trips set share_token = tok where id = p_trip;
  return tok;
end $$;
revoke all on function public.set_trip_share(uuid, boolean) from public, anon;
grant execute on function public.set_trip_share(uuid, boolean) to authenticated;

-- 訪客用分享代碼讀取行程：只回傳航程基本資料和景點，不含成員帳號、紀錄照片、帳本
create or replace function public.shared_trip(p_token text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'trip', json_build_object('name', t.name, 'from_code', t.from_code, 'to_code', t.to_code, 'start_date', t.start_date,
      'end_date', t.end_date, 'color', t.color, 'day_count', t.day_count,
      'member_count', (select count(*) from trip_members m where m.trip_id = t.id)),
    'items', coalesce((select json_agg(json_build_object('day', i.day, 'position', i.position, 'time', i.time, 'title', i.title, 'place', i.place, 'note', i.note)
      order by i.day, i.position) from trip_items i where i.trip_id = t.id), '[]'::json))
  from trips t where p_token is not null and length(p_token) >= 12 and t.share_token = p_token
$$;
revoke all on function public.shared_trip(text) from public;
grant execute on function public.shared_trip(text) to anon, authenticated;

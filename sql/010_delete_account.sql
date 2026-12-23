-- =========================================================
-- star-trip 第十步：刪除帳號
-- 在 Supabase 的 SQL Editor 貼上全部內容，按 Run 執行一次即可
--
-- 刪除時：
-- ・自己當團主、還有其他成員的航程 → 團主交給下一位（船員優先，再依加入順序），航程保留給大家
-- ・只有自己一個人的航程 → 整趟刪除
-- ・自己的暱稱、星星、紀錄、留言、愛心、記的帳 → 跟著帳號一起刪除
-- （照片檔案由 App 在呼叫這個函式之前先刪掉）
-- =========================================================
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); r record; heir uuid;
begin
  if me is null then raise exception 'NOT_SIGNED_IN'; end if;
  for r in select id from trips where owner_id = me loop
    select user_id into heir from trip_members
      where trip_id = r.id and user_id <> me
      order by (role = 'crew') desc, joined_at asc limit 1;
    if heir is null then
      delete from trips where id = r.id;
    else
      update trips set owner_id = heir where id = r.id;
      update trip_members set role = 'owner' where trip_id = r.id and user_id = heir;
    end if;
  end loop;
  -- 別人記的帳裡，付款人或分攤人是自己的，帳號刪除後會連帶刪除（付款人）；分攤名單裡的自己則移除
  begin
    update expenses set shares = shares - me::text where shares ? me::text and paid_by <> me;
  exception when undefined_table then null;   -- 還沒啟用帳本就略過
  end;
  delete from auth.users where id = me;   -- profiles 與其餘資料以 on delete cascade 一併刪除
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

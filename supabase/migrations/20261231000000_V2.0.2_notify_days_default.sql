-- 通知する日（notify_days）の既定値を「0〜7日前の毎日」から「7日前・3日前・前日・当日」に変更する。
-- 既存行の保存済み設定は変更しない（新規行の default のみ）。
-- アプリ側の DEFAULT_NOTIFY_DAYS（lib/notify.ts）とそろえること。

alter table public.user_settings
  alter column notify_days set default array[0, 1, 3, 7];

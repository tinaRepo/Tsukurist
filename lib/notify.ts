// 納期通知まわりの定数と判定ロジック（副作用なし。ブラウザ・サーバーの両方から使える）
// ※ 値の範囲は DB の check 制約（20261027000000_V2.1.0_...sql）と同じ。変更時は両方更新すること

export const NOTIFY_DAYS_MAX = 30;

// 全体設定で選べる「納期の何日前」（0 = 当日）
export const NOTIFY_DAY_OPTIONS = [0, 1, 2, 3, 4, 5, 6, 7, 14] as const;

// 既定値（新規ユーザー・未設定ユーザーのみ。保存済みの設定は変更しない）。
// 従来は「7日以内は毎日」だったが、通知が多すぎるため 7日前・3日前・前日・当日に絞った。
// DB側の default もマイグレーションで同じ値にそろえること。
export const DEFAULT_NOTIFY_DAYS: readonly number[] = [0, 1, 3, 7];

// タスク個別リマインドで選べる「納期の何日前」
export const TASK_REMIND_OPTIONS = [0, 1, 2, 3, 5, 7, 14, 30] as const;

export const formatDaysBefore = (n: number) => (n === 0 ? "当日" : `${n}日前`);

// DBから読んだ値を安全な配列にそろえる（範囲外・重複を除き昇順）。空配列は「通知しない」として保持する
export function normalizeNotifyDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_NOTIFY_DAYS];
  const days = value.filter((n): n is number => Number.isInteger(n) && n >= 0 && n <= NOTIFY_DAYS_MAX);
  return Array.from(new Set(days)).sort((a, b) => a - b);
}

// 納期までの残り日数 daysLeft のタスクを、今日通知するか。
// 期限超過は「翌日（daysLeft === -1）に1回だけ」通知する。当日通知（0日）を有効にしている
// ユーザー／当日リマインドのタスクが対象で、それより古い超過分は毎日送り続けない。
export function shouldNotify(
  daysLeft: number,
  notifyDays: readonly number[],
  remindBefore: number | null | undefined,
): boolean {
  if (daysLeft === -1) return notifyDays.includes(0) || remindBefore === 0;
  if (daysLeft < 0) return false;
  return notifyDays.includes(daysLeft) || (remindBefore != null && remindBefore === daysLeft);
}

import type { ImageType, TaskStatus } from "@/lib/supabase";

// ============================================================
// ゲストモード（ログインなし）のタスク保存。
// データはこのブラウザの localStorage にだけ保存され、サーバーには送られない。
// ブラウザデータの削除・別ブラウザ／別端末では引き継がれない。
// ログイン後は TaskApp 側で取り込み確認を出し、ユーザーが選んだ場合だけ
// アカウントへ移す（勝手に取り込まない）。
// ============================================================

export interface GuestImage {
  id: string;
  // 圧縮済み画像の data URL（localStorage に保存できる形）
  dataUrl: string;
  imageType: ImageType;
  fileName: string;
}

export interface GuestTask {
  id: string;
  title: string;
  assignee_name: string;
  contact?: string;
  ordered_at?: string;
  deadline?: string;
  submission_date?: string;
  price?: number;
  status: TaskStatus;
  notes?: string;
  images: GuestImage[];
  created_at: string;
  updated_at: string;
}

// 無料プラン（画像10枚・通知あり・同期あり）とのバランスで決めたゲスト上限。
// タスクは日常使いに足りる件数、画像は無料プランと同じ合計枚数にそろえる。
export const GUEST_MAX_TASKS = 50;
export const GUEST_MAX_IMAGES_PER_TASK = 3;
export const GUEST_MAX_IMAGES_TOTAL = 10;
// localStorage の容量（おおむね5MB）を圧迫しないための画像データ総量の上限。
// data URL の文字数で判定する（base64 で実データの約1.33倍）。
export const GUEST_MAX_IMAGE_DATA_CHARS = 3_500_000;
// 圧縮後1枚あたりの上限。これを超える画像は保存できない旨を表示する。
export const GUEST_MAX_IMAGE_CHARS = 900_000;

const STORAGE_KEY = "tsukurist-guest-tasks-v1";
const IMPORT_DISMISSED_PREFIX = "tsukurist-guest-import-dismissed:";

const TASK_STATUSES: TaskStatus[] = ["pending", "checking", "progress", "done", "cancelled"];
const IMAGE_TYPES: ImageType[] = ["preview", "wip", "finished", "other"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function sanitizeImage(raw: unknown): GuestImage | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.dataUrl !== "string") return null;
  if (!raw.dataUrl.startsWith("data:image/")) return null;
  return {
    id: raw.id,
    dataUrl: raw.dataUrl,
    imageType: IMAGE_TYPES.includes(raw.imageType as ImageType) ? (raw.imageType as ImageType) : "preview",
    fileName: typeof raw.fileName === "string" ? raw.fileName : "image.jpg",
  };
}

function sanitizeTask(raw: unknown): GuestTask | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.title !== "string" || typeof raw.assignee_name !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    id: raw.id,
    title: raw.title,
    assignee_name: raw.assignee_name,
    contact: str(raw.contact),
    ordered_at: str(raw.ordered_at),
    deadline: str(raw.deadline),
    submission_date: str(raw.submission_date),
    price: typeof raw.price === "number" && Number.isFinite(raw.price) ? raw.price : undefined,
    status: TASK_STATUSES.includes(raw.status as TaskStatus) ? (raw.status as TaskStatus) : "pending",
    notes: str(raw.notes),
    images: Array.isArray(raw.images)
      ? raw.images.map(sanitizeImage).filter((i): i is GuestImage => i !== null).slice(0, GUEST_MAX_IMAGES_PER_TASK)
      : [],
    created_at: str(raw.created_at) ?? new Date().toISOString(),
    updated_at: str(raw.updated_at) ?? new Date().toISOString(),
  };
}

export interface GuestLoadResult {
  tasks: GuestTask[];
  // 読み込みに失敗した場合の表示用メッセージ（成功時は null）
  error: string | null;
}

export function loadGuestTasks(): GuestLoadResult {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { tasks: [], error: null };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { tasks: [], error: "ゲストデータの形式が壊れているため読み込めませんでした。データはそのまま残しています。" };
    }
    const tasks = parsed.map(sanitizeTask).filter((t): t is GuestTask => t !== null);
    return { tasks: tasks.slice(0, GUEST_MAX_TASKS), error: null };
  } catch {
    return { tasks: [], error: "ゲストデータを読み込めませんでした。ブラウザの設定で保存が許可されているか確認してください。" };
  }
}

// 保存に失敗したら例外を投げる（呼び出し側でユーザーに表示する）。
export function saveGuestTasks(tasks: GuestTask[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
}

export function clearGuestTasks(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function guestImageDataChars(tasks: GuestTask[]): number {
  return tasks.reduce((sum, t) => sum + t.images.reduce((s, i) => s + i.dataUrl.length, 0), 0);
}

export function guestImageCount(tasks: GuestTask[]): number {
  return tasks.reduce((sum, t) => sum + t.images.length, 0);
}

// 取り込み確認を「今はしない」で閉じた状態を、ゲストデータの内容に紐づけて覚える。
// データが変われば（追加・編集）再度確認を出す。
export function guestImportSignature(tasks: GuestTask[]): string {
  return tasks.map(t => `${t.id}:${t.updated_at}`).sort().join(",");
}

export function isGuestImportDismissed(userId: string, tasks: GuestTask[]): boolean {
  try {
    return localStorage.getItem(IMPORT_DISMISSED_PREFIX + userId) === guestImportSignature(tasks);
  } catch {
    return false;
  }
}

export function dismissGuestImport(userId: string, tasks: GuestTask[]): void {
  try {
    localStorage.setItem(IMPORT_DISMISSED_PREFIX + userId, guestImportSignature(tasks));
  } catch { /* 保存できなくても次回また確認が出るだけ */ }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("画像を読み込めませんでした。"));
    reader.readAsDataURL(file);
  });
}

// ゲスト保存用に画像を圧縮して data URL にする。
// 長辺1280px・JPEG品質0.82。GIFはアニメーションを壊さないため原寸のまま
// （上限を超える場合はエラー）。HEIC等ブラウザで描画できない形式はエラー表示。
export async function compressGuestImage(file: File): Promise<string> {
  if (file.type === "image/gif") {
    const dataUrl = await readAsDataUrl(file);
    if (dataUrl.length > GUEST_MAX_IMAGE_CHARS) {
      throw new Error("このGIFはゲストモードの保存上限を超えています。小さい画像を選ぶか、登録してご利用ください。");
    }
    return dataUrl;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("この画像形式はゲストモードで保存できません。JPEG・PNG・WebPの画像を選んでください。"));
      el.src = objectUrl;
    });
    const MAX_EDGE = 1280;
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画像を変換できませんでした。");
    // JPEGは透過を持てないため白背景で塗る
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
    if (dataUrl.length > GUEST_MAX_IMAGE_CHARS) {
      throw new Error("この画像は圧縮してもゲストモードの保存上限を超えています。小さい画像を選ぶか、登録してご利用ください。");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// 取り込み時に data URL を File に戻す（uploadImage に渡すため）。
export function guestImageToFile(image: GuestImage): File {
  const [header, base64] = image.dataUrl.split(",", 2);
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? "image/jpeg";
  const binary = atob(base64 ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const ext = mime === "image/png" ? "png" : mime === "image/gif" ? "gif" : mime === "image/webp" ? "webp" : "jpg";
  const name = image.fileName && /\.[a-z0-9]+$/i.test(image.fileName)
    ? image.fileName.replace(/\.[a-z0-9]+$/i, `.${ext}`)
    : `guest-image.${ext}`;
  return new File([bytes], name, { type: mime });
}

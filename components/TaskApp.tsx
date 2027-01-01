"use client";

import Image from "next/image";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  supabase, fetchTasks, createTask, upsertOfflineTask, updateTask,
  deleteTask, uploadImage, deleteImage, getSignedImageUrls,
  fetchMyProfile, validateImageFile, IMAGE_ACCEPT,
  PLAN_LIMITS,
  type Task, type TaskStatus, type TaskImage, type TaskInput,
  type ImageType, type UserProfile, type Plan, type Tag,
  changeMyPassword, requestSetPasswordEmail, toJapaneseAuthError,
  linkGoogleAccount, unlinkGoogleAccount, hasGoogleIdentity,
  fetchTags, createTag, renameTag, deleteTag, setTaskTags, openBillingPortal,
  PASSWORD_MIN_LENGTH,
} from "@/lib/supabase";
import type { User } from "@supabase/supabase-js";
import dynamic from "next/dynamic";
import { useNotifications } from "@/hooks/useNotifications";
import { useTaskSearch } from "@/hooks/useTaskSearch";
import {
  STATUSES, IMAGE_TYPES, fmtDate, fmtPrice,
  Field, DateField, StatusBadge, TaskListCard, Icon, GoogleLogo, cx,
} from "./TaskShared";
import { TaskSearchBar } from "./TaskSearchBar";
import {
  acknowledgeOfflineChange, applyOfflineChanges, clearOfflineChanges, clearOfflineUserData, isNetworkUnavailable,
  isPermanentSyncError, listOfflineChanges,
  readOfflineSnapshot, saveOfflineChange, saveOfflineSnapshot,
  type OfflineSnapshot, type OfflineTaskChange,
} from "@/lib/offline-tasks";
import { TagPicker, TagManagerModal } from "./TagPicker";
import { TASK_REMIND_OPTIONS, formatDaysBefore } from "@/lib/notify";
import { buildCsv } from "@/lib/csv";
import {
  loadGuestTasks, saveGuestTasks, clearGuestTasks,
  guestImageCount, guestImageToFile,
  isGuestImportDismissed, dismissGuestImport,
  type GuestTask,
} from "@/lib/guest-tasks";
const NotificationsModal = dynamic(() => import("./NotificationsModal"), { ssr: false });
const NotificationSettingsModal = dynamic(() => import("./NotificationSettingsModal"), { ssr: false });
const ContactModal = dynamic(() => import("./ContactModal"), { ssr: false });
const InstallPromptBanner = dynamic(() => import("./InstallPromptBanner"), { ssr: false });
const ShareSettingsModal = dynamic(() => import("./ShareSettingsModal"), { ssr: false });
// 開くまで使わないUIはコード分割する
const TaskCalendar = dynamic(() => import("./TaskCalendar"), { ssr: false });
const DeleteAccountModal = dynamic(() => import("./DeleteAccountModal"), { ssr: false });
const AccountSettingsModal = dynamic(() => import("./AccountSettingsModal"), { ssr: false });

type FormValues = {
  title: string; assigneeName: string; contact: string; ordered_at: string;
  deadline: string; price: string; currency: string;
  status: TaskStatus; submission_date: string; notes: string;
  tagIds: string[];
  remindBefore: string; // "" = なし / "0"〜"30"
};

// 新規登録時に仮保持する画像キュー
type PendingImage = {
  id: string;
  file: File;
  imageType: ImageType;
  previewUrl: string;
};

const EMPTY_FORM: FormValues = {
  title: "", assigneeName: "", contact: "", ordered_at: "", deadline: "",
  price: "", currency: "JPY", status: "pending", submission_date: "", notes: "",
  tagIds: [], remindBefore: "",
};

// 端末のタイムゾーンでの今日（yyyy-mm-dd）。依頼日の初期値に使う
function todayLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type ViewMode = "list" | "calendar";
const VIEW_STORAGE_KEY = "ct_view";

// --- プランバッジ ---
function PlanBadge({ plan }: { plan: Plan }) {
  const p = PLAN_LIMITS[plan];
  return (
    <span className="badge" style={{ background: p.bg, color: p.color }}>
      {p.label}
    </span>
  );
}

// ---- 画像使用量バー ----
function ImageUsageBar({ plan, imageCount }: { plan: Plan; imageCount: number }) {
  const limit = PLAN_LIMITS[plan].imageLimit;
  if (limit === null) {
    return (
      <div style={{ fontSize: 12, color: "var(--success)", fontWeight: 600 }}>
        画像 {imageCount}枚（無制限）
      </div>
    );
  }
  const pct = Math.min((imageCount / limit) * 100, 100);
  const color = pct >= 90 ? "var(--danger)" : pct >= 70 ? "var(--warn)" : "var(--accent)";
  return (
    <div style={{ minWidth: 130 }}>
      <div className="row" style={{ justifyContent: "space-between", fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>
        <span>画像 {imageCount} / {limit}枚</span>
        <span style={{ color, fontWeight: 600 }}>{Math.round(pct)}%</span>
      </div>
      <div style={{ height: 4, background: "var(--surface-2)", borderRadius: 99, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${pct}%`, background: color, borderRadius: 99, transition: "width 0.4s" }} />
      </div>
    </div>
  );
}

// ---- 画像セクション ----
function ImageSection({ task, plan, isOnline, totalImageCount, onUpdated }: {
  task: Task; plan: Plan; isOnline: boolean; totalImageCount: number; onUpdated: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const imageCount = task.images?.length ?? 0;
  const prevCountRef = useRef(imageCount);
  const toastTaskIdRef = useRef(task.id);
  // 枚数の増減を検知して、トーストを1か所だけで出す（成功したときだけ表示される）。
  // 別のタスクに切り替わったときは、枚数の差ではなく基準値だけを更新する（トーストは出さない）
  useEffect(() => {
    if (toastTaskIdRef.current !== task.id) {
      toastTaskIdRef.current = task.id;
      prevCountRef.current = imageCount;
      return;
    }
    const prevCount = prevCountRef.current;
    if (prevCount === imageCount) return;
    setToast(imageCount > prevCount
      ? `画像をアップロードしました（最新枚数: ${imageCount}枚）`
      : `画像を削除しました（最新枚数: ${imageCount}枚）`);
    setTimeout(() => setToast(null), 3000);
    prevCountRef.current = imageCount;
  }, [task.id, imageCount]);
  const [imageType, setImageType] = useState<ImageType>("preview");
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<string | null>(null);
  const [previewFileName, setPreviewFileName] = useState<string>("");
  const [limitError, setLimitError] = useState<string | null>(null);

  async function handleDownload(url: string, fileName: string) {
    if (!isOnline || !navigator.onLine) return;
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      alert("ダウンロードに失敗しました");
    }
  }

  useEffect(() => {
    const images = task.images ?? [];
    if (!images.length) { setSignedUrls({}); return; }
    getSignedImageUrls(images.map(img => img.storage_path))
      .then(pathToUrl => {
        const byId: Record<string, string> = {};
        images.forEach(img => {
          const url = pathToUrl[img.storage_path];
          if (url) byId[img.id] = url;
        });
        setSignedUrls(byId);
      })
      .catch(() => setSignedUrls({}));
  }, [task.images]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !isOnline || !navigator.onLine) return;
    const validationError = validateImageFile(file);
    if (validationError) {
      alert(validationError);
      e.target.value = "";
      return;
    }
    setLimitError(null);
    setUploading(true);
    try {
      await uploadImage(task.id, file, imageType, plan);
    } catch (err: any) {
      if (err.message?.startsWith("PLAN_LIMIT:")) {
        const [, current, limit] = err.message.split(":");
        const planLabel = PLAN_LIMITS[plan].label;
        setLimitError(`${planLabel}プランの上限（${limit}枚）に達しています（現在${current}枚）`);
      } else {
        alert("アップロードに失敗しました");
      }
    } finally {
      setUploading(false);
      e.target.value = "";
      onUpdated();
    }
  }

  async function handleDelete(img: TaskImage) {
    if (!isOnline || !navigator.onLine) return;
    if (!confirm(`「${img.file_name}」を削除しますか？`)) return;
    try {
      await deleteImage(img);
      onUpdated();
    } catch {
      alert("画像の削除に失敗しました。時間をおいて再度お試しください。");
    }
  }

  const images = task.images ?? [];
  const limit = PLAN_LIMITS[plan].imageLimit;
  // 上限はタスク単位ではなくアカウント合計で判定する（サーバー側の制限と合わせる）
  const atLimit = limit !== null && totalImageCount >= limit;

  return (
    <div style={{ marginTop: 24 }}>
      <div className="field-label" style={{ marginBottom: 12 }}>添付画像</div>

      {limitError && (
        <div className="row" style={{
          marginBottom: 10, padding: "10px 14px", background: "var(--danger-soft)",
          borderRadius: "var(--radius-md)", fontSize: 12, color: "var(--danger)", gap: 6,
        }}>
          {limitError}
          <span style={{ color: "var(--accent)", fontWeight: 600 }}>プランをアップグレードすると追加できます</span>
        </div>
      )}

      {images.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(100px,1fr))", gap: 8, marginBottom: 12 }}>
          {images.map(img => {
            const url = signedUrls[img.id];
            const typeLabel = IMAGE_TYPES.find(t => t.key === img.image_type)?.label ?? img.image_type;
            return (
              <div key={img.id} style={{
                position: "relative", borderRadius: "var(--radius-md)", overflow: "hidden",
                border: "1px solid var(--border-soft)", background: "var(--surface)"
              }}>
                {url ? (
                  <Image src={url} alt={img.file_name} width={200} height={200} sizes="(max-width: 640px) 50vw, 200px"
                    onClick={() => { setPreview(url); setPreviewFileName(img.file_name); }}
                    style={{ width: "100%", aspectRatio: "1", objectFit: "cover", cursor: "pointer" }} />
                ) : (
                  <div style={{ width: "100%", aspectRatio: "1" }} />
                )}
                <div className="tag" style={{ position: "absolute", top: 4, left: 4 }}>{typeLabel}</div>
                <button onClick={() => handleDelete(img)} disabled={!isOnline} aria-label={`${img.file_name}を削除`}
                  className="icon-btn" style={{
                    position: "absolute", top: 4, right: 4, width: 22, height: 22,
                    background: "rgba(0,0,0,0.55)", border: "none",
                  }}>
                  <Icon name="close" size={12} />
                </button>
                {url && (
                  <button onClick={e => { e.stopPropagation(); handleDownload(url, img.file_name); }}
                    title={!isOnline ? "ダウンロードはオンライン復帰後に利用できます" : "ダウンロード"}
                    aria-label={`${img.file_name}をダウンロード`} disabled={!isOnline}
                    className="icon-btn" style={{
                      position: "absolute", bottom: 4, right: 4, width: 22, height: 22,
                      background: "rgba(0,0,0,0.55)", border: "none", opacity: isOnline ? 1 : 0.5,
                      cursor: isOnline ? "pointer" : "not-allowed",
                    }}>
                    <Icon name="download" size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <select value={imageType} onChange={e => setImageType(e.target.value as ImageType)} disabled={!isOnline}
          className="select" style={{ width: "auto", padding: "8px 12px" }}>
          {IMAGE_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
        <label className={cx("btn", "btn-secondary", "grow")} style={{
          borderStyle: "dashed", cursor: (!isOnline || uploading || atLimit) ? "not-allowed" : "pointer",
          color: atLimit ? "var(--danger)" : "var(--accent)",
        }}>
          {uploading ? "アップロード中…" : atLimit ? `上限に達しました（合計${limit}枚）` : "画像を追加"}
          <input type="file" accept={IMAGE_ACCEPT} onChange={handleUpload}
            disabled={!isOnline || uploading || atLimit} style={{ display: "none" }} />
        </label>
      </div>
      {!isOnline && (
        <div className="text-meta" style={{ marginTop: 8 }}>
          画像の追加・削除は、オンラインに戻ってから行えます。最新の画像枚数も接続時に確認します。
        </div>
      )}

      {preview && (
        <div onClick={() => setPreview(null)} style={{
          position: "fixed", inset: 0, background: "rgba(11,11,15,0.85)",
          zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center", cursor: "zoom-out"
        }}>
          <div style={{ position: "relative", width: "90vw", height: "90vh" }}>
            <Image src={preview} alt="preview" fill sizes="90vw"
              style={{ objectFit: "contain", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-lg)" }} />
          </div>
          <button
            onClick={e => { e.stopPropagation(); handleDownload(preview, previewFileName); }}
            disabled={!isOnline}
            className="btn btn-inverse"
            style={{ position: "fixed", bottom: 40, left: "50%", transform: "translateX(-50%)", zIndex: 501 }}>
            <Icon name="download" size={16} /> ダウンロード
          </button>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

// ---- メインアプリ ----
export default function TaskApp() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [imageCount, setImageCount] = useState(0);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [visibleTaskCount, setVisibleTaskCount] = useState(100);
  const [tags, setTags] = useState<Tag[]>([]);
  const search = useTaskSearch(tasks);
  const [view, setView] = useState<ViewMode>("list");
  const [thumbnailUrls, setThumbnailUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingChangesCount, setPendingChangesCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [offlineMessage, setOfflineMessage] = useState<string | null>(null);
  const syncingChanges = useRef<Promise<number> | null>(null);
  const loadRef = useRef<() => Promise<void>>(async () => { });
  const loadSequence = useRef(0);
  const taskOverrides = useRef(new Map<string, Task | null>());
  const thumbnailPathsByTask = useRef(new Map<string, string>());
  const requestedThumbnailPaths = useRef(new Set<string>());
  const [loadingRemainingTasks, setLoadingRemainingTasks] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  // 新規タスクのIDはフォームを開いた時点で固定する。
  // 部分失敗後の再保存が同じタスクの更新（upsert）になり、重複作成を防ぐ
  const [newTaskId, setNewTaskId] = useState<string | null>(null);
  const [form, setForm] = useState<FormValues>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [pendingImageType, setPendingImageType] = useState<ImageType>("preview");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailItem, setDetailItem] = useState<Task | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showNameEdit, setShowNameEdit] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const [showShareSettings, setShowShareSettings] = useState(false);
  const [showTagManager, setShowTagManager] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showContact, setShowContact] = useState(false);
  const [showCalendarUpgrade, setShowCalendarUpgrade] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [showPwCurrent, setShowPwCurrent] = useState(false);
  const [showPwNew, setShowPwNew] = useState(false);
  const [showPwConfirm, setShowPwConfirm] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwDone, setPwDone] = useState(false);
  const [checkoutSync, setCheckoutSync] = useState<"checking" | "updated" | "pending" | null>(null);
  const [showUnlinkWarning, setShowUnlinkWarning] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [linking, setLinking] = useState(false);
  const [showLogoutWarning, setShowLogoutWarning] = useState(false);
  // ゲストモードで作ったデータの取り込み確認
  const [guestImportTasks, setGuestImportTasks] = useState<GuestTask[] | null>(null);
  const [guestImporting, setGuestImporting] = useState(false);
  const [guestImportError, setGuestImportError] = useState<string | null>(null);
  const [guestDeleteAfterImport, setGuestDeleteAfterImport] = useState(true);
  const guestImportCheckedFor = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (session) {
        setUser(session.user);
        return;
      }
      if (event === "INITIAL_SESSION" || event === "SIGNED_OUT") {
        window.location.href = "/login";
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  // 表示形式（リスト/カレンダー）の記憶
  useEffect(() => {
    try {
      const saved = localStorage.getItem(VIEW_STORAGE_KEY);
      if (saved === "list" || (saved === "calendar" && profile && profile.plan !== "free")) {
        setView(saved);
      } else {
        setView("list");
      }
    } catch { /* localStorageが使えない環境では既定のまま */ }
  }, [profile]);

  function changeView(next: ViewMode) {
    setView(next);
    try { localStorage.setItem(VIEW_STORAGE_KEY, next); } catch { /* 無視 */ }
  }

  function handleCalendarClick() {
    if (!hasCalendarAccess) {
      setShowCalendarUpgrade(true);
      return;
    }
    changeView("calendar");
  }

  useEffect(() => {
    const updateOnlineStatus = () => setIsOnline(navigator.onLine);
    updateOnlineStatus();
    window.addEventListener("online", updateOnlineStatus);
    window.addEventListener("offline", updateOnlineStatus);
    return () => {
      window.removeEventListener("online", updateOnlineStatus);
      window.removeEventListener("offline", updateOnlineStatus);
    };
  }, []);

  async function syncOfflineChanges(userId: string, pendingChanges?: OfflineTaskChange[]) {
    if (syncingChanges.current) return syncingChanges.current;

    setSyncing(true);
    const syncPromise = (async () => {
      const changes = pendingChanges ?? await listOfflineChanges(userId);
      setPendingChangesCount(changes.length);
      let skipped = 0;
      for (const change of changes) {
        try {
          if (change.action === "delete") {
            await deleteTask(change.taskId);
          } else if (change.values) {
            if (change.action === "create") {
              await upsertOfflineTask(change.taskId, change.values);
            } else {
              await updateTask(change.taskId, change.values);
            }
            await setTaskTags(change.taskId, change.tagIds ?? []);
          }
        } catch (error) {
          // 恒久的エラー（対象が削除済み・制約違反など）はその変更だけ破棄して残りを続行する。
          // 1件の失敗で後続の変更が永久に同期できなくなるのを防ぐ。
          if (!isPermanentSyncError(error)) throw error;
          skipped += 1;
          console.error("同期できない変更を破棄しました", { taskId: change.taskId, action: change.action, error });
        }
        await acknowledgeOfflineChange(userId, change.taskId, change.createdAt);
        setPendingChangesCount(count => Math.max(0, count - 1));
      }
      if (skipped > 0) {
        setOfflineMessage(`同期できない変更が${skipped}件あったため破棄しました（対象のタスクやタグが削除されている可能性があります）。`);
      } else {
        setOfflineMessage(null);
      }
      return skipped;
    })();
    syncingChanges.current = syncPromise;
    try {
      return await syncPromise;
    } finally {
      setSyncing(false);
      if (syncingChanges.current === syncPromise) syncingChanges.current = null;
    }
  }

  async function handleDiscardPendingChanges() {
    if (!user || pendingChangesCount === 0) return;
    if (!window.confirm(`同期待ちの変更${pendingChangesCount}件を破棄しますか？\n破棄した変更はサーバーに反映されず、表示はサーバーの状態に戻ります。`)) return;
    try {
      await clearOfflineChanges(user.id);
      setPendingChangesCount(0);
      setOfflineMessage("同期待ちの変更を破棄しました。");
      await load();
    } catch (error) {
      console.error("同期待ちの変更を破棄できませんでした", error);
      alert("同期待ちの変更を破棄できませんでした。もう一度お試しください。");
    }
  }

  async function load() {
    const userId = user?.id;
    if (!userId) return;

    const sequence = ++loadSequence.current;
    let cached: OfflineSnapshot | null = null;
    let changes: OfflineTaskChange[] = [];
    try {
      [cached, changes] = await Promise.all([
        readOfflineSnapshot(userId),
        listOfflineChanges(userId),
      ]);
      if (sequence !== loadSequence.current) return;
      setPendingChangesCount(changes.length);
      if (cached) {
        setTasks(applyOfflineChanges(cached.tasks, changes));
        setTags(cached.tags);
        setProfile(cached.profile);
        setImageCount(cached.tasks.reduce((sum, task) => sum + (task.images?.length ?? 0), 0));
        setLoading(false);
      }
    } catch (error) {
      console.error("オフラインデータの読み込みに失敗しました", error);
      setOfflineMessage("端末に保存したデータを読み込めませんでした。オンライン接続を確認してください。");
    }

    if (!navigator.onLine) {
      setIsOnline(false);
      setLoading(false);
      setLoadingRemainingTasks(false);
      if (!cached) setOfflineMessage("オフライン用のデータがありません。一度オンラインでタスクを読み込んでください。");
      return;
    }
    setIsOnline(true);

    try {
      let syncSucceeded = true;
      let skippedChanges = 0;
      try {
        if (changes.length > 0) skippedChanges = await syncOfflineChanges(userId, changes) ?? 0;
      } catch (error) {
        syncSucceeded = false;
        console.error("オフライン変更の同期に失敗しました", error);
        setOfflineMessage(isNetworkUnavailable(error)
          ? "接続が不安定なため、変更は端末に保存されています。オンライン復帰後に自動で同期します。"
          : "一部の変更を同期できませんでした。内容を確認して再試行してください。");
      }

      if (sequence !== loadSequence.current) return;

      let resolveFirstPage!: (tasks: Task[]) => void;
      let rejectFirstPage!: (reason: unknown) => void;
      const firstPagePromise = new Promise<Task[]>((resolve, reject) => {
        resolveFirstPage = resolve;
        rejectFirstPage = reject;
      });
      const tasksPromise = fetchTasks(resolveFirstPage);
      void tasksPromise.catch(rejectFirstPage);
      const profileAndTagsPromise = Promise.all([fetchMyProfile(), fetchTags()]);

      if (!cached) {
        const [firstPage, [firstProfile, firstTags], pendingChanges] = await Promise.all([
          firstPagePromise,
          profileAndTagsPromise,
          listOfflineChanges(userId),
        ]);
        if (sequence !== loadSequence.current) return;
        setTasks(applyOfflineChanges(firstPage, pendingChanges));
        setProfile(firstProfile);
        setTags(firstTags);
        setImageCount(firstPage.reduce((sum, task) => sum + (task.images?.length ?? 0), 0));
        setPendingChangesCount(pendingChanges.length);
        setLoading(false);
        setLoadingRemainingTasks(true);
      }

      const [fetchedTasks, [serverProfile, serverTags], remainingChanges] = await Promise.all([
        tasksPromise,
        profileAndTagsPromise,
        listOfflineChanges(userId),
      ]);
      if (sequence !== loadSequence.current) return;
      const overrides = taskOverrides.current;
      let serverTasks = fetchedTasks.filter(task => !overrides.has(task.id));
      for (const [taskId, task] of overrides) {
        if (task) serverTasks.push(task);
      }
      serverTasks.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
      taskOverrides.current = new Map();
      const visibleTasks = applyOfflineChanges(serverTasks, remainingChanges);
      setTasks(visibleTasks);
      setProfile(serverProfile ?? cached?.profile ?? null);
      setTags(serverTags);
      setImageCount(visibleTasks.reduce((sum, task) => sum + (task.images?.length ?? 0), 0));
      setPendingChangesCount(remainingChanges.length);
      if (syncSucceeded && remainingChanges.length === 0 && skippedChanges === 0) setOfflineMessage(null);
      setLoading(false);
      setLoadingRemainingTasks(false);

      const snapshot: OfflineSnapshot = {
        userId, tasks: serverTasks, tags: serverTags,
        profile: serverProfile ?? cached?.profile ?? null, savedAt: new Date().toISOString(),
      };
      try {
        await saveOfflineSnapshot(snapshot);
      } catch (error) {
        console.error("オフライン用データの保存に失敗しました", error);
        setOfflineMessage("タスクは表示されていますが、オフライン用データを保存できませんでした。");
      }

    } catch (error) {
      if (sequence !== loadSequence.current) return;
      console.error("サーバーデータの読み込みに失敗しました", error);
      setLoadingRemainingTasks(false);
      if (isNetworkUnavailable(error)) {
        setIsOnline(false);
        setOfflineMessage(cached
          ? "接続できないため、端末に保存したデータを表示しています。変更は接続時に同期されます。"
          : "オフライン用のデータがありません。一度オンラインでタスクを読み込んでください。");
      } else {
        setOfflineMessage("タスクを読み込めませんでした。再読み込みしてください。");
      }
      setLoading(false);
    }
  }

  useEffect(() => { loadRef.current = load; });
  useEffect(() => { if (user) void loadRef.current(); }, [user]);
  useEffect(() => {
    const onOnline = () => { if (user) void loadRef.current(); };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [user]);

  useEffect(() => {
    if (!user || new URLSearchParams(window.location.search).get("checkout") !== "success") return;
    let cancelled = false;
    setCheckoutSync("checking");

    async function confirmSubscription() {
      for (let attempt = 0; attempt < 15; attempt++) {
        if (cancelled) return;
        const latest = await fetchMyProfile();
        if (cancelled) return;
        if (latest && latest.plan !== "free" && ["active", "trialing", "past_due"].includes(latest.subscription_status ?? "")) {
          setProfile(latest);
          setCheckoutSync("updated");
          window.history.replaceState({}, "", window.location.pathname);
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 2000));
      }
      if (!cancelled) setCheckoutSync("pending");
    }

    void confirmSubscription();
    return () => { cancelled = true; };
  }, [user]);

  // ログイン後、ゲストデータが残っていれば取り込むか確認する（勝手に取り込まない）
  useEffect(() => {
    if (!user || loading || guestImportCheckedFor.current === user.id) return;
    guestImportCheckedFor.current = user.id;
    const { tasks: guestTasks } = loadGuestTasks();
    if (guestTasks.length === 0) return;
    if (isGuestImportDismissed(user.id, guestTasks)) return;
    setGuestImportTasks(guestTasks);
  }, [user, loading]);

  async function handleGuestImport() {
    if (!user || !guestImportTasks || guestImporting) return;
    setGuestImporting(true);
    setGuestImportError(null);
    const remaining = [...guestImportTasks];
    let importedImages = 0;
    let failedImages = 0;
    try {
      for (const guestTask of guestImportTasks) {
        const created = await createTask({
          title: guestTask.title,
          assignee_name: guestTask.assignee_name,
          contact: guestTask.contact ?? null,
          ordered_at: guestTask.ordered_at ?? null,
          deadline: guestTask.deadline ?? null,
          price: guestTask.price ?? null,
          currency: "JPY",
          status: guestTask.status,
          submission_date: guestTask.submission_date ?? null,
          notes: guestTask.notes ?? null,
          remind_before_days: null,
        }, crypto.randomUUID());
        for (const image of guestTask.images) {
          try {
            await uploadImage(created.id, guestImageToFile(image), image.imageType, plan);
            importedImages += 1;
          } catch (error) {
            // 画像だけ失敗してもタスク取り込みは続行する（プラン上限など）
            failedImages += 1;
            console.error("ゲスト画像の取り込みに失敗しました", error);
          }
        }
        // 取り込めた分はゲスト側から外す。途中で失敗しても再試行で重複しない
        remaining.splice(remaining.findIndex(t => t.id === guestTask.id), 1);
        try { saveGuestTasks(remaining); } catch { /* 次回確認で再表示される */ }
        setGuestImportTasks([...remaining]);
      }
      if (guestDeleteAfterImport) {
        try { clearGuestTasks(); } catch { /* 無視 */ }
      } else {
        // 残す場合は、同じ内容で再度確認が出ないようにする
        dismissGuestImport(user.id, guestImportTasks);
        try { saveGuestTasks(guestImportTasks); } catch { /* 無視 */ }
      }
      setGuestImportTasks(null);
      if (failedImages > 0) {
        alert(`タスクを取り込みました。画像${failedImages}枚は取り込めませんでした（プランの画像上限などの可能性があります）。取り込めた画像は${importedImages}枚です。`);
      }
      await load();
    } catch (error) {
      console.error("ゲストデータの取り込みに失敗しました", error);
      setGuestImportError("取り込みの途中で失敗しました。取り込めた分は反映済みで、残りはゲストデータに残っています。もう一度お試しください。");
      await load();
    } finally {
      setGuestImporting(false);
    }
  }

  function handleGuestImportDismiss() {
    if (user && guestImportTasks) dismissGuestImport(user.id, guestImportTasks);
    setGuestImportTasks(null);
    setGuestImportError(null);
  }

  function handleGuestImportDelete() {
    if (!window.confirm("ゲストデータをすべて削除しますか？この操作は元に戻せません。")) return;
    try { clearGuestTasks(); } catch { /* 無視 */ }
    setGuestImportTasks(null);
    setGuestImportError(null);
  }

  const notifications = useNotifications(
    user?.id ?? null,
    user?.created_at ?? profile?.created_at ?? null,
    profile?.plan ?? null,
    !!profile && (!loadingRemainingTasks || showNotifications)
  );

  const tagById = useMemo(() => new Map(tags.map(t => [t.id, t])), [tags]);
  const tagsOf = (t: Task) =>
    (t.tag_ids ?? []).map(id => tagById.get(id)).filter((x): x is Tag => !!x);

  async function storeOfflineChange(change: OfflineTaskChange) {
    if (!user) throw new Error("ログイン情報を確認できませんでした。");
    const nextTasks = applyOfflineChanges(tasks, [change]);
    await saveOfflineChange({
      userId: user.id, tasks: nextTasks, tags, profile, savedAt: new Date().toISOString(),
    }, change);
    taskOverrides.current.set(change.taskId, nextTasks.find(task => task.id === change.taskId) ?? null);
    setTasks(nextTasks);
    setPendingChangesCount((await listOfflineChanges(user.id)).length);
    setOfflineMessage("変更を端末に保存しました。オンラインに戻ると自動で同期します。");
  }

  async function handleSaveName() {
    if (!isOnline || !nameInput.trim()) return;
    setNameError(null);
    const { data: { session } } = await supabase.auth.getSession();
    const u = session?.user;
    if (!u) {
      setNameError("ログイン情報を確認できませんでした。再読み込みしてお試しください。");
      return;
    }
    const { error } = await supabase.from("user_profiles").update({ display_name: nameInput.trim() }).eq("id", u.id);
    if (error) {
      setNameError("表示名の保存に失敗しました。時間をおいて再度お試しください。");
      return;
    }
    await load();
    setShowNameEdit(false);
    setShowUserMenu(false);
  }

  async function handleCreateTag(name: string): Promise<Tag> {
    if (!isOnline || !navigator.onLine) throw new Error("タグの作成はオンライン接続時にご利用いただけます。");
    const tag = await createTag(name);
    setTags(prev => (prev.some(t => t.id === tag.id) ? prev : [...prev, tag].sort((a, b) => a.name.localeCompare(b.name, "ja"))));
    return tag;
  }

  async function handleRenameTag(id: string, name: string) {
    if (!isOnline || !navigator.onLine) throw new Error("タグの変更はオンライン接続時にご利用いただけます。");
    await renameTag(id, name);
    await load();
  }

  async function handleDeleteTag(id: string) {
    if (!isOnline || !navigator.onLine) throw new Error("タグの削除はオンライン接続時にご利用いただけます。");
    await deleteTag(id);
    if (search.filterTag === id) search.setFilterTag("all");
    await load();
  }

  async function handlePortal() {
    if (!isOnline) return;
    try {
      await openBillingPortal();
    } catch (e: any) {
      alert(e.message ?? "エラーが発生しました");
    }
  }

  function openPasswordModal() {
    setPwCurrent(""); setPwNew(""); setPwConfirm("");
    setShowPwCurrent(false); setShowPwNew(false); setShowPwConfirm(false);
    setPwError(null); setPwDone(false);
    setShowPasswordModal(true); setShowUserMenu(false);
  }

  async function handleSavePassword() {
    if (!isOnline) return;
    setPwError(null);
    setPwSaving(true);
    try {
      if (hasPassword) {
        if (pwNew.length < PASSWORD_MIN_LENGTH) { setPwError(`パスワードは${PASSWORD_MIN_LENGTH}文字以上で入力してください`); setPwSaving(false); return; }
        if (pwNew !== pwConfirm) { setPwError("新しいパスワードが一致しません"); setPwSaving(false); return; }
        if (!pwCurrent) { setPwError("現在のパスワードを入力してください"); setPwSaving(false); return; }
        await changeMyPassword(pwNew, pwCurrent);
      } else {
        await requestSetPasswordEmail();
      }
      setPwDone(true);
    } catch (e: any) {
      setPwError(toJapaneseAuthError(e.message ?? "処理に失敗しました"));
    } finally {
      setPwSaving(false);
    }
  }

  async function handleLinkGoogle() {
    if (!isOnline) return;
    setLinking(true);
    try {
      await linkGoogleAccount();
    } catch (e: any) {
      alert(e.message ?? "連携に失敗しました");
      setLinking(false);
    }
  }

  function requestUnlinkGoogle() {
    if (!isOnline) return;
    setShowUserMenu(false);
    setShowUnlinkWarning(true);
  }

  async function handleUnlinkGoogle() {
    if (!isOnline) return;
    setUnlinking(true);
    try {
      await unlinkGoogleAccount(user!);
      setShowUnlinkWarning(false);
      await supabase.auth.refreshSession();
      const { data: { user: refreshed } } = await supabase.auth.getUser();
      setUser(refreshed);
    } catch (e: any) {
      const isIdentityCountError = e.message?.toLowerCase().includes("at least 1 identity");
      alert(
        isIdentityCountError
          ? "解除できませんでした。一度ログアウトし、メールアドレスとパスワードで再ログインしてから再度お試しください。"
          : (e.message ?? "解除に失敗しました")
      );
    } finally {
      setUnlinking(false);
    }
  }

  function requestLogout() {
    if (!isOnline) return;
    setShowUserMenu(false);
    if (!hasPassword && !isGoogleLinked) {
      setShowLogoutWarning(true);
    } else {
      handleLogout();
    }
  }

  async function handleLogout() {
    if (!isOnline) return;
    const userId = user?.id;
    if (userId) {
      // 同期待ちの変更はログアウトで破棄されるため、事前に確認する
      let pendingCount = pendingChangesCount;
      try {
        pendingCount = (await listOfflineChanges(userId)).length;
      } catch { /* 件数取得に失敗しても表示中の件数で判定する */ }
      if (pendingCount > 0 && !window.confirm(
        `同期待ちの変更が${pendingCount}件あります。ログアウトするとこの端末のデータと一緒に破棄され、サーバーには反映されません。\nログアウトしますか？`
      )) return;

      // この端末のPush購読を解除する（他の端末の購読は残す）。
      // 残すとログアウト後も通知が届き、次にログインした別ユーザーへ購読が引き継がれてしまう。
      try {
        if ("serviceWorker" in navigator && "PushManager" in window) {
          const registration = await navigator.serviceWorker.getRegistration("/");
          const subscription = await registration?.pushManager.getSubscription();
          if (subscription) {
            const { error } = await supabase.from("push_subscriptions").delete()
              .eq("user_id", userId).eq("endpoint", subscription.endpoint);
            if (error) throw error;
            await subscription.unsubscribe();
          }
        }
      } catch (error) {
        console.error("Push購読の解除に失敗しました", error);
      }

      // オフラインSnapshotと同期待ち変更をこの端末から消す
      try {
        await clearOfflineUserData(userId);
        setPendingChangesCount(0);
      } catch (error) {
        console.error("オフラインデータの消去に失敗しました", error);
      }
    }
    await supabase.auth.signOut();
    window.location.href = "/login";
  }

  // アカウント削除が完了した後: セッションを破棄してログイン画面へ
  async function handleAccountDeleted() {
    if (!isOnline) return;
    if (user) {
      try {
        await clearOfflineUserData(user.id);
      } catch (error) {
        console.error("削除済みアカウントのオフラインデータを消去できませんでした", error);
        alert("アカウントは削除されましたが、この端末に保存されたオフラインデータを消去できませんでした。ブラウザーのサイトデータを削除してください。");
      }
    }
    await supabase.auth.signOut();
    window.location.href = "/login?deleted=1";
  }

  const filtered = search.filtered;
  const taskFilterKey = JSON.stringify([
    search.filterStatus, search.filterTag, search.sortKey, search.sortDir,
    search.titleKeyword, search.assigneeKeyword, search.contactKeyword, search.notesKeyword,
    search.detailTagIds, search.orderedFrom, search.orderedTo,
    search.deadlineFrom, search.deadlineTo, search.priceMin, search.priceMax,
  ]);
  const displayedTasks = filtered.slice(0, visibleTaskCount);
  const hasActiveFilters = search.filterStatus !== "all" || search.filterTag !== "all" || search.activeFilterCount > 0;
  function clearAllFilters() {
    search.setFilterStatus("all");
    search.setFilterTag("all");
    search.clearAdvancedFilters();
  }

  useEffect(() => {
    setVisibleTaskCount(100);
  }, [taskFilterKey]);

  useEffect(() => {
    const imagePaths = new Map(
      tasks.map(task => [task.id, task.images?.[0]?.storage_path])
    );
    setThumbnailUrls(current => {
      let next = current;
      for (const taskId of Object.keys(current)) {
        const path = imagePaths.get(taskId);
        if (!path || thumbnailPathsByTask.current.get(taskId) !== path) {
          if (next === current) next = { ...current };
          delete next[taskId];
          thumbnailPathsByTask.current.delete(taskId);
        }
      }
      return next;
    });
  }, [tasks]);

  useEffect(() => {
    const imageTasks = displayedTasks
      .map(task => ({ taskId: task.id, path: task.images?.[0]?.storage_path }))
      .filter((item): item is { taskId: string; path: string } => !!item.path);
    const pendingTasks = imageTasks.filter(item =>
      !thumbnailUrls[item.taskId] && !requestedThumbnailPaths.current.has(item.path)
    );
    if (pendingTasks.length === 0) return;

    const paths = Array.from(new Set(pendingTasks.map(item => item.path)));
    paths.forEach(path => requestedThumbnailPaths.current.add(path));
    void getSignedImageUrls(paths).then(pathToUrl => {
      const byTaskId: Record<string, string> = {};
      pendingTasks.forEach(({ taskId, path }) => {
        const url = pathToUrl[path];
        if (url) {
          byTaskId[taskId] = url;
          thumbnailPathsByTask.current.set(taskId, path);
        }
      });
      setThumbnailUrls(current => ({ ...current, ...byTaskId }));
    }).catch(error => {
      paths.forEach(path => requestedThumbnailPaths.current.delete(path));
      console.error("タスク画像のサムネイルURL取得に失敗しました", error);
    });
  }, [displayedTasks, thumbnailUrls]);

  const stats = useMemo(() => ({
    total: tasks.length,
    active: tasks.filter(t => t.status !== "done" && t.status !== "cancelled").length,
    done: tasks.filter(t => t.status === "done").length,
  }), [tasks]);

  function openNew() {
    setForm({ ...EMPTY_FORM, ordered_at: todayLocal() });
    setEditId(null);
    setNewTaskId(crypto.randomUUID());
    setPendingImages([]);
    setPendingImageType("preview");
    setShowForm(true);
  }
  // 詳細モーダルから複製: 新規登録フォームに内容を引き継ぐ（画像は引き継がない）。
  // 依頼日は今日、納期・提出日はリセットし、タグは引き継ぐ。
  function openDuplicate(t: Task) {
    setForm({
      title: t.title, assigneeName: t.assignee_name, contact: t.contact ?? "",
      ordered_at: todayLocal(), deadline: "", price: t.price?.toString() ?? "",
      currency: t.currency, status: "pending", submission_date: "", notes: t.notes ?? "",
      tagIds: t.tag_ids ?? [],
      remindBefore: t.remind_before_days == null ? "" : String(t.remind_before_days),
    });
    setEditId(null);
    setNewTaskId(crypto.randomUUID());
    setPendingImages([]);
    setPendingImageType("preview");
    setShowForm(true);
    setDetailId(null);
  }

  // 絞り込み済みリスト（表示上限ではなく全件）をCSVでダウンロードする
  function handleExportCsv() {
    const statusLabel = (status: TaskStatus) =>
      STATUSES.find(s => s.key === status)?.label ?? status;
    const rows: (string | number | null)[][] = [
      ["件名", "依頼先名", "SNS/連絡先", "ステータス", "依頼日", "納期", "提出日", "金額", "通貨", "タグ", "リマインド", "メモ"],
      ...filtered.map(t => [
        t.title, t.assignee_name, t.contact ?? "", statusLabel(t.status),
        t.ordered_at ?? "", t.deadline ?? "", t.submission_date ?? "",
        t.price ?? null, t.currency,
        tagsOf(t).map(tag => tag.name).join(" / "),
        t.remind_before_days == null ? "" : `納期の${formatDaysBefore(t.remind_before_days)}`,
        t.notes ?? "",
      ]),
    ];
    const blob = new Blob([buildCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tsukurist-tasks-${todayLocal()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function openEdit(t: Task) {
    setForm({
      title: t.title, assigneeName: t.assignee_name, contact: t.contact ?? "", ordered_at: t.ordered_at ?? "",
      deadline: t.deadline ?? "", price: t.price?.toString() ?? "", currency: t.currency,
      status: t.status, submission_date: t.submission_date ?? "", notes: t.notes ?? "",
      tagIds: t.tag_ids ?? [],
      remindBefore: t.remind_before_days == null ? "" : String(t.remind_before_days),
    });
    setEditId(t.id); setNewTaskId(null); setShowForm(true); setDetailId(null);
  }

  async function handleSave() {
    if (!form.title.trim() || !form.assigneeName.trim() || !user) return;
    setSaving(true);
    const taskId = editId ?? newTaskId ?? crypto.randomUUID();
    if (!editId && !newTaskId) setNewTaskId(taskId);
    const createdAt = new Date().toISOString();
    const payload: TaskInput = {
      title: form.title.trim(), assignee_name: form.assigneeName.trim(), contact: form.contact.trim() || null,
      ordered_at: form.ordered_at || null, deadline: form.deadline || null,
      price: form.price ? Number(form.price) : null, currency: form.currency,
      status: form.status, submission_date: form.submission_date || null, notes: form.notes || null,
      remind_before_days: form.remindBefore === "" ? null : Number(form.remindBefore),
    };
    const change: OfflineTaskChange = {
      userId: user.id, taskId, action: editId ? "update" : "create",
      values: payload,
      tagIds: form.tagIds, createdAt,
    };
    // タスク本体が保存済みかどうか（部分失敗の案内文言に使う）
    let taskPersisted = false;
    try {
      let savedTask: Task;
      let uploadedImages: TaskImage[] = [];
      let failedImageCount = 0;
      if (!isOnline || !navigator.onLine) {
        await storeOfflineChange(change);
        pendingImages.forEach(image => URL.revokeObjectURL(image.previewUrl));
        setPendingImages([]);
        setShowForm(false);
        setEditId(null);
        setNewTaskId(null);
        if (pendingImages.length > 0) {
          alert("タスクの内容は端末に保存しました。画像は保存されていないため、オンライン復帰後にタスク詳細から追加してください。");
        }
        return;
      }
      if (editId) {
        const existingTask = tasks.find(task => task.id === editId);
        const previousTagIds = existingTask?.tag_ids ?? [];
        const tagsChanged =
          previousTagIds.length !== form.tagIds.length ||
          previousTagIds.some(id => !form.tagIds.includes(id));
        const updatedTask = await updateTask(editId, payload);
        taskPersisted = true;
        if (tagsChanged) await setTaskTags(editId, form.tagIds);
        savedTask = {
          ...existingTask,
          ...updatedTask,
          images: existingTask?.images ?? [],
          tag_ids: form.tagIds,
        };
      } else {
        const newTask = await createTask(payload, taskId);
        taskPersisted = true;
        if (form.tagIds.length > 0) await setTaskTags(taskId, form.tagIds, []);
        savedTask = { ...newTask, images: [], tag_ids: form.tagIds };
        if (pendingImages.length > 0) {
          for (const pi of pendingImages) {
            try {
              uploadedImages.push(await uploadImage(newTask.id, pi.file, pi.imageType, plan));
            } catch (error) {
              if (isNetworkUnavailable(error)) throw error;
              failedImageCount += 1;
            }
            URL.revokeObjectURL(pi.previewUrl);
          }
          setPendingImages([]);
        }
      }
      if (uploadedImages.length > 0) {
        savedTask = { ...savedTask, images: uploadedImages };
      }
      taskOverrides.current.set(savedTask.id, savedTask);
      const nextTasks = [...tasks.filter(task => task.id !== savedTask.id), savedTask]
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
      setTasks(nextTasks);
      setImageCount(count => count + uploadedImages.length);
      void saveOfflineSnapshot({
        userId: user.id,
        tasks: nextTasks,
        tags,
        profile,
        savedAt: new Date().toISOString(),
      }).catch(error => {
        console.error("オフライン用データの保存に失敗しました", error);
      });
      setShowForm(false); setEditId(null); setNewTaskId(null);
      if (failedImageCount > 0) {
        alert(`タスクは登録しましたが、画像${failedImageCount}枚のアップロードに失敗しました。タスク詳細から再度追加してください。`);
      }
    } catch (error) {
      if (isNetworkUnavailable(error)) {
        try {
          await storeOfflineChange(change);
          pendingImages.forEach(image => URL.revokeObjectURL(image.previewUrl));
          setPendingImages([]);
          setShowForm(false);
          setEditId(null);
          setNewTaskId(null);
          if (pendingImages.length > 0) {
            alert("タスクの内容は端末に保存しました。通信エラーのため画像は未保存です。オンライン復帰後にタスク詳細から追加してください。");
          }
        } catch (storageError) {
          console.error("オフライン保存に失敗しました", storageError);
          alert("通信に失敗し、端末にも保存できませんでした。入力内容をコピーしてから再度お試しください。");
        }
      } else if (taskPersisted) {
        alert(editId
          ? "タスクの内容は保存されましたが、タグの保存に失敗しました。再度保存するとタグも反映されます。"
          : "タスクは登録されましたが、タグの保存に失敗しました。再度保存しても同じタスクが更新され、重複はしません。");
      } else {
        alert(error instanceof Error && /タグ/.test(error.message) ? error.message : "保存に失敗しました");
      }
    }
    finally { setSaving(false); }
  }

  async function handleDelete(id: string) {
    try {
      if (!user) throw new Error("ログイン情報を確認できませんでした。");
      const change: OfflineTaskChange = {
        userId: user.id, taskId: id, action: "delete", createdAt: new Date().toISOString(),
      };
      if (!isOnline || !navigator.onLine) {
        await storeOfflineChange(change);
        setDeleteConfirm(null);
        setDetailId(null);
        return;
      }
      await deleteTask(id);
      taskOverrides.current.set(id, null);
      const deletedTask = tasks.find(task => task.id === id);
      const nextTasks = tasks.filter(task => task.id !== id);
      setTasks(nextTasks);
      setImageCount(count => Math.max(0, count - (deletedTask?.images?.length ?? 0)));
      void saveOfflineSnapshot({
        userId: user.id,
        tasks: nextTasks,
        tags,
        profile,
        savedAt: new Date().toISOString(),
      }).catch(error => {
        console.error("オフライン用データの保存に失敗しました", error);
      });
    } catch (error) {
      if (isNetworkUnavailable(error) && user) {
        try {
          await storeOfflineChange({
            userId: user.id, taskId: id, action: "delete", createdAt: new Date().toISOString(),
          });
        } catch (storageError) {
          console.error("削除をオフライン保存できませんでした", storageError);
          alert("削除に失敗し、端末にも保存できませんでした。");
        }
      } else {
        alert(error instanceof Error ? error.message : "削除に失敗しました");
      }
    }
    setDeleteConfirm(null); setDetailId(null);
  }

  useEffect(() => {
    if (!detailId) {
      setDetailItem(null);
      return;
    }
    const item = tasks.find(t => t.id === detailId) ?? null;
    setDetailItem(item);
  }, [detailId, tasks]);

  useEffect(() => {
    if (
      showForm || detailId || showUserMenu || showAccountSettings || showNotificationSettings ||
      showShareSettings || showTagManager || showNameEdit || showPasswordModal || showUnlinkWarning
    ) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [
    showForm, detailId, showUserMenu, showAccountSettings, showNotificationSettings,
    showShareSettings, showTagManager, showNameEdit, showPasswordModal, showUnlinkWarning,
  ]);

  // Escキーでユーザーメニューを閉じる
  useEffect(() => {
    if (!showUserMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowUserMenu(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showUserMenu]);
  const plan = (profile?.plan ?? "free") as Plan;
  const hasCalendarAccess = !!profile && profile.plan !== "free";
  const lastProvider = profile?.last_login_provider ?? null;
  const hasPassword = profile?.has_password ?? true;
  const isGoogleLinked = hasGoogleIdentity(user);
  const displayName = profile?.display_name;
  const userLabel = displayName ?? user?.user_metadata?.full_name ?? (user?.email?.split("@")[0]) ?? "ユーザー";
  const userAvatar = user?.user_metadata?.avatar_url as string | undefined;
  const paymentIssue = profile?.subscription_status === "past_due" && plan !== "free";
  const canChangePassword = !!pwCurrent && pwNew.length >= PASSWORD_MIN_LENGTH && pwNew === pwConfirm;

  if (loading) return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ color: "var(--accent)", fontSize: 15, fontWeight: 600 }}>読み込み中…</div>
    </div>
  );

  return (
    <div className="app-shell" onClick={() => setShowUserMenu(false)}>

      {/* Header */}
      <header className="app-header">
        <div className="app-header-inner">
        <div className="brand">
          <span className="brand-logo">ツクリスト</span>
          <span className="tagline">納期管理</span>
          {profile && <PlanBadge plan={profile.plan} />}
        </div>

        <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
          {/* 統計 */}
          <div className="row" style={{ gap: 16 }}>
            {[["合計", stats.total], ["進行中", stats.active], ["完成", stats.done]].map(([l, v]) => (
              <div key={l as string} className="stat-block">
                <div className="stat-value">{v}</div>
                <div className="stat-label">{l}</div>
              </div>
            ))}
          </div>

          {/* 画像使用量 */}
          {profile && (
            <div style={{ background: "var(--surface)", borderRadius: "var(--radius-md)", padding: "8px 14px" }}>
              <ImageUsageBar plan={plan} imageCount={imageCount} />
            </div>
          )}

          <button onClick={() => setShowContact(true)} disabled={!isOnline}
            className="icon-btn" title={!isOnline ? "お問い合わせはオンライン復帰後に利用できます" : "お問い合わせ"} aria-label="お問い合わせ">
            <Icon name="mail" size={17} />
          </button>

          <button onClick={() => window.location.reload()} disabled={!isOnline}
            className="icon-btn" title={!isOnline ? "画面更新はオンライン復帰後に利用できます" : "画面を更新"} aria-label="画面を更新">
            <Icon name="refresh" size={17} />
          </button>

          <div style={{ position: "relative" }}>
            <button onClick={() => setShowNotifications(true)} disabled={!isOnline}
              className="icon-btn" title={!isOnline ? "お知らせはオンライン復帰後に利用できます" : "お知らせ"} aria-label="お知らせ">
              <Icon name="bell" size={17} />
            </button>
            {notifications.unreadCount > 0 && (
              <span style={{
                position: "absolute", top: -3, right: -3,
                minWidth: 16, height: 16, borderRadius: 999,
                background: "var(--danger)", color: "#fff",
                fontSize: 9, fontWeight: 600, lineHeight: "16px",
                textAlign: "center", padding: "0 3px", pointerEvents: "none",
              }}>
                {notifications.unreadCount > 99 ? "99+" : notifications.unreadCount}
              </span>
            )}
          </div>

          <button onClick={openNew} className="btn btn-primary btn-sm">
            <Icon name="plus" size={15} /> タスクを追加
          </button>

          {/* ユーザーメニュー */}
          <div className="user-menu-wrap" style={{ position: "relative" }} onClick={e => e.stopPropagation()}>
            <button onClick={() => setShowUserMenu(v => !v)}
              className="row" style={{
                gap: 8, background: "var(--surface)",
                border: "1px solid var(--border)", borderRadius: 999, padding: "6px 12px 6px 6px",
                boxShadow: "0 1px 2px rgba(0, 0, 0, 0.06)",
                color: "var(--fg)", fontSize: 13, fontWeight: 600
              }}>
              <span style={{ position: "relative", display: "inline-flex" }}>
                {userAvatar ? (
                  // eslint-disable-next-line @next/next/no-img-element -- 外部ドメインのアバター / blob:URLのプレビューのため next/image を使わない
                  <img src={userAvatar} alt="avatar" style={{ width: 26, height: 26, borderRadius: "50%", objectFit: "cover" }} />
                ) : (
                  <div style={{
                    width: 26, height: 26, borderRadius: "50%", background: "var(--accent-fill)",
                    display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600, color: "#fff"
                  }}>
                    {userLabel.charAt(0).toUpperCase()}
                  </div>
                )}
                {lastProvider === "google" && (
                  <span title="前回はGoogleでログイン" style={{
                    position: "absolute", bottom: -2, right: -2,
                    width: 13, height: 13, borderRadius: "50%",
                    background: "#fff", border: "1px solid var(--border)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                  }}><GoogleLogo size={9} /></span>
                )}
              </span>
              <span style={{ maxWidth: 100, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{userLabel}</span>
              <Icon name="chevronDown" size={13} />
            </button>
            {showUserMenu && (
              <>
                <div className="user-menu-backdrop" onClick={() => setShowUserMenu(false)} aria-hidden="true" />
                <div className="user-menu" role="menu" aria-label="ユーザーメニュー">
                  <div className="user-menu-head">
                    <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user?.email}</div>
                    {profile && <PlanBadge plan={profile.plan} />}
                  </div>

                  <div className="user-menu-label">プラン</div>
                  <button onClick={() => window.location.href = "/pricing"} disabled={!isOnline}
                    title={!isOnline ? "プラン変更はオンライン復帰後に利用できます" : undefined} className="user-menu-item accent">
                    <span className="user-menu-item-icon"><Icon name="creditCard" size={17} /></span>
                    <span>プランをアップグレード</span>
                  </button>
                  {profile?.plan === "premium" && (
                    <button onClick={() => { setShowShareSettings(true); setShowUserMenu(false); }} disabled={!isOnline}
                      title={!isOnline ? "共有ページ設定はオンライン復帰後に利用できます" : undefined} className="user-menu-item">
                      <span className="user-menu-item-icon"><Icon name="link" size={17} /></span>
                      <span>共有ページを設定</span>
                    </button>
                  )}

                  <div className="user-menu-label">通知</div>
                  <button onClick={() => { setShowNotificationSettings(true); setShowUserMenu(false); }}
                    className="user-menu-item">
                    <span className="user-menu-item-icon"><Icon name="bell" size={17} /></span>
                    <span>通知設定</span>
                  </button>

                  <div className="user-menu-label">データ</div>
                  <button onClick={() => { setShowTagManager(true); setShowUserMenu(false); }} disabled={!isOnline}
                    title={!isOnline ? "タグ管理はオンライン復帰後に利用できます" : undefined} className="user-menu-item">
                    <span className="user-menu-item-icon"><Icon name="tag" size={17} /></span>
                    <span>タグを管理</span>
                  </button>
                  <button onClick={() => window.location.href = "/tools"} className="user-menu-item">
                    <span className="user-menu-item-icon"><Icon name="calendar" size={17} /></span>
                    <span>無料ツール</span>
                  </button>

                  <div className="user-menu-label">アカウント</div>
                  <button onClick={() => { setShowAccountSettings(true); setShowUserMenu(false); }} disabled={!isOnline}
                    title={!isOnline ? "アカウント設定はオンライン復帰後に利用できます" : undefined} className="user-menu-item">
                    <span className="user-menu-item-icon"><Icon name="user" size={17} /></span>
                    <span>アカウント設定</span>
                  </button>
                  {profile?.is_admin && (
                    <button onClick={() => window.location.href = "/admin"} disabled={!isOnline} className="user-menu-item accent">
                      <span className="user-menu-item-icon"><Icon name="users" size={17} /></span>
                      <span>管理者ページ</span>
                    </button>
                  )}
                  <button onClick={requestLogout} disabled={!isOnline}
                    title={!isOnline ? "ログアウトはオンライン復帰後に利用できます" : undefined} className="user-menu-item danger" style={{ fontWeight: 600 }}>
                    <span className="user-menu-item-icon"><Icon name="logout" size={17} /></span>
                    <span>ログアウト</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      </header>

      {checkoutSync && (
        <div className="container" style={{ paddingTop: 12 }}>
          <div role="status" style={{
            padding: "12px 16px", borderRadius: "var(--radius-md)", fontSize: 13, lineHeight: 1.6,
            background: checkoutSync === "updated" ? "var(--success-soft)" : "var(--accent-soft)",
            color: checkoutSync === "updated" ? "var(--success)" : "var(--accent)",
          }}>
            {checkoutSync === "checking" && "決済を確認しています。プラン情報が反映されるまで少しお待ちください。"}
            {checkoutSync === "updated" && "プランの更新が完了しました。"}
            {checkoutSync === "pending" && "決済は完了していますが、プラン情報の反映を確認できませんでした。画面を再読み込みしてください。解決しない場合はサポートへお問い合わせください。"}
          </div>
        </div>
      )}

      {(!isOnline || pendingChangesCount > 0 || offlineMessage) && (
        <div className="container" style={{ paddingTop: 12 }}>
          <div role="status" aria-live="polite" className="row" style={{
            justifyContent: "space-between", gap: 12, flexWrap: "wrap",
            padding: "12px 16px", borderRadius: "var(--radius-md)", fontSize: 13, lineHeight: 1.6,
            background: !isOnline ? "var(--warn-soft)" : "var(--accent-soft)",
            color: !isOnline ? "var(--warn)" : "var(--accent)",
          }}>
            <span>
              {!isOnline && (
                <strong style={{ display: "block", marginBottom: pendingChangesCount > 0 ? 4 : 0 }}>
                  オフライン — 端末内のデータを表示中
                </strong>
              )}
              {!isOnline && "タスクの追加・変更・削除はこの端末に保存され、接続回復後に同期されます。"}
              {pendingChangesCount > 0 && (
                <span style={{ display: "block", fontWeight: 600 }}>
                  同期前の変更: {pendingChangesCount}件（この端末に保存済み）
                </span>
              )}
              {!isOnline && pendingChangesCount === 0 && "同期前の変更はありません。"}
              {offlineMessage ? ` ${offlineMessage}` : ""}
            </span>
            {pendingChangesCount > 0 && (
              <span className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {isOnline && (
                  <button onClick={() => void load()} disabled={syncing} className="btn btn-secondary btn-sm">
                    {syncing ? "同期中…" : "今すぐ同期"}
                  </button>
                )}
                <button onClick={() => void handleDiscardPendingChanges()} disabled={syncing} className="btn btn-secondary btn-sm">
                  同期待ちを破棄
                </button>
              </span>
            )}
          </div>
        </div>
      )}

      {loadingRemainingTasks && (
        <div className="container" role="status" aria-live="polite" style={{
          paddingTop: 10, color: "var(--muted)", fontSize: 12,
        }}>
          残りのタスクを読み込み中…
        </div>
      )}

      {/* 支払い失敗の警告（Stripeの再試行中） */}
      {paymentIssue && (
        <div className="container" style={{ paddingTop: 12 }}>
          <div className="row" style={{
            gap: 12, padding: "12px 16px", borderRadius: "var(--radius-md)", justifyContent: "space-between", flexWrap: "wrap",
            background: "var(--warn-soft)", color: "var(--warn)", fontSize: 13,
          }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <Icon name="alert" size={16} />
              有料プランのお支払いを確認できませんでした。支払い方法を更新してください。
            </span>
            <button onClick={handlePortal} disabled={!isOnline} className="btn btn-primary btn-sm">支払い方法を更新</button>
          </div>
        </div>
      )}

      {/* フィルタ＋ソート＋詳細検索パネル（TaskApp/DemoApp共通コンポーネント） */}
      <TaskSearchBar search={search} tags={tags} />

      {/* 表示切替（リスト / カレンダー） */}
      <div className="container row" style={{ justifyContent: "flex-end", paddingTop: 12, gap: 8, flexWrap: "wrap" }}>
        <button onClick={handleExportCsv} disabled={filtered.length === 0}
          className="btn btn-secondary btn-sm" title="絞り込み結果をCSVでダウンロード">
          CSVエクスポート（{filtered.length}件）
        </button>
        <div className="seg" role="group" aria-label="表示形式">
          <button className={view === "list" ? "on" : ""} aria-pressed={view === "list"} onClick={() => changeView("list")}>リスト</button>
          <button
            className={view === "calendar" && hasCalendarAccess ? "on" : ""}
            aria-pressed={view === "calendar" && hasCalendarAccess}
            aria-label="カレンダー表示"
            onClick={handleCalendarClick}
          >
            カレンダー
          </button>
        </div>
      </div>

      {/* リスト / カレンダー */}
      <main className="container task-main" style={{ paddingTop: 16, paddingBottom: 60 }}>
        {view === "calendar" && hasCalendarAccess ? (
          <TaskCalendar tasks={filtered} onSelect={id => setDetailId(id)} />
        ) : (
          <>
            {filtered.length === 0 && (
              <div style={{ textAlign: "center", color: "var(--meta)", marginTop: 60, fontSize: 14 }}>
                {loadingRemainingTasks ? (
                  "検索対象を読み込み中…"
                ) : tasks.length === 0 ? (
                  <>
                    <div style={{ marginBottom: 16 }}>まだタスクがありません。最初のタスクを追加してみましょう。</div>
                    <div className="row" style={{ justifyContent: "center", gap: 10, flexWrap: "wrap" }}>
                      <button onClick={openNew} className="btn btn-primary btn-sm">
                        <Icon name="plus" size={15} /> タスクを追加
                      </button>
                      <a href="/guide" className="btn btn-secondary btn-sm">使い方を見る</a>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ marginBottom: 16 }}>条件に一致するタスクがありません</div>
                    {hasActiveFilters && (
                      <button onClick={clearAllFilters} className="btn btn-secondary btn-sm">
                        条件をクリア
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="task-grid">
              {displayedTasks.map(t => (
                <TaskListCard
                  key={t.id}
                  title={t.title}
                  assigneeName={t.assignee_name}
                  contact={t.contact}
                  status={t.status}
                  deadline={t.deadline}
                  price={t.price}
                  imageCount={t.images?.length ?? 0}
                  thumbnailUrl={thumbnailUrls[t.id]}
                  tags={tagsOf(t)}
                  onClick={() => setDetailId(t.id)}
                />
              ))}
            </div>
            {filtered.length > displayedTasks.length && (
              <div style={{ textAlign: "center", marginTop: 20 }}>
                <button
                  onClick={() => setVisibleTaskCount(count => count + 100)}
                  className="btn btn-secondary"
                >
                  さらに100件表示（{displayedTasks.length} / {filtered.length}件）
                </button>
              </div>
            )}
          </>
        )}
      </main>

      {/* 詳細モーダル */}
      {detailItem && (
        <div className="modal-overlay" style={{ touchAction: "none" }} onClick={() => setDetailId(null)}>
          <div role="dialog" aria-modal="true" className="modal-sheet" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 19, marginBottom: 8 }}>{detailItem.title}</div>
                  <StatusBadge status={detailItem.status} />
                </div>
                <button onClick={() => setDetailId(null)} className="icon-btn" aria-label="閉じる"
                  style={{ background: "var(--surface)", border: "1px solid var(--border-soft)", color: "var(--fg)" }}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
            <div className="modal-body">
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <tbody>
                  {([
                    ["依頼先名", detailItem.assignee_name],
                    ["SNS/連絡先", detailItem.contact || "—"],
                    ["依頼日", fmtDate(detailItem.ordered_at)],
                    ["納期", fmtDate(detailItem.deadline)],
                    ["提出日", fmtDate(detailItem.submission_date)],
                    ["リマインド", detailItem.remind_before_days == null ? "—" : `納期の${formatDaysBefore(detailItem.remind_before_days)}`],
                    ["金額", fmtPrice(detailItem.price, detailItem.currency)],
                    ["タグ", tagsOf(detailItem).length > 0
                      ? <span className="row" style={{ gap: 4, flexWrap: "wrap" }}>{tagsOf(detailItem).map(t => <span key={t.id} className="tag-pill">{t.name}</span>)}</span>
                      : "—"],
                    ["メモ", detailItem.notes || "—"],
                  ] as [string, React.ReactNode][]).map(([label, val]) => (
                    <tr key={label}>
                      <td style={{ padding: "8px 0", color: "var(--muted)", fontWeight: 600, width: 120, verticalAlign: "top" }}>{label}</td>
                      <td style={{ padding: "8px 0", color: "var(--fg)", wordBreak: "break-all" }}>{val}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ImageSection task={detailItem} plan={plan} isOnline={isOnline} totalImageCount={imageCount} onUpdated={load} />
            </div>
            <div className="modal-footer">
              <div className="row" style={{ gap: 10, marginTop: 16 }}>
                <button onClick={() => openEdit(detailItem)} className="btn btn-primary" style={{ flex: 1 }}>編集</button>
                <button onClick={() => openDuplicate(detailItem)} className="btn btn-secondary" style={{ flex: 1 }}>複製</button>
                <button onClick={() => setDeleteConfirm(detailItem.id)} className="btn btn-danger" style={{ flex: 1 }}>削除</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* アカウント削除（本人による即時削除） */}
      <DeleteAccountModal
        open={showDeleteAccount}
        onClose={() => setShowDeleteAccount(false)}
        email={user?.email ?? ""}
        hasPassword={hasPassword}
        plan={plan}
        onDeleted={handleAccountDeleted}
        online={isOnline}
      />
      <ShareSettingsModal open={showShareSettings} onClose={() => setShowShareSettings(false)} online={isOnline} />
      <AccountSettingsModal
        open={showAccountSettings}
        onClose={() => setShowAccountSettings(false)}
        online={isOnline}
        hasPassword={hasPassword}
        isGoogleLinked={isGoogleLinked}
        linking={linking}
        isAdmin={!!profile?.is_admin}
        onEditName={() => { setShowAccountSettings(false); setNameInput(profile?.display_name ?? ""); setNameError(null); setShowNameEdit(true); }}
        onPassword={() => { setShowAccountSettings(false); openPasswordModal(); }}
        onLinkGoogle={() => { setShowAccountSettings(false); void handleLinkGoogle(); }}
        onUnlinkGoogle={() => { setShowAccountSettings(false); requestUnlinkGoogle(); }}
        onDeleteAccount={() => { setShowAccountSettings(false); setShowDeleteAccount(true); }}
      />

      {showCalendarUpgrade && (
        <div className="modal-overlay" onClick={() => setShowCalendarUpgrade(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="calendar-upgrade-title"
            className="modal-compact" style={{ maxWidth: 400, textAlign: "left" }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 18, marginBottom: 10 }} id="calendar-upgrade-title">
              カレンダーは有料プランの機能です
            </div>
            <p style={{ color: "var(--muted)", fontSize: 14, lineHeight: 1.7, margin: "0 0 20px" }}>
              プランをアップグレードすると、タスクをカレンダーで確認できます。
            </p>
            <div className="row" style={{ gap: 10 }}>
              <button onClick={() => setShowCalendarUpgrade(false)} className="btn btn-secondary" style={{ flex: 1 }}>
                あとで
              </button>
              <button onClick={() => { window.location.href = "/pricing"; }} className="btn btn-primary" style={{ flex: 1 }}>
                プランを見る
              </button>
            </div>
          </div>
        </div>
      )}

      {/* タグの管理 */}
      <TagManagerModal
        open={showTagManager}
        tags={tags}
        onClose={() => setShowTagManager(false)}
        onRename={handleRenameTag}
        onDelete={handleDeleteTag}
        disabled={!isOnline}
      />

      {/* 名前編集モーダル */}
      {showNameEdit && (
        <div className="modal-overlay" onClick={() => setShowNameEdit(false)}>
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 360, textAlign: "left" }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 20 }}>表示名を変更</div>
            <input
              value={nameInput}
              disabled={!isOnline}
              onChange={e => setNameInput(e.target.value)}
              onKeyDown={e => e.key === "Enter" && handleSaveName()}
              placeholder="例: 山田太郎"
              maxLength={30}
              className="input"
              style={{ marginBottom: 16 }}
            />
            {nameError && (
              <div role="alert" style={{ marginBottom: 16, fontSize: 13, color: "var(--danger)", lineHeight: 1.6 }}>
                {nameError}
              </div>
            )}
            <div className="row" style={{ gap: 10 }}>
              <button onClick={() => setShowNameEdit(false)} className="btn btn-secondary" style={{ flex: 1 }}>
                キャンセル
              </button>
              <button onClick={handleSaveName} disabled={!isOnline || !nameInput.trim()} className="btn btn-primary" style={{ flex: 2 }}>
                保存する
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 連携解除の警告モーダル */}
      {showUnlinkWarning && (
        <div className="modal-overlay" onClick={() => !unlinking && setShowUnlinkWarning(false)}>
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 400, textAlign: "left" }} onClick={e => e.stopPropagation()}>
            {!hasPassword ? (
              <>
                <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 12, textAlign: "center" }}>
                  現在Googleアカウントが唯一のログイン手段です
                </div>
                <div style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.8, marginBottom: 22 }}>
                  他のログイン手段が無いため、このままではGoogle連携を解除できません。
                  解除するには、先に<strong style={{ color: "var(--fg)" }}>パスワードを設定</strong>していただくか、
                  利用をやめる場合は<strong style={{ color: "var(--fg)" }}>アカウントを削除</strong>してください。
                </div>
                <div className="stack" style={{ gap: 10 }}>
                  <button onClick={() => { setShowUnlinkWarning(false); openPasswordModal(); }} className="btn btn-primary btn-block">
                    パスワードを設定する
                  </button>
                  <button onClick={() => { setShowUnlinkWarning(false); setShowDeleteAccount(true); }} className="btn btn-danger btn-block">
                    アカウントを削除する
                  </button>
                  <button onClick={() => setShowUnlinkWarning(false)} className="btn btn-secondary btn-block">
                    キャンセル
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 12, textAlign: "center" }}>
                  Google連携を解除しますか？
                </div>
                <div style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.7, marginBottom: 20, textAlign: "center" }}>
                  解除後もメールアドレスとパスワードでログインできます。
                </div>
                <div style={{
                  fontSize: 12, color: "var(--warn)", lineHeight: 1.7, marginBottom: 20,
                  background: "var(--warn-soft)", borderRadius: "var(--radius-md)", padding: "12px 14px"
                }}>
                  直近でパスワードを設定した場合、稀に解除がうまく反映されないことがあります。
                  その場合は一度<strong>ログアウトし、メールアドレスとパスワードで再ログイン</strong>してから、
                  もう一度お試しください。
                </div>
                <div className="row" style={{ gap: 10 }}>
                  <button onClick={() => setShowUnlinkWarning(false)} disabled={unlinking} className="btn btn-secondary" style={{ flex: 1 }}>
                    キャンセル
                  </button>
                  <button onClick={handleUnlinkGoogle} disabled={!isOnline || unlinking} className="btn btn-danger-solid" style={{ flex: 1 }}>
                    {unlinking ? "解除中…" : "解除する"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* パスワード設定/変更モーダル */}
      {showPasswordModal && (
        <div className="modal-overlay" onClick={() => !pwSaving && setShowPasswordModal(false)}>
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 380, textAlign: "left" }} onClick={e => e.stopPropagation()}>
            {pwDone ? (
              <>
                <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 10, textAlign: "center" }}>
                  {hasPassword ? "パスワードを変更しました" : "設定用メールを送信しました"}
                </div>
                {!hasPassword && (
                  <div style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.7, marginBottom: 20, textAlign: "center" }}>
                    メール内のリンクから新しいパスワードを設定してください。<br />
                    設定が完了すると、次回からメールアドレスとパスワードでもログインできます。
                  </div>
                )}
                <button onClick={() => setShowPasswordModal(false)} className="btn btn-primary btn-block">
                  閉じる
                </button>
              </>
            ) : hasPassword ? (
              <>
                <div style={{ fontWeight: 600, fontSize: 18, marginBottom: 8 }}>パスワードを変更</div>
                {pwError && (
                  <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: "var(--radius-md)", fontSize: 13, background: "var(--danger-soft)", color: "var(--danger)" }}>
                    {pwError}
                  </div>
                )}
                <div style={{ display: "grid", gap: 12, marginBottom: 12 }}>
                  <div style={{ position: "relative" }}>
                    <input type={showPwCurrent ? "text" : "password"} placeholder="現在のパスワード" value={pwCurrent}
                      onChange={e => setPwCurrent(e.target.value)} autoComplete="current-password" className="input" style={{ paddingRight: 48 }} />
                    <button type="button" onClick={() => setShowPwCurrent(!showPwCurrent)}
                      aria-label={showPwCurrent ? "現在のパスワードを隠す" : "現在のパスワードを表示"}
                      className="icon-btn" style={{ position: "absolute", right: 6, top: 5, color: "var(--muted)" }}>
                      <Icon name={showPwCurrent ? "eyeOff" : "eye"} size={18} />
                    </button>
                  </div>
                  <div style={{ position: "relative" }}>
                    <input type={showPwNew ? "text" : "password"} placeholder={`新しいパスワード（${PASSWORD_MIN_LENGTH}文字以上）`} value={pwNew}
                      onChange={e => setPwNew(e.target.value)} minLength={PASSWORD_MIN_LENGTH} autoComplete="new-password" className="input" style={{ paddingRight: 48 }} />
                    <button type="button" onClick={() => setShowPwNew(!showPwNew)}
                      aria-label={showPwNew ? "新しいパスワードを隠す" : "新しいパスワードを表示"}
                      className="icon-btn" style={{ position: "absolute", right: 6, top: 5, color: "var(--muted)" }}>
                      <Icon name={showPwNew ? "eyeOff" : "eye"} size={18} />
                    </button>
                  </div>
                  <div style={{ position: "relative" }}>
                    <input type={showPwConfirm ? "text" : "password"} placeholder="新しいパスワード（確認）" value={pwConfirm}
                      onChange={e => setPwConfirm(e.target.value)} autoComplete="new-password" className="input" style={{ paddingRight: 48 }} />
                    <button type="button" onClick={() => setShowPwConfirm(!showPwConfirm)}
                      aria-label={showPwConfirm ? "確認用パスワードを隠す" : "確認用パスワードを表示"}
                      className="icon-btn" style={{ position: "absolute", right: 6, top: 5, color: "var(--muted)" }}>
                      <Icon name={showPwConfirm ? "eyeOff" : "eye"} size={18} />
                    </button>
                  </div>
                </div>
                <div aria-live="polite" style={{
                  display: "grid", gap: 5, marginBottom: 18, padding: "10px 12px",
                  borderRadius: "var(--radius-md)", background: "var(--surface)", fontSize: 12,
                }}>
                  <div style={{ fontWeight: 600, color: "var(--fg-2)", marginBottom: 2 }}>変更ボタンが有効になる条件</div>
                  {[
                    { label: "現在のパスワードを入力", met: !!pwCurrent },
                    { label: `新しいパスワードが${PASSWORD_MIN_LENGTH}文字以上`, met: pwNew.length >= PASSWORD_MIN_LENGTH },
                    { label: "新しいパスワードと確認用が一致", met: !!pwConfirm && pwNew === pwConfirm },
                  ].map(condition => (
                    <div key={condition.label} className="row" style={{ gap: 6, color: condition.met ? "var(--success)" : "var(--muted)" }}>
                      <Icon name={condition.met ? "check" : "close"} size={14} />
                      <span>{condition.label}</span>
                    </div>
                  ))}
                  <div style={{ color: "var(--muted)", marginTop: 2 }}>
                    現在のパスワードが正しいことも必要です（変更時に確認します）。
                  </div>
                </div>
                <div className="row" style={{ gap: 10 }}>
                  <button onClick={() => setShowPasswordModal(false)} disabled={pwSaving} className="btn btn-secondary" style={{ flex: 1 }}>
                    キャンセル
                  </button>
                  <button
                    onClick={handleSavePassword}
                    disabled={!isOnline || pwSaving || !canChangePassword}
                    className="btn btn-primary" style={{ flex: 2 }}>
                    {pwSaving ? "処理中…" : "変更する"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontWeight: 600, fontSize: 18, marginBottom: 8 }}>パスワードを設定</div>
                <p style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.7, marginBottom: 16 }}>
                  現在Googleアカウントでログインしています。設定用のメールを送信しますので、
                  メール内のリンクから新しいパスワードを設定してください。
                  設定すると、次回からメールアドレスとパスワードでもログインできるようになります。
                </p>
                {pwError && (
                  <div style={{ marginBottom: 14, padding: "10px 14px", borderRadius: "var(--radius-md)", fontSize: 13, background: "var(--danger-soft)", color: "var(--danger)" }}>
                    {pwError}
                  </div>
                )}
                <div className="row" style={{ gap: 10 }}>
                  <button onClick={() => setShowPasswordModal(false)} disabled={pwSaving} className="btn btn-secondary" style={{ flex: 1 }}>
                    キャンセル
                  </button>
                  <button onClick={handleSavePassword} disabled={!isOnline || pwSaving} className="btn btn-primary" style={{ flex: 2 }}>
                    {pwSaving ? "送信中…" : "設定用メールを送信する"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 削除確認 */}
      {deleteConfirm && (
        <div className="modal-overlay">
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 340 }}>
            <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>本当に削除しますか？</div>
            <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 24 }}>この操作は元に戻せません。</div>
            <div className="row" style={{ gap: 10 }}>
              <button onClick={() => setDeleteConfirm(null)} className="btn btn-secondary" style={{ flex: 1 }}>キャンセル</button>
              <button onClick={() => handleDelete(deleteConfirm)} className="btn btn-danger-solid" style={{ flex: 1 }}>削除する</button>
            </div>
          </div>
        </div>
      )}

      {/* ログアウトの警告モーダル */}
      {showLogoutWarning && (
        <div className="modal-overlay" onClick={() => setShowLogoutWarning(false)}>
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 400, textAlign: "left" }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 12, textAlign: "center" }}>
              ログアウトしますか？
            </div>
            <div style={{
              fontSize: 13, color: "var(--danger)", lineHeight: 1.8, marginBottom: 20,
              background: "var(--danger-soft)", borderRadius: "var(--radius-md)", padding: "14px 16px"
            }}>
              <strong>このアカウントはパスワード未設定・Google連携もされていません。</strong><br />
              ログアウトすると、再度ログインする手段がなくなる可能性があります。<br />
              先に「パスワードを設定」または「Googleと連携する」ことを強く推奨します。
            </div>
            <div className="row" style={{ gap: 10 }}>
              <button onClick={() => setShowLogoutWarning(false)} className="btn btn-secondary" style={{ flex: 1 }}>
                キャンセル
              </button>
              <button onClick={handleLogout} className="btn btn-danger-solid" style={{ flex: 1 }}>
                それでもログアウト
              </button>
            </div>
          </div>
        </div>
      )}

      {/* フォームモーダル */}
      {showForm && (
        <div className="modal-overlay" style={{ touchAction: "none" }}
          onClick={() => { pendingImages.forEach(pi => URL.revokeObjectURL(pi.previewUrl)); setPendingImages([]); setShowForm(false); setEditId(null); setNewTaskId(null); }}>
          <div role="dialog" aria-modal="true" className="modal-sheet" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ fontWeight: 600, fontSize: 19, marginBottom: 12 }}>
                {editId ? "タスクを編集" : "新規タスクを登録"}
              </div>
            </div>
            <div className="modal-body">
              <div style={{ display: "grid", gap: 16, paddingBottom: 8 }}>
                <Field label="件名 *"><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="例: 名刺デザイン一式" className="input" /></Field>
                <Field label="依頼先名 *"><input value={form.assigneeName} onChange={e => setForm({ ...form, assigneeName: e.target.value })} placeholder="例: 田中デザイン事務所" className="input" /></Field>
                <Field label="SNS/連絡先（X ID等）"><input value={form.contact} onChange={e => setForm({ ...form, contact: e.target.value })} placeholder="例: @your_handle" className="input" /></Field>
                <DateField label="依頼日" value={form.ordered_at} onChange={v => setForm({ ...form, ordered_at: v })} />
                <DateField label="納期" value={form.deadline} onChange={v => setForm({ ...form, deadline: v })} />
                <Field label="リマインド（納期の何日前に通知）">
                  <select value={form.remindBefore} onChange={e => setForm({ ...form, remindBefore: e.target.value })} className="select">
                    <option value="">設定しない</option>
                    {TASK_REMIND_OPTIONS.map(n => <option key={n} value={n}>{formatDaysBefore(n)}</option>)}
                  </select>
                  <div className="text-meta" style={{ marginTop: 6, lineHeight: 1.6 }}>
                    {form.deadline
                      ? "このタスクだけの追加の通知です。通知をオンにした端末に、通知時刻に届きます。"
                      : "納期を設定すると有効になります。"}
                  </div>
                </Field>
                <DateField label="提出日" value={form.submission_date} onChange={v => setForm({ ...form, submission_date: v })} />
                <Field label="金額（円）">
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={form.price ? Number(form.price).toLocaleString("ja-JP") : ""}
                    onChange={e => {
                      const raw = e.target.value.replace(/,/g, "").replace(/[^0-9]/g, "");
                      setForm({ ...form, price: raw });
                    }}
                    onFocus={e => { e.target.value = form.price; }}
                    onBlur={e => { if (form.price) { e.target.value = Number(form.price).toLocaleString("ja-JP"); } }}
                    placeholder="例: 5,000"
                    className="input"
                  />
                </Field>
                <Field label="ステータス">
                  <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as TaskStatus })} className="select">
                    {STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label="タグ（カテゴリ・案件名など）">
                  <TagPicker
                    tags={tags}
                    selectedIds={form.tagIds}
                    onChange={ids => setForm({ ...form, tagIds: ids })}
                    onCreate={handleCreateTag}
                    canCreate={isOnline}
                  />
                </Field>
                <Field label="メモ">
                  <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
                    placeholder="仕様の指定や注意点など" className="textarea" style={{ minHeight: 70 }} />
                </Field>

                {!editId && (() => {
                  const limit = PLAN_LIMITS[plan].imageLimit;
                  const currentTotal = imageCount;
                  const pendingCount = pendingImages.length;
                  const totalAfter = currentTotal + pendingCount;
                  const atLimit = limit !== null && totalAfter >= limit;
                  return (
                    <Field label="画像（登録後にも追加できます）">
                      {pendingImages.length > 0 && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(80px,1fr))", gap: 8, marginBottom: 10 }}>
                          {pendingImages.map(pi => (
                            <div key={pi.id} style={{ position: "relative", borderRadius: "var(--radius-md)", overflow: "hidden", border: "1px solid var(--border-soft)", background: "var(--surface)" }}>
                              {/* eslint-disable-next-line @next/next/no-img-element -- 外部ドメインのアバター / blob:URLのプレビューのため next/image を使わない */}
                              <img src={pi.previewUrl} alt={pi.file.name}
                                style={{ width: "100%", aspectRatio: "1", objectFit: "cover" }} />
                              <div className="tag" style={{ position: "absolute", top: 3, left: 3 }}>
                                {IMAGE_TYPES.find(t => t.key === pi.imageType)?.label}
                              </div>
                              <button type="button" aria-label={`${pi.file.name}を取り除く`} disabled={!isOnline}
                                onClick={() => {
                                  URL.revokeObjectURL(pi.previewUrl);
                                  setPendingImages(prev => prev.filter(x => x.id !== pi.id));
                                }}
                                className="icon-btn" style={{ position: "absolute", top: 3, right: 3, width: 20, height: 20, background: "rgba(0,0,0,0.55)", border: "none", opacity: isOnline ? 1 : 0.5, cursor: isOnline ? "pointer" : "not-allowed" }}>
                                <Icon name="close" size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <select
                          disabled={!isOnline}
                          value={pendingImageType}
                          onChange={e => setPendingImageType(e.target.value as ImageType)}
                          className="select" style={{ width: "auto", padding: "8px 12px" }}>
                          {IMAGE_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                        </select>
                        <label className={cx("btn", "btn-secondary", "grow")} style={{
                          borderStyle: "dashed", cursor: (!isOnline || atLimit) ? "not-allowed" : "pointer",
                          color: atLimit ? "var(--danger)" : "var(--accent)",
                        }}>
                          {!isOnline ? "オンライン時に画像を追加できます" : atLimit ? `上限に達しています（${limit}枚）` : "画像を追加"}
                          <input type="file" accept={IMAGE_ACCEPT} disabled={!isOnline || atLimit} style={{ display: "none" }}
                            onChange={e => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const validationError = validateImageFile(file);
                              if (validationError) {
                                alert(validationError);
                                e.target.value = "";
                                return;
                              }
                              const previewUrl = URL.createObjectURL(file);
                              setPendingImages(prev => [...prev, {
                                id: `${Date.now()}-${Math.random()}`,
                                file,
                                imageType: pendingImageType,
                                previewUrl,
                              }]);
                              e.target.value = "";
                            }} />
                        </label>
                      </div>
                      {pendingImages.length > 0 && (
                        <div className="text-meta" style={{ marginTop: 6 }}>
                          ※ 登録ボタンを押すと画像もまとめてアップロードされます
                        </div>
                      )}
                    </Field>
                  );
                })()}
              </div>
            </div>
            <div className="modal-footer">
              <div className="row" style={{ gap: 10, marginTop: 16 }}>
                <button onClick={() => {
                  pendingImages.forEach(pi => URL.revokeObjectURL(pi.previewUrl));
                  setPendingImages([]);
                  setShowForm(false); setEditId(null); setNewTaskId(null);
                }} className="btn btn-secondary" style={{ flex: 1 }}>キャンセル</button>
                <button onClick={handleSave} disabled={!form.title.trim() || !form.assigneeName.trim() || saving} className="btn btn-primary" style={{ flex: 2 }}>
                  {saving
                    ? (pendingImages.length > 0 && !editId ? `登録・画像アップロード中…` : "保存中…")
                    : editId ? "更新する" : pendingImages.length > 0 ? `登録する（画像${pendingImages.length}枚）` : "登録する"
                  }
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ゲストデータの取り込み確認 */}
      {guestImportTasks && guestImportTasks.length > 0 && (
        <div className="modal-overlay">
          <div role="dialog" aria-modal="true" aria-label="ゲストデータの取り込み確認" className="modal-compact" style={{ maxWidth: 420 }}>
            <div style={{ fontWeight: 600, fontSize: 17, marginBottom: 10 }}>ゲストモードのデータを引き継ぎますか？</div>
            <div style={{ color: "var(--fg-2)", fontSize: 14, lineHeight: 1.8, marginBottom: 16 }}>
              このブラウザのゲストモードに、タスク{guestImportTasks.length}件
              {guestImageCount(guestImportTasks) > 0 && <>と画像{guestImageCount(guestImportTasks)}枚</>}
              が保存されています。アカウントに取り込むと、通知や端末間同期も使えるようになります。
              画像はプランの上限（{plan === "premium" ? "無制限" : `${PLAN_LIMITS[plan].imageLimit}枚`}）の範囲で取り込みます。
            </div>
            <label className="row" style={{ gap: 8, fontSize: 14, marginBottom: 16, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={guestDeleteAfterImport}
                onChange={e => setGuestDeleteAfterImport(e.target.checked)}
              />
              取り込み後にゲストデータを削除する
            </label>
            {guestImportError && (
              <div role="alert" style={{ color: "var(--danger)", fontSize: 13, lineHeight: 1.7, marginBottom: 16 }}>
                {guestImportError}
              </div>
            )}
            <div style={{ display: "grid", gap: 10 }}>
              <button onClick={handleGuestImport} disabled={guestImporting || !isOnline} className="btn btn-primary">
                {guestImporting ? "取り込み中…" : "アカウントに取り込む"}
              </button>
              <div className="row" style={{ gap: 10 }}>
                <button onClick={handleGuestImportDismiss} disabled={guestImporting} className="btn btn-secondary" style={{ flex: 1 }}>
                  今はしない
                </button>
                <button onClick={handleGuestImportDelete} disabled={guestImporting} className="btn btn-danger" style={{ flex: 1 }}>
                  ゲストデータを削除
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ContactModal open={showContact} onClose={() => setShowContact(false)} />

      <NotificationSettingsModal
        open={showNotificationSettings}
        onClose={() => setShowNotificationSettings(false)}
        userId={user?.id ?? null}
        online={isOnline}
      />

      <NotificationsModal
        open={showNotifications}
        onClose={() => setShowNotifications(false)}
        announcements={notifications.announcements}
        releases={notifications.releases}
        unreadAnnouncementIds={notifications.unreadAnnouncementIds}
        hasUnreadRelease={notifications.hasUnreadRelease}
        loading={notifications.loading}
        onMarkAnnouncementRead={notifications.markAnnouncementRead}
        onMarkAllAnnouncementsRead={notifications.markAllAnnouncementsRead}
        onMarkReleasesRead={notifications.markReleasesRead}
      />

      <InstallPromptBanner />

      {/* フッター */}
      <footer className="app-footer">
        <div className="footer-links">
          {[
            { href: "/about", label: "運営者・サービスについて" },
            { href: "/guide", label: "使い方" },
            { href: "/tools", label: "無料ツール" },
            { href: "/terms", label: "利用規約" },
            { href: "/privacy", label: "プライバシーポリシー" },
            { href: "/tokusho", label: "特定商取引法" },
          ].map(link => (
            <a key={link.href} href={link.href}>{link.label}</a>
          ))}
        </div>
        <div className="text-meta" style={{ marginTop: 10 }}>© 2026 ツクリスト</div>
      </footer>
    </div>
  );
}

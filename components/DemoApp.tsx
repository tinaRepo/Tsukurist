"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import ContactModal from "@/components/ContactModal";
import NotificationsModal from "@/components/NotificationsModal";
import { useNotifications } from "@/hooks/useNotifications";
import { useTaskSearch } from "@/hooks/useTaskSearch";
import type { TaskStatus, ImageType } from "@/lib/supabase";
import {
  STATUSES, IMAGE_TYPES, fmtDate, fmtPrice,
  Field, DateField, StatusBadge, TaskListCard, Icon, cx,
} from "@/components/TaskShared";
import { TaskSearchBar } from "@/components/TaskSearchBar";
import { buildCsv } from "@/lib/csv";
import {
  GUEST_MAX_TASKS, GUEST_MAX_IMAGES_PER_TASK, GUEST_MAX_IMAGES_TOTAL,
  GUEST_MAX_IMAGE_DATA_CHARS,
  loadGuestTasks, saveGuestTasks, clearGuestTasks,
  guestImageCount, guestImageDataChars, compressGuestImage,
  type GuestTask, type GuestImage,
} from "@/lib/guest-tasks";

const TaskCalendar = dynamic(() => import("@/components/TaskCalendar"), { ssr: false });

// ============================================================
// NOTE: ステータス定義・画像タイプ・日付/金額フォーマッタ・Field/DateField/
// StatusBadge・検索条件のロジックとUIは TaskApp.tsx と共通のため、
// components/TaskShared.tsx・hooks/useTaskSearch.ts・
// components/TaskSearchBar.tsx からimportしている。見た目は
// app/globals.css・app/components.css の共通クラスのみで構成する。
//
// ゲストモード: タスクと圧縮済み画像を localStorage に保存し、リロード・再訪でも残る。
// サーバーには送られない。納期通知・端末間同期・共有ページはログイン／有料の特典。
// 画像アップロード・プラン制限まわりはTaskAppがSupabase Storage・
// 実際の課金プランを使うのに対し、ここはブラウザ内保存で完結するため、
// 意図的に共通化していない。
// ============================================================

// ---- ゲスト専用の型は lib/guest-tasks.ts（GuestTask / GuestImage）----

type FormValues = {
  title: string; assigneeName: string; contact: string;
  ordered_at: string; deadline: string; submission_date: string;
  price: string; status: TaskStatus; notes: string;
};

const EMPTY_FORM: FormValues = {
  title: "", assigneeName: "", contact: "", ordered_at: "", deadline: "",
  submission_date: "", price: "", status: "pending", notes: "",
};

function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

function GuestImageSection({ task, totalImageCount, totalImageChars, onChange }: {
  task: GuestTask;
  totalImageCount: number;
  totalImageChars: number;
  onChange: (images: GuestImage[]) => void;
}) {
  const [imageType, setImageType] = useState<ImageType>("preview");
  const [preview, setPreview] = useState<string | null>(null);
  const [previewFileName, setPreviewFileName] = useState<string>("");
  const [imageError, setImageError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const images = task.images;
  const atLimit = images.length >= GUEST_MAX_IMAGES_PER_TASK || totalImageCount >= GUEST_MAX_IMAGES_TOTAL;

  function handleDownload(url: string, fileName: string) {
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || atLimit || adding) return;
    setAdding(true);
    setImageError(null);
    try {
      const dataUrl = await compressGuestImage(file);
      if (totalImageChars + dataUrl.length > GUEST_MAX_IMAGE_DATA_CHARS) {
        setImageError("ゲストモードの画像保存容量の上限に達しています。画像を減らすか、登録してご利用ください。");
        return;
      }
      onChange([...images, { id: uid(), dataUrl, imageType, fileName: file.name }]);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : "画像を保存できませんでした。");
    } finally {
      setAdding(false);
    }
  }

  function handleDelete(id: string) {
    onChange(images.filter(i => i.id !== id));
  }

  return (
    <div style={{ marginTop: 24 }}>
      <div className="field-label" style={{ marginBottom: 12 }}>添付画像（ゲスト: 1タスク最大{GUEST_MAX_IMAGES_PER_TASK}枚・全体{GUEST_MAX_IMAGES_TOTAL}枚まで、このブラウザに保存）</div>
      {images.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(100px,1fr))", gap: 8, marginBottom: 12 }}>
          {images.map(img => {
            const typeLabel = IMAGE_TYPES.find(t => t.key === img.imageType)?.label ?? img.imageType;
            return (
              <div key={img.id} style={{ position: "relative", borderRadius: "var(--radius-md)", overflow: "hidden", border: "1px solid var(--border-soft)", background: "var(--surface)" }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内の一時URL（blob:）のプレビューのため、画像最適化の対象外 */}
                <img src={img.dataUrl} alt={img.fileName} onClick={() => { setPreview(img.dataUrl); setPreviewFileName(img.fileName); }}
                  style={{ width: "100%", aspectRatio: "1", objectFit: "cover", cursor: "pointer" }} />
                <div className="tag" style={{ position: "absolute", top: 4, left: 4 }}>{typeLabel}</div>
                <button onClick={() => handleDelete(img.id)} className="icon-btn"
                  style={{ position: "absolute", top: 4, right: 4, width: 22, height: 22, background: "rgba(0,0,0,0.55)", border: "none" }}>
                  <Icon name="close" size={12} />
                </button>
                <button onClick={e => { e.stopPropagation(); handleDownload(img.dataUrl, img.fileName); }}
                  title="ダウンロード" className="icon-btn"
                  style={{ position: "absolute", bottom: 4, right: 4, width: 22, height: 22, background: "rgba(0,0,0,0.55)", border: "none" }}>
                  <Icon name="download" size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <select value={imageType} onChange={e => setImageType(e.target.value as ImageType)}
          className="select" style={{ width: "auto", padding: "8px 12px" }}>
          {IMAGE_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
        <label className={cx("btn", "btn-secondary", "grow")} style={{
          borderStyle: "dashed", cursor: atLimit ? "not-allowed" : "pointer",
          color: atLimit ? "var(--danger)" : "var(--accent)",
        }}>
          {adding ? "保存中…" : atLimit ? `上限に達しました（全体${GUEST_MAX_IMAGES_TOTAL}枚まで）` : "画像を追加"}
          <input type="file" accept="image/*" onChange={handleUpload} disabled={atLimit || adding} style={{ display: "none" }} />
        </label>
      </div>
      {imageError && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{imageError}</div>}
      {preview && (
        <div onClick={() => setPreview(null)} style={{ position: "fixed", inset: 0, background: "rgba(11,11,15,0.85)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center", cursor: "zoom-out" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内の一時URL（blob:）のプレビューのため、画像最適化の対象外 */}
          <img src={preview} alt="preview" style={{ maxWidth: "90vw", maxHeight: "90vh", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-lg)" }} />
          <button
            onClick={e => { e.stopPropagation(); handleDownload(preview, previewFileName); }}
            className="btn btn-inverse"
            style={{ position: "fixed", bottom: 40, left: "50%", transform: "translateX(-50%)", zIndex: 501 }}>
            <Icon name="download" size={16} /> ダウンロード
          </button>
        </div>
      )}
    </div>
  );
}

export default function DemoApp({ returnPath, onBack }: {
  returnPath: string | null;
  onBack: () => void;
}) {
  const [tasks, setTasks] = useState<GuestTask[]>([]);
  const search = useTaskSearch(tasks);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormValues>(EMPTY_FORM);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showContact, setShowContact] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showSharePreview, setShowSharePreview] = useState(false);
  const [demoPortfolioCaptions, setDemoPortfolioCaptions] = useState([
    "キャラクターイラスト",
    "配信用バナー",
    "アイコンデザイン",
  ]);
  const [pendingImages, setPendingImages] = useState<GuestImage[]>([]);
  const [pendingImageType, setPendingImageType] = useState<ImageType>("preview");
  const [pendingImageError, setPendingImageError] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "calendar">("list");
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const loadedRef = useRef(false);

  // 初回読み込み（読み込み前に空配列で上書きしないよう loaded でガードする）
  useEffect(() => {
    const result = loadGuestTasks();
    setTasks(result.tasks);
    if (result.error) setStorageError(result.error);
    loadedRef.current = true;
    setLoaded(true);
  }, []);

  // 変更のたびに localStorage へ保存。失敗（容量超過等）は画面に表示する
  useEffect(() => {
    if (!loadedRef.current) return;
    try {
      saveGuestTasks(tasks);
      setStorageError(prev => (prev && prev.startsWith("ゲストデータを保存できませんでした") ? null : prev));
    } catch {
      setStorageError("ゲストデータを保存できませんでした。ブラウザの保存容量が不足している可能性があります。画像やタスクを減らすか、登録してご利用ください。");
    }
  }, [tasks]);

  const notifications = useNotifications(null, null);

  const filtered = search.filtered;

  const stats = {
    total: tasks.length,
    active: tasks.filter(t => t.status !== "done" && t.status !== "cancelled").length,
    done: tasks.filter(t => t.status === "done").length,
  };

  const detailItem = detailId ? tasks.find(t => t.id === detailId) ?? null : null;

  function openNew() {
    if (tasks.length >= GUEST_MAX_TASKS) {
      setStorageError(`ゲストモードではタスクは${GUEST_MAX_TASKS}件までです。登録すると件数の上限なく使えます。`);
      return;
    }
    setForm(EMPTY_FORM); setEditId(null); setPendingImages([]); setPendingImageType("preview"); setPendingImageError(null); setShowForm(true);
  }
  function openEdit(t: GuestTask) {
    setForm({
      title: t.title, assigneeName: t.assignee_name, contact: t.contact ?? "", ordered_at: t.ordered_at ?? "",
      deadline: t.deadline ?? "", submission_date: t.submission_date ?? "",
      price: t.price?.toString() ?? "", status: t.status, notes: t.notes ?? ""
    });
    setEditId(t.id); setShowForm(true); setDetailId(null);
  }

  function handleSave() {
    if (!form.title || !form.assigneeName) return;
    const now = new Date().toISOString();
    const existing = editId ? tasks.find(t => t.id === editId) : undefined;
    const payload: GuestTask = {
      id: editId ?? uid(),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      title: form.title, assignee_name: form.assigneeName, contact: form.contact || undefined,
      ordered_at: form.ordered_at || undefined, deadline: form.deadline || undefined,
      submission_date: form.submission_date || undefined,
      price: form.price ? Number(form.price) : undefined,
      status: form.status, notes: form.notes || undefined,
      images: editId ? (existing?.images ?? []) : pendingImages,
    };
    if (editId) {
      setTasks(prev => prev.map(t => t.id === editId ? payload : t));
    } else {
      setTasks(prev => [payload, ...prev]);
    }
    setPendingImages([]);
    setShowForm(false); setEditId(null);
  }

  function handleDelete(id: string) {
    setTasks(prev => prev.filter(t => t.id !== id));
    setDeleteConfirm(null); setDetailId(null);
  }

  function handleImagesChange(taskId: string, images: GuestImage[]) {
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, images, updated_at: new Date().toISOString() } : t));
  }

  function handleClearAll() {
    try {
      clearGuestTasks();
    } catch { /* 消せなくても画面上は空にする */ }
    setTasks([]);
    setShowClearConfirm(false);
    setDetailId(null);
    setStorageError(null);
  }

  // 絞り込み済みリストをCSVでダウンロードする（ログイン側と同じ lib/csv を使用）
  function handleExportCsv() {
    const statusLabel = (status: TaskStatus) => STATUSES.find(s => s.key === status)?.label ?? status;
    const rows: (string | number | null)[][] = [
      ["件名", "依頼先名", "SNS/連絡先", "ステータス", "依頼日", "納期", "提出日", "金額", "通貨", "メモ"],
      ...filtered.map(t => [
        t.title, t.assignee_name, t.contact ?? "", statusLabel(t.status),
        t.ordered_at ?? "", t.deadline ?? "", t.submission_date ?? "",
        t.price ?? null, "JPY", t.notes ?? "",
      ]),
    ];
    const blob = new Blob([buildCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tsukurist-guest-tasks-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div style={{ minHeight: "100vh" }} onClick={() => setShowUserMenu(false)}>

      {/* ゲストモードの案内バナー */}
      <div className="row" style={{
        background: "var(--fg)", color: "var(--bg)",
        justifyContent: "center", padding: "10px 16px", fontSize: 13, gap: 16, flexWrap: "wrap", textAlign: "center"
      }}>
        <span>
          <strong>ゲストモード</strong> — 登録なしで使えます。データはこのブラウザに保存され、再訪しても残ります。
          納期通知・端末間同期・共有ページは登録後に使えます。
        </span>
        <span className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
          <a href="/login?mode=signup" className="btn btn-inverse-outline btn-sm" style={{ textDecoration: "none" }}>
            無料で登録する
          </a>
          <button onClick={onBack} disabled={!returnPath} className="btn btn-inverse-outline btn-sm">
            {returnPath === "/pricing" ? "課金ページに戻る" : "ログインする"}
          </button>
        </span>
      </div>
      {storageError && (
        <div role="alert" style={{
          background: "var(--danger-bg, #fdecec)", color: "var(--danger)",
          padding: "10px 16px", fontSize: 13, textAlign: "center",
        }}>
          {storageError}
        </div>
      )}

      {/* Header */}
      <header className="app-header">
        <div className="app-header-inner">
        <div className="brand">
          <span className="brand-logo">ツクリスト</span>
          <span className="tagline">納期管理</span>
        </div>
        <div className="row demo-header-actions" style={{ gap: 16, flexWrap: "wrap" }}>
          <div className="row" style={{ gap: 16 }}>
            {[["合計", stats.total], ["進行中", stats.active], ["完成", stats.done]].map(([l, v]) => (
              <div key={l as string} className="stat-block">
                <div className="stat-value">{v}</div>
                <div className="stat-label">{l}</div>
              </div>
            ))}
          </div>
          <button onClick={() => setShowContact(true)} className="icon-btn" title="お問い合わせ">
            <Icon name="mail" size={17} />
          </button>
          <button onClick={() => window.location.reload()} className="icon-btn" title="画面を更新" aria-label="画面を更新">
            <Icon name="refresh" size={17} />
          </button>
          <button onClick={() => setShowNotifications(true)} className="icon-btn" title="お知らせ">
            <Icon name="bell" size={17} />
          </button>
          <button onClick={() => setShowSharePreview(true)} className="btn btn-secondary btn-sm demo-share-button">
            <Icon name="link" size={15} /> 共有ページのサンプル
          </button>
          <button onClick={openNew} className="btn btn-primary btn-sm">
            <Icon name="plus" size={15} /> タスクを追加
          </button>
          <div style={{ position: "relative" }} onClick={e => e.stopPropagation()}>
            <button onClick={() => setShowUserMenu(v => !v)}
              className="row" style={{
                gap: 8, background: "rgba(255,255,255,0.06)",
                border: "1px solid var(--border-on-inverse)", borderRadius: 999, padding: "6px 12px 6px 6px",
                color: "var(--fg-on-inverse)", fontSize: 13, fontWeight: 600
              }}>
              <div style={{
                width: 26, height: 26, borderRadius: "50%", background: "var(--accent)",
                display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600
              }}>G</div>
              <span>ゲスト</span>
              <Icon name="chevronDown" size={13} />
            </button>
            {showUserMenu && (
              <div className="user-menu">
                <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border-soft)" }}>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>ゲストモード（このブラウザに保存中）</div>
                  <span className="badge badge-accent">タスク{tasks.length} / {GUEST_MAX_TASKS}件・画像{guestImageCount(tasks)} / {GUEST_MAX_IMAGES_TOTAL}枚</span>
                </div>
                <a href="/login?mode=signup" className="user-menu-item" style={{ display: "block", textDecoration: "none" }}>
                  無料で登録して引き継ぐ
                </a>
                <button className="user-menu-item" onClick={() => { setShowUserMenu(false); setShowClearConfirm(true); }}>
                  ゲストデータをすべて削除
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      </header>

      <TaskSearchBar search={search} />

      <div className="container row" style={{ justifyContent: "space-between", paddingTop: 12, flexWrap: "wrap", gap: 8 }}>
        <button onClick={handleExportCsv} disabled={filtered.length === 0}
          className="btn btn-secondary btn-sm" title="絞り込み結果をCSVでダウンロード">
          CSVエクスポート（{filtered.length}件）
        </button>
        <div className="seg" role="group" aria-label="表示形式">
          <button className={view === "list" ? "on" : ""} aria-pressed={view === "list"} onClick={() => setView("list")}>リスト</button>
          <button className={view === "calendar" ? "on" : ""} aria-pressed={view === "calendar"} onClick={() => setView("calendar")}>
            カレンダー
          </button>
        </div>
      </div>

      <main className="container" style={{ paddingTop: 20, paddingBottom: 60, maxWidth: 900 }}>
        {view === "calendar" ? (
          <TaskCalendar tasks={filtered} onSelect={id => setDetailId(id)} />
        ) : (
          <>
            {loaded && filtered.length === 0 && (
              <div style={{ textAlign: "center", marginTop: 60 }}>
                <div style={{ color: "var(--meta)", fontSize: 14, marginBottom: 8 }}>タスクがありません</div>
                <div className="text-meta">「タスクを追加」から、登録なしでそのまま使い始められます。入力内容はこのブラウザに保存されます。</div>
              </div>
            )}
            <div style={{ display: "grid", gap: 10 }}>
              {filtered.map(t => (
                <TaskListCard
                  key={t.id}
                  title={t.title}
                  assigneeName={t.assignee_name}
                  contact={t.contact}
                  status={t.status}
                  deadline={t.deadline}
                  price={t.price}
                  imageCount={t.images.length}
                  thumbnailUrl={t.images[0]?.dataUrl}
                  onClick={() => setDetailId(t.id)}
                />
              ))}
            </div>
          </>
        )}
      </main>

      {/* 詳細モーダル */}
      {detailItem && (
        <div className="modal-overlay demo-modal-overlay" style={{ touchAction: "none" }} onClick={() => setDetailId(null)}>
          <div role="dialog" aria-modal="true" className="modal-sheet" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 19, marginBottom: 8 }}>{detailItem.title}</div>
                  <StatusBadge status={detailItem.status} />
                </div>
                <button onClick={() => setDetailId(null)} className="icon-btn"
                  style={{ background: "var(--surface)", border: "1px solid var(--border-soft)", color: "var(--fg)" }}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
            <div className="modal-body">
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <tbody>
                  {[
                    ["依頼先名", detailItem.assignee_name],
                    ["SNS/連絡先", detailItem.contact || "—"],
                    ["依頼日", fmtDate(detailItem.ordered_at)],
                    ["納期", fmtDate(detailItem.deadline)],
                    ["提出日", fmtDate(detailItem.submission_date)],
                    ["金額", fmtPrice(detailItem.price)],
                    ["メモ", detailItem.notes || "—"],
                  ].map(([label, val]) => (
                    <tr key={label}>
                      <td style={{ padding: "8px 0", color: "var(--muted)", fontWeight: 600, width: 120, verticalAlign: "top" }}>{label}</td>
                      <td style={{ padding: "8px 0", color: "var(--fg)", wordBreak: "break-all" }}>{val}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <GuestImageSection
                task={detailItem}
                totalImageCount={guestImageCount(tasks)}
                totalImageChars={guestImageDataChars(tasks)}
                onChange={images => handleImagesChange(detailItem.id, images)}
              />
            </div>
            <div className="modal-footer">
              <div className="row" style={{ gap: 10, marginTop: 16 }}>
                <button onClick={() => openEdit(detailItem)} className="btn btn-primary" style={{ flex: 1 }}>編集</button>
                <button onClick={() => setDeleteConfirm(detailItem.id)} className="btn btn-danger" style={{ flex: 1 }}>削除</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 削除確認 */}
      {deleteConfirm && (
        <div className="modal-overlay demo-modal-overlay">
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

      {/* フォームモーダル */}
      {showForm && (
        <div className="modal-overlay demo-modal-overlay" style={{ touchAction: "none" }}
          onClick={() => { setPendingImages([]); setShowForm(false); setEditId(null); }}>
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
                <DateField label="提出日" value={form.submission_date} onChange={v => setForm({ ...form, submission_date: v })} />
                <Field label="金額（円）">
                  <input
                    type="text"
                    inputMode="numeric"
                    value={form.price ? Number(form.price.replace(/,/g, "")).toLocaleString() : ""}
                    onChange={e => {
                      const raw = e.target.value.replace(/,/g, "").replace(/[^0-9]/g, "");
                      setForm({ ...form, price: raw });
                    }}
                    placeholder="例: 5,000"
                    className="input"
                  />
                </Field>
                <Field label="ステータス">
                  <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as TaskStatus })} className="select">
                    {STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label="メモ">
                  <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}
                    placeholder="仕様の指定や注意点など" className="textarea" style={{ minHeight: 70 }} />
                </Field>

                {!editId && (
                  <Field label="画像（登録後にも追加できます）">
                    {pendingImages.length > 0 && (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(80px,1fr))", gap: 8, marginBottom: 10 }}>
                        {pendingImages.map(pi => (
                          <div key={pi.id} style={{ position: "relative", borderRadius: "var(--radius-md)", overflow: "hidden", border: "1px solid var(--border-soft)", background: "var(--surface)" }}>
                            {/* eslint-disable-next-line @next/next/no-img-element -- ブラウザ内の一時URL（blob:）のプレビューのため、画像最適化の対象外 */}
                            <img src={pi.dataUrl} alt={pi.fileName} style={{ width: "100%", aspectRatio: "1", objectFit: "cover" }} />
                            <div className="tag" style={{ position: "absolute", top: 3, left: 3 }}>
                              {IMAGE_TYPES.find(t => t.key === pi.imageType)?.label}
                            </div>
                            <button type="button"
                              onClick={() => setPendingImages(prev => prev.filter(x => x.id !== pi.id))}
                              className="icon-btn" style={{ position: "absolute", top: 3, right: 3, width: 20, height: 20, background: "rgba(0,0,0,0.55)", border: "none" }}>
                              <Icon name="close" size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <select value={pendingImageType} onChange={e => setPendingImageType(e.target.value as ImageType)}
                        className="select" style={{ width: "auto", padding: "8px 12px" }}>
                        {IMAGE_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                      </select>
                      <label className={cx("btn", "btn-secondary", "grow")} style={{
                        borderStyle: "dashed",
                        cursor: pendingImages.length >= GUEST_MAX_IMAGES_PER_TASK || guestImageCount(tasks) + pendingImages.length >= GUEST_MAX_IMAGES_TOTAL ? "not-allowed" : "pointer",
                        color: pendingImages.length >= GUEST_MAX_IMAGES_PER_TASK || guestImageCount(tasks) + pendingImages.length >= GUEST_MAX_IMAGES_TOTAL ? "var(--danger)" : "var(--accent)",
                      }}>
                        {pendingImages.length >= GUEST_MAX_IMAGES_PER_TASK || guestImageCount(tasks) + pendingImages.length >= GUEST_MAX_IMAGES_TOTAL ? `上限（全体${GUEST_MAX_IMAGES_TOTAL}枚まで）` : "画像を追加"}
                        <input type="file" accept="image/*" disabled={pendingImages.length >= GUEST_MAX_IMAGES_PER_TASK || guestImageCount(tasks) + pendingImages.length >= GUEST_MAX_IMAGES_TOTAL} style={{ display: "none" }}
                          onChange={async e => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            setPendingImageError(null);
                            try {
                              const dataUrl = await compressGuestImage(file);
                              const usedChars = guestImageDataChars(tasks) + pendingImages.reduce((sum, pi) => sum + pi.dataUrl.length, 0);
                              if (usedChars + dataUrl.length > GUEST_MAX_IMAGE_DATA_CHARS) {
                                setPendingImageError("ゲストモードの画像保存容量の上限に達しています。画像を減らすか、登録してご利用ください。");
                                return;
                              }
                              setPendingImages(prev => [...prev, { id: uid(), dataUrl, imageType: pendingImageType, fileName: file.name }]);
                            } catch (err) {
                              setPendingImageError(err instanceof Error ? err.message : "画像を保存できませんでした。");
                            }
                          }} />
                      </label>
                    </div>
                    {pendingImages.length > 0 && (
                      <div className="text-meta" style={{ marginTop: 6 }}>※ 登録ボタンを押すと画像も一緒にこのブラウザへ保存されます</div>
                    )}
                    {pendingImageError && <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 6 }}>{pendingImageError}</div>}
                  </Field>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <div className="row" style={{ gap: 10, marginTop: 16 }}>
                <button onClick={() => {
                  setPendingImages([]);
                  setShowForm(false); setEditId(null);
                }} className="btn btn-secondary" style={{ flex: 1 }}>キャンセル</button>
                <button onClick={handleSave} disabled={!form.title || !form.assigneeName} className="btn btn-primary" style={{ flex: 2 }}>
                  {editId ? "更新する" : pendingImages.length > 0 ? `登録する（画像${pendingImages.length}枚）` : "登録する"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showSharePreview && (
        <div className="modal-overlay demo-modal-overlay" onClick={() => setShowSharePreview(false)}>
          <div role="dialog" aria-modal="true" aria-label="共有ページのサンプル" className="modal-sheet demo-share-preview" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 19 }}>共有ページのサンプル</div>
                <button onClick={() => setShowSharePreview(false)} className="icon-btn"
                  style={{ background: "var(--surface)", border: "1px solid var(--border-soft)", color: "var(--fg)" }}
                  aria-label="閉じる">
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
            <div className="modal-body">
              <div className="demo-share-page">
                <div className="text-meta" style={{ fontWeight: 600, marginBottom: 14 }}>ツクリスト | 共有ページ</div>
                <h2 style={{ fontSize: 28, lineHeight: 1.4, margin: "0 0 12px" }}>デモクリエイター</h2>
                <p style={{ color: "var(--fg-2)", lineHeight: 1.8, whiteSpace: "pre-wrap", margin: "0 0 24px" }}>
                  イラスト・デザインのご依頼を受付中です。丁寧なヒアリングで、ご希望に合わせた作品を制作します。
                </p>
                <div className="demo-share-metrics">
                  {[
                    ["依頼受付", "受付中"],
                    ["現在対応中", "2件"],
                    ["受付可能", "3件"],
                    ["累計完了", "28件"],
                  ].map(([label, value]) => (
                    <div key={label} style={{ padding: 16, borderRadius: "var(--radius-md)", background: "var(--surface-2, var(--bg))" }}>
                      <div className="text-meta" style={{ marginBottom: 8 }}>{label}</div>
                      <div style={{ fontSize: 22, fontWeight: 600 }}>{value}</div>
                    </div>
                  ))}
                </div>
                <div style={{ display: "grid", justifyItems: "start", gap: 8, marginTop: 24 }}>
                  {["x.com", "instagram.com", "pixiv.net"].map(host => (
                    <span key={host} className="btn btn-secondary share-page-social-link" style={{ cursor: "default" }}>
                      <span className="share-page-social-host">{host} のプロフィールを見る</span>
                      <span aria-hidden="true" style={{ display: "inline-flex", flexShrink: 0 }}><Icon name="external" size={14} /></span>
                    </span>
                  ))}
                </div>
                <section style={{ marginTop: 28 }}>
                  <h3 style={{ fontSize: 18, marginBottom: 12 }}>実績</h3>
                  <div className="demo-share-gallery">
                    {demoPortfolioCaptions.map((caption, index) => (
                      <div key={index} className={`demo-share-art demo-share-art-${index + 1}`}>
                        <input
                          value={caption}
                          maxLength={120}
                          aria-label={`実績画像 ${index + 1} の説明`}
                          onChange={event => setDemoPortfolioCaptions(current => current.map((value, currentIndex) =>
                            currentIndex === index ? event.target.value : value
                          ))}
                          style={{ width: "100%", minWidth: 0, padding: "6px 8px", border: "1px solid rgba(255,255,255,0.55)", borderRadius: 6, background: "rgba(0,0,0,0.2)", color: "#fff", font: "inherit" }}
                        />
                      </div>
                    ))}
                  </div>
                </section>
                <footer className="text-meta" style={{ marginTop: 32, textAlign: "center" }}>
                  Powered by ツクリスト
                </footer>
              </div>
            </div>
            <div className="modal-footer">
              <div className="text-meta" style={{ textAlign: "center" }}>
                これは表示イメージです。サンプル内容は公開されません。
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ゲストデータ全削除の確認 */}
      {showClearConfirm && (
        <div className="modal-overlay demo-modal-overlay">
          <div role="dialog" aria-modal="true" className="modal-compact" style={{ maxWidth: 360 }}>
            <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>ゲストデータをすべて削除しますか？</div>
            <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 24, lineHeight: 1.7 }}>
              このブラウザに保存されたタスク{tasks.length}件と画像{guestImageCount(tasks)}枚がすべて消えます。この操作は元に戻せません。
            </div>
            <div className="row" style={{ gap: 10 }}>
              <button onClick={() => setShowClearConfirm(false)} className="btn btn-secondary" style={{ flex: 1 }}>キャンセル</button>
              <button onClick={handleClearAll} className="btn btn-danger-solid" style={{ flex: 1 }}>すべて削除する</button>
            </div>
          </div>
        </div>
      )}

      {/* ゲストモードの説明（検索から来た人向けの案内も兼ねる） */}
      <section className="container" style={{ maxWidth: 900, paddingTop: 8, paddingBottom: 40 }}>
        <h1 style={{ fontSize: 20, margin: "0 0 12px" }}>登録なしで使える納期管理ツール（ゲストモード）</h1>
        <p style={{ color: "var(--fg-2)", lineHeight: 1.9, fontSize: 14, margin: "0 0 16px" }}>
          ツクリストは、外注・依頼の納期、進捗、金額、確認用画像をまとめて管理するツールです。
          このページのゲストモードでは、アカウント登録なしでそのままタスク管理を始められます。
          入力したタスクと画像はこのブラウザの中だけに保存され、サーバーには送られません。
          ページを再読み込みしたり、後日また開いたりしても、同じブラウザならデータは残ります。
        </p>
        <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", fontSize: 14, lineHeight: 1.8 }}>
          <div>
            <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>ゲストモードでできること</h2>
            <ul style={{ margin: 0, paddingLeft: 20, color: "var(--fg-2)" }}>
              <li>タスクの登録・編集・削除（{GUEST_MAX_TASKS}件まで）</li>
              <li>ステータス管理、検索・絞り込み、カレンダー表示</li>
              <li>確認用・作業中・完成画像の添付（全体{GUEST_MAX_IMAGES_TOTAL}枚まで、圧縮して保存）</li>
              <li>絞り込み結果のCSVエクスポート</li>
            </ul>
          </div>
          <div>
            <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>登録すると使えること</h2>
            <ul style={{ margin: 0, paddingLeft: 20, color: "var(--fg-2)" }}>
              <li>納期が近づいたときの通知（全プラン）</li>
              <li>スマホとPCなど、端末間での同期</li>
              <li>実績を公開できる共有ページ（有料プラン）</li>
              <li>タスク件数の上限なし、画像は無料プランで{GUEST_MAX_IMAGES_TOTAL}枚から</li>
            </ul>
          </div>
        </div>
        <p style={{ color: "var(--muted)", lineHeight: 1.9, fontSize: 13, margin: "16px 0" }}>
          ゲストモードのデータは、ブラウザの履歴・サイトデータを削除すると消えます。
          別のブラウザや端末にも引き継がれません。大切なデータは、無料登録してアカウントへ引き継ぐことをおすすめします。
          登録後にログインすると、ゲストで作ったタスクと画像を取り込むかどうか確認が表示されます。
        </p>
        <a href="/login?mode=signup" className="btn btn-primary" style={{ textDecoration: "none" }}>
          無料で登録して引き継ぐ
        </a>
      </section>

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

      <ContactModal open={showContact} onClose={() => setShowContact(false)} />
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
    </div>
  );
}

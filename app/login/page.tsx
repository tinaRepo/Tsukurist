"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { supabase, isValidEmailFormat, DISPLAY_NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH, toJapaneseAuthError } from "@/lib/supabase";
import ContactModal from "@/components/ContactModal";
import { GoogleLogo, Icon } from "@/components/TaskShared";

type Mode = "login" | "signup" | "reset";

// Google Identity Services（GIS）でログインすると、Googleのアカウント選択画面に
// Supabaseのドメイン（〜.supabase.co）ではなく自サイトのドメインが表示される。
// NEXT_PUBLIC_GOOGLE_CLIENT_ID が未設定の環境では従来のOAuthリダイレクト方式にフォールバックする。
const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: Record<string, unknown>) => void;
          renderButton: (el: HTMLElement, options: Record<string, unknown>) => void;
        };
      };
    };
  }
}

// GISスクリプトは一度だけ読み込み、モード切替（ログイン⇔新規登録）で
// 再ダウンロード・再描画待ちにならないようPromiseを共有する（#175）
let gisScriptPromise: Promise<void> | null = null;
function loadGisScript(): Promise<void> {
  if (window.google) return Promise.resolve();
  gisScriptPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { gisScriptPromise = null; reject(new Error("GIS script load failed")); };
    document.head.appendChild(script);
  });
  return gisScriptPromise;
}

// 前回ログインプロバイダの保存は画面遷移を待たせない。
// keepalive付きで投げっぱなしにし、遷移後もリクエストを完了させる（#175）
function saveLastLoginProvider(accessToken: string, provider: "google" | "email") {
  fetch("/api/auth/last-login-provider", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ provider }),
    keepalive: true,
  }).catch(error => console.error("failed to save last login provider:", error));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// ログインページ
export default function LoginPage() {
  const router = useRouter();
  // ログイン後の遷移はフルリロード（window.location）ではなくクライアント遷移にする。
  // HTML・JSの再取得と再パースがなくなり「処理中…」の表示時間が短くなる（#175続き）。
  // 認証CookieはSupabaseクライアントが設定済みのため、サーバー側の判定にも乗る。
  // 以前は未ログイン時のLPがルーターキャッシュに残る対策で router.refresh() も
  // 併用していたが、RSCを二重取得して遷移が遅くなっていた。next.config.js の
  // staleTimes.dynamic=0 で動的ルートはキャッシュ再利用されなくなったため、
  // replace の1回取得だけでログイン後の画面が返る（#181）。
  const goHome = useCallback(() => { router.replace("/"); }, [router]);
  const [mode, setMode] = useState<Mode>("login");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const [showContact, setShowContact] = useState(false);
  const [lastProvider, setLastProvider] = useState<string | null>(null);
  const [gisFailed, setGisFailed] = useState(false);
  const googleButtonRef = useRef<HTMLDivElement>(null);

  const isEmailValid = isValidEmailFormat(email);
  const isPasswordValid = mode === "reset" || (mode === "login" ? password.length > 0 : password.length >= PASSWORD_MIN_LENGTH);
  const isDisplayNameValid = mode !== "signup" || (displayName.trim().length > 0 && displayName.trim().length <= DISPLAY_NAME_MAX_LENGTH);

  const isSubmitDisabled =
    loading ||
    !email ||
    !isEmailValid ||
    (mode !== "reset" && !isPasswordValid) ||
    !isDisplayNameValid;

  // ログイン済みの場合はトップページにリダイレクト
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isDemo = params.get("demo") === "1";
    if (isDemo) {
      window.location.replace("/demo");
      return;
    }
    if (params.get("mode") === "signup") {
      setMode("signup");
    }
    if (params.get("deleted") === "1") {
      setMessage({ type: "success", text: "アカウントを削除しました。ご利用ありがとうございました。" });
    }

    if (params.get("error") === "reset_link_invalid") {
      setMessage({
        type: "error",
        text: "パスワード設定・リセット用リンクを確認できませんでした。ログイン画面からメールを再送信してください。",
      });
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      if (data.session) goHome();
    });
  }, [goHome]);

  // ログイン後のアプリ本体（TaskApp）のJSチャンクをアイドル時に先読みする。
  // ログイン成功後に初めてダウンロード・パースすると「処理中…」が長くなるため、
  // アカウント選択や入力をしている間に済ませておく（#181）。
  useEffect(() => {
    const preload = () => { void import(/* webpackPrefetch: true */ "@/components/TaskApp"); };
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idleWindow.requestIdleCallback && idleWindow.cancelIdleCallback) {
      const id = idleWindow.requestIdleCallback(preload, { timeout: 3000 });
      return () => idleWindow.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(preload, 1000);
    return () => window.clearTimeout(id);
  }, []);

  // ログイン画面にアクセスした際に、前回のログインプロバイダを取得して表示する
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("demo") === "1" || params.get("deleted") === "1") {
      setLastProvider(null);
      return () => { cancelled = true; };
    }

    fetch("/api/auth/last-login-provider", { cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error(`ログイン方法の取得に失敗しました (${response.status})`);
        return response.json() as Promise<{ provider: string | null }>;
      })
      .then(data => {
        if (!cancelled) setLastProvider(data.provider === "google" ? "google" : null);
      })
      .catch(error => {
        if (!cancelled) console.error("failed to load last login provider:", error);
      });
    return () => { cancelled = true; };
  }, []);

  // メールログイン・サインアップ・パスワードリセットの処理
  async function handleEmail() {
    setLoading(true);
    setMessage(null);
    try {
      if (!isValidEmailFormat(email)) {
        setMessage({ type: "error", text: "メールアドレスの形式が正しくありません" });
        setLoading(false);
        return;
      }
      if (mode === "login") {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (data.session?.access_token) saveLastLoginProvider(data.session.access_token, "email");
        goHome();
      } else if (mode === "signup") {
        const trimmedName = displayName.trim();
        if (!trimmedName) {
          setMessage({ type: "error", text: "表示名を入力してください" });
          setLoading(false);
          return;
        }
        if (trimmedName.length > DISPLAY_NAME_MAX_LENGTH) {
          setMessage({ type: "error", text: `表示名は${DISPLAY_NAME_MAX_LENGTH}文字以内で入力してください` });
          setLoading(false);
          return;
        }
        if (password.length < PASSWORD_MIN_LENGTH) {
          setMessage({ type: "error", text: `パスワードは${PASSWORD_MIN_LENGTH}文字以上で入力してください` });
          setLoading(false);
          return;
        }
        const { error } = await supabase.auth.signUp({
          email, password,
          options: {
            emailRedirectTo: `${location.origin}/`,
            data: { display_name: trimmedName },
          }
        });
        if (error) throw error;
        setMessage({ type: "success", text: "確認メールを送りました。メールのリンクをクリックしてください。" });
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${location.origin}/auth/confirm`,
        });
        if (error) throw error;
        setMessage({ type: "success", text: "パスワードリセットのメールを送りました。" });
      }
    } catch (e: any) {
      setMessage({ type: "error", text: toJapaneseAuthError(e.message ?? "") });
    } finally {
      setLoading(false);
    }
  }

  // GISのコールバック: Googleから受け取ったIDトークンをSupabaseに渡してログインする
  const handleGoogleCredential = useCallback(async (response: { credential?: string }, nonce: string) => {
    if (!response.credential) return;
    try {
      setLoading(true);
      const { data, error } = await supabase.auth.signInWithIdToken({
        provider: "google",
        token: response.credential,
        nonce,
      });
      if (error) throw error;
      if (data.session?.access_token) saveLastLoginProvider(data.session.access_token, "google");
      goHome();
    } catch (e: any) {
      console.error("google id token sign-in failed", e);
      setMessage({ type: "error", text: toJapaneseAuthError(e.message ?? "") });
      setLoading(false);
    }
  }, [goHome]);

  // GISスクリプトを読み込み、公式ボタンを描画する
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || mode === "reset") return;
    let cancelled = false;
    const nonce = crypto.randomUUID();
    (async () => {
      try {
        const [, hashedNonce] = await Promise.all([loadGisScript(), sha256Hex(nonce)]);
        if (cancelled || !window.google || !googleButtonRef.current) return;
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          nonce: hashedNonce,
          callback: (response: { credential?: string }) => handleGoogleCredential(response, nonce),
        });
        googleButtonRef.current.innerHTML = "";
        window.google.accounts.id.renderButton(googleButtonRef.current, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          logo_alignment: "left",
          width: 328,
          locale: "ja",
        });
      } catch {
        if (!cancelled) setGisFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [mode, handleGoogleCredential]);

  async function handleOAuth(provider: "google" | "twitter") {
    try {
      setLoading(true);
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) {
        setMessage({ type: "error", text: toJapaneseAuthError(error.message) });
        return;
      }
    } catch (e: any) {
      console.error("oauth exception", e);
      setMessage({ type: "error", text: e?.message ?? "Googleログイン中に予期しないエラーが発生しました" });
    } finally {
      setLoading(false);
    }
  }

  // UIのレンダリング
  const titles: Record<Mode, string> = {
    login: "ログイン",
    signup: "新規登録",
    reset: "パスワードをリセット",
  };

  return (
    <div style={{
      minHeight: "100vh", background: "var(--surface-sky)",
      display: "flex", alignItems: "center", justifyContent: "center",
      padding: "calc(24px + env(safe-area-inset-top, 0px)) 16px 16px",
    }}>
      <div style={{
        background: "var(--bg)", borderRadius: "var(--radius-xl)", padding: "44px 36px",
        width: "100%", maxWidth: 400, boxShadow: "var(--shadow-lg)",
      }}>
        {/* ロゴ */}
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <div style={{ fontWeight: 600, fontSize: 21, letterSpacing: "-0.01em" }}>ツクリスト</div>
          <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>{titles[mode]}</div>
        </div>

        {/* メッセージ */}
        {message && (
          <div style={{
            marginBottom: 16, padding: "10px 14px", borderRadius: "var(--radius-md)", fontSize: 13,
            background: message.type === "error" ? "var(--danger-soft)" : "var(--success-soft)",
            color: message.type === "error" ? "var(--danger)" : "var(--success)",
          }}>
            {message.text}
          </div>
        )}

        {mode !== "reset" && (
          <>
            <div style={{ marginBottom: 20 }}>
              <div style={{ position: "relative" }}>
                {GOOGLE_CLIENT_ID && !gisFailed ? (
                  <div ref={googleButtonRef} style={{ display: "flex", justifyContent: "center", minHeight: 44 }} />
                ) : (
                  <OAuthButton onClick={() => handleOAuth("google")} disabled={loading} label="Googleで続ける" />
                )}
                {lastProvider === "google" && mode === "login" && (
                  <span style={{
                    position: "absolute", top: -8, right: -8,
                    background: "var(--success)", color: "#fff", fontSize: 9, fontWeight: 600,
                    borderRadius: 999, padding: "2px 8px", whiteSpace: "nowrap", pointerEvents: "none",
                  }}>
                    前回ログイン
                  </span>
                )}
              </div>
            </div>
            <Divider />
          </>
        )}

        {/* メール入力 */}
        <form onSubmit={(e) => { e.preventDefault(); handleEmail(); }}
          style={{ display: "grid", gap: 12, marginBottom: 16 }}>
          {mode === "signup" && (
            <input
              type="text" placeholder={`表示名（例: 山田太郎・${DISPLAY_NAME_MAX_LENGTH}文字まで）`}
              value={displayName} onChange={e => setDisplayName(e.target.value)}
              maxLength={DISPLAY_NAME_MAX_LENGTH} className="input"
            />
          )}
          <input
            type="email" placeholder="メールアドレス" autoComplete="email"
            value={email} onChange={e => setEmail(e.target.value)} className="input"
          />
          {mode !== "reset" && (
            <div style={{ position: "relative" }}>
              <input
                type={showPassword ? "text" : "password"} placeholder={mode === "signup" ? `パスワード（${PASSWORD_MIN_LENGTH}文字以上）` : "パスワード"}
                autoComplete="current-password"
                value={password} onChange={e => setPassword(e.target.value)}
                minLength={mode === "signup" ? PASSWORD_MIN_LENGTH : undefined} className="input" style={{ paddingRight: 48 }}
              />
              <button type="button" onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? "パスワードを隠す" : "パスワードを表示"}
                className="icon-btn" style={{ position: "absolute", right: 6, top: 5, color: "var(--muted)" }}>
                <Icon name={showPassword ? "eyeOff" : "eye"} size={18} />
              </button>
            </div>
          )}
          <button type="submit" style={{ display: "none" }} />
        </form>

        <button onClick={handleEmail} disabled={isSubmitDisabled} className="btn btn-primary btn-block">
          {loading ? "処理中…" : titles[mode]}
        </button>

        {mode === "login" && (
          <a href="/demo" className="btn btn-secondary btn-block" style={{ marginTop: 10, textDecoration: "none" }}>
            登録せずにゲストモードで使う
          </a>
        )}

        <div style={{ marginTop: 22, textAlign: "center", fontSize: 13, color: "var(--muted)", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
          {mode === "login" && (
            <>
              <span>アカウントをお持ちでない方は
                <TextLink onClick={() => { setMode("signup"); setMessage(null); setDisplayName(""); }}>新規登録</TextLink>
              </span>
              <TextLink onClick={() => { setMode("reset"); setMessage(null); }}>
                パスワードを忘れた方はこちら
              </TextLink>
            </>
          )}
          {mode === "signup" && (
            <span>すでにアカウントをお持ちの方は
              <TextLink onClick={() => { setMode("login"); setMessage(null); }}>ログイン</TextLink>
            </span>
          )}
          {mode === "reset" && (
            <TextLink onClick={() => { setMode("login"); setMessage(null); }}>
              <Icon name="arrowLeft" size={14} /> ログインに戻る
            </TextLink>
          )}
          {mode === "login" && (
            <TextLink onClick={() => setShowContact(true)}>
              お問い合わせ
            </TextLink>
          )}
        </div>

        <div className="footer-links" style={{ marginTop: 28, paddingTop: 20, borderTop: "1px solid var(--border-soft)" }}>
          {[
            { href: "/", label: "サービス紹介" },
            { href: "/about", label: "運営者・サービスについて" },
            { href: "/guide", label: "使い方" },
            { href: "/tools", label: "無料ツール" },
            { href: "/terms", label: "利用規約" },
            { href: "/privacy", label: "プライバシー" },
            { href: "/tokusho", label: "特定商取引法" },
          ].map(link => <a key={link.href} href={link.href}>{link.label}</a>)}
        </div>
      </div>

      <ContactModal open={showContact} onClose={() => setShowContact(false)} />
    </div>
  );
}

// OAuthボタンコンポーネント
function OAuthButton({ onClick, disabled, label }: { onClick: () => void; disabled: boolean; label: string }) {
  return (
    <button onClick={onClick} disabled={disabled} className="btn btn-secondary btn-block">
      <GoogleLogo size={18} />
      {label}
    </button>
  );
}

// メールログインとOAuthログインの間の区切り線
function Divider() {
  return (
    <div className="row" style={{ gap: 10, marginBottom: 20 }}>
      <div style={{ flex: 1, height: 1, background: "var(--border-soft)" }} />
      <span className="text-meta">またはメールで</span>
      <div style={{ flex: 1, height: 1, background: "var(--border-soft)" }} />
    </div>
  );
}

// テキストリンクボタンコンポーネント
function TextLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} style={{
      background: "none", border: "none", color: "var(--accent)",
      fontWeight: 600, fontSize: 13, padding: "0 4px", display: "inline-flex", alignItems: "center", gap: 4,
    }}>
      {children}
    </button>
  );
}

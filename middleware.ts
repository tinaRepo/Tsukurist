import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// 本番ドメイン以外（dev・preview・ローカル等）は検索エンジンにインデックスさせない。
// dev環境が別Vercelプロジェクトでも効くよう、環境変数ではなくホスト名で判定する。
// 本番ホスト以外はすべて安全側（noindex）に倒す。
const PRODUCTION_HOSTS = ["tsukurist.com", "www.tsukurist.com"];

function isProductionHost(request: NextRequest): boolean {
  const host = (request.headers.get("host") ?? request.nextUrl.host).split(":")[0].toLowerCase();
  return PRODUCTION_HOSTS.includes(host);
}

function withRobotsHeader(response: NextResponse, request: NextRequest): NextResponse {
  if (!isProductionHost(request)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}

// メンテナンス中にアクセスを許可するパスのリスト
const allowedDuringMaintenance = [
  "/maintenance",
  "/login",
  "/auth/",
  "/api/auth/last-login-provider",
  "/api/stripe/webhook", // Stripeの通知を取りこぼさない（署名検証はルート側で行う）
  "/api/health",         // 死活監視（メンテナンス中も実際の状態を返す）
];

// メンテナンス設定の短期キャッシュ（Edgeインスタンス単位）。
// 全リクエストでDBを引かないための最適化。切り替わりの反映遅延は最大 TTL 秒。
const SETTINGS_TTL_MS = 10_000;
type MaintenanceSettings = { enabled: boolean; message: string | null };
let cachedSettings: { at: number; value: MaintenanceSettings } | null = null;

// app_settings は全員が読める（RLSでselect許可済み）ため、service_role ではなく anon キーで取得する
async function getMaintenanceSettings(): Promise<MaintenanceSettings> {
  const now = Date.now();
  if (cachedSettings && now - cachedSettings.at < SETTINGS_TTL_MS) return cachedSettings.value;

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
  const { data, error } = await supabase
    .from("app_settings")
    .select("maintenance_enabled, maintenance_message")
    .eq("setting_key", "maintenance")
    .maybeSingle();

  // 取得に失敗した場合は通常公開として扱う（従来と同じ。キャッシュはしない）
  if (error || !data) return { enabled: false, message: null };

  const value = { enabled: !!data.maintenance_enabled, message: data.maintenance_message ?? null };
  cachedSettings = { at: now, value };
  return value;
}

// メンテナンス中は、管理者以外のユーザーをメンテナンスページにリダイレクトするミドルウェア
export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // robots.txt はホストごとに切り替える（public/robots.txt より先にここで返す）
  if (pathname === "/robots.txt") {
    const body = isProductionHost(request)
      ? "User-agent: *\nAllow: /\n\nSitemap: https://tsukurist.com/sitemap.xml\n"
      : "User-agent: *\nDisallow: /\n";
    return withRobotsHeader(
      new NextResponse(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } }),
      request
    );
  }
  if (pathname === "/login" && request.nextUrl.searchParams.get("demo") === "1") {
    const demoUrl = request.nextUrl.clone();
    demoUrl.pathname = "/demo";
    demoUrl.search = "";
    return withRobotsHeader(NextResponse.redirect(demoUrl), request);
  }
  if (allowedDuringMaintenance.some(path => pathname === path || pathname.startsWith(path))) {
    return withRobotsHeader(NextResponse.next(), request);
  }

  const settings = await getMaintenanceSettings();
  if (!settings.enabled) return withRobotsHeader(NextResponse.next(), request);

  // 管理者判定: ユーザーのセッションで自分の user_profiles を読む（RLSで本人の行は読める）
  const authClient = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: cookies => {
          cookies.forEach(({ name, value }) => request.cookies.set(name, value));
        },
      },
    }
  );
  const { data: { user } } = await authClient.auth.getUser();

  if (user) {
    const { data: profile } = await authClient
      .from("user_profiles")
      .select("is_admin")
      .eq("id", user.id)
      .maybeSingle();
    if (profile?.is_admin) return withRobotsHeader(NextResponse.next(), request);
  }

  if (pathname.startsWith("/api/")) {
    return withRobotsHeader(
      NextResponse.json(
        { error: "maintenance", message: settings.message || "現在メンテナンス中です。しばらくしてから再度お試しください。" },
        { status: 503, headers: { "Retry-After": "300" } }
      ),
      request
    );
  }

  const maintenanceUrl = request.nextUrl.clone();
  maintenanceUrl.pathname = "/maintenance";
  maintenanceUrl.search = "";
  return withRobotsHeader(NextResponse.rewrite(maintenanceUrl), request);
}

// 静的ファイル（Service Worker・manifest・アイコン・robots等）はミドルウェアを通さない。
// ※ sw.js がメンテナンス画面に書き換わってPWAが壊れるのを防ぐ。
export const config = {
  matcher: [
    // robots.txt はホスト判定で内容を切り替えるため、明示的にミドルウェアを通す
    "/robots.txt",
    "/((?!_next/static|_next/image|favicon.ico|offline.html|sitemap.xml|ads.txt|.*\\.(?:js|json|png|jpg|jpeg|gif|svg|webp|ico|css|txt|xml|woff|woff2)$).*)",
  ],
};

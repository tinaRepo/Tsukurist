/** @type {import('next').NextConfig} */

// セキュリティヘッダー。
// ※ Content-Security-Policy（スクリプト制限）は、AdSense・GA・Stripe等の外部スクリプトと
//   衝突しやすいため未設定。導入する場合は Report-Only で様子を見てから段階的に行うこと。
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // クリックジャッキング対策（このサービスはiframeに埋め込まない）
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

const nextConfig = {
  experimental: {
    // 動的ルート（ログイン後トップ等）はクライアントのルーターキャッシュを
    // 再利用しない。未ログイン時のLP表示がログイン後遷移で一瞬残るのを防ぎ、
    // ログイン後の router.refresh() 併用（RSC二重取得）も不要にする（#181）。
    // 静的ページ（公開ページ等）のキャッシュには影響しない。
    staleTimes: { dynamic: 0 },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/**",
      },
    ],
  },
  async redirects() {
    return [{ source: "/lp", destination: "/", permanent: true }];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Service Worker は常に最新を取りに行かせる（更新が反映されない事故の防止）
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
};

module.exports = nextConfig;

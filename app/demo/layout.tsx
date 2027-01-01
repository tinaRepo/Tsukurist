import type { Viewport } from "next";
import { createPublicPageMetadata } from "@/lib/seo";

// 最上部は明るいゲストバナー（--accent-soft）のため、ステータスバーも
// その色に合わせる（#174。黒にするとSafari上部まで真っ黒に見える）
export const viewport: Viewport = {
    themeColor: [
        { media: "(prefers-color-scheme: light)", color: "#e8f1fb" },
        { media: "(prefers-color-scheme: dark)", color: "#1c2735" },
    ],
};

export const metadata = createPublicPageMetadata(
    "登録なしで使える納期管理ツール（ゲストモード）",
    "アカウント登録なしでそのまま使える外注・依頼の納期管理ツール。タスク、進捗、金額、確認用画像をこのブラウザに保存でき、再訪しても残ります。登録後はゲストデータを引き継げます。",
    "/demo",
);

export default function DemoLayout({ children }: { children: React.ReactNode }) {
    return children;
}

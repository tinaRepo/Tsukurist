import { noIndexMetadata } from "@/lib/seo";

export const metadata = { ...noIndexMetadata, title: "ログイン" };

export default function LoginLayout({ children }: { children: React.ReactNode }) {
    return (
        <>
            {/* GISスクリプトは約290KBあり、useEffectで後読みするとGoogleボタン表示が遅れる。
                事前接続＋preloadで読み込み開始を前倒しする（#175） */}
            <link rel="preconnect" href="https://accounts.google.com" />
            <link rel="preload" href="https://accounts.google.com/gsi/client" as="script" />
            {/* signInWithIdToken等の認証API先へも事前接続し、ボタン押下後の
                DNS+TLSハンドシェイク待ちをなくす（#175続き） */}
            {process.env.NEXT_PUBLIC_SUPABASE_URL && (
                <link rel="preconnect" href={process.env.NEXT_PUBLIC_SUPABASE_URL} />
            )}
            {children}
        </>
    );
}
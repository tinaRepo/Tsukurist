import Link from "next/link";
import PublicShell from "@/components/PublicShell";
import { GuestOnly } from "@/components/GuideAuth";
import { Icon } from "@/components/TaskShared";
import { createPublicPageMetadata } from "@/lib/seo";
import { USE_CASES } from "@/lib/use-cases";

export const metadata = createPublicPageMetadata(
  "用途別ガイド：外注・依頼の納期管理",
  "イラスト依頼、動画編集、ライター外注など、用途ごとの納期・金額・進捗管理の困りごとと、ツクリストでの解決方法をまとめました。無料で始められます。",
  "/use-cases"
);

export default function UseCasesPage() {
  return (
    <PublicShell crumbs={[{ label: "用途別ガイド" }]}>
      <div style={{ textAlign: "center", marginBottom: 32 }}>
        <h1 style={{ fontSize: 22, marginBottom: 8 }}>用途別ガイド</h1>
        <p className="text-muted" style={{ fontSize: 14, lineHeight: 1.8 }}>
          ツクリストは外注・依頼全般の納期管理ツールです。
          用途ごとの困りごとと使い方をまとめました。
        </p>
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        {USE_CASES.map(u => (
          <Link key={u.slug} href={`/use-cases/${u.slug}`} className="card card-interactive row"
            style={{ padding: "16px 18px", textDecoration: "none", gap: 12 }}>
            <span className="grow">
              <span style={{ display: "block", fontWeight: 600, fontSize: 15 }}>{u.name}</span>
              <span className="text-meta" style={{ display: "block", marginTop: 4 }}>{u.summary}</span>
            </span>
            <span style={{ color: "var(--meta)", flexShrink: 0, display: "inline-flex" }}><Icon name="chevronRight" size={16} /></span>
          </Link>
        ))}
      </div>
      <GuestOnly>
        <div className="card" style={{ marginTop: 32, padding: "20px", textAlign: "center" }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>まずは無料で、依頼の管理を始めてみませんか</div>
          <p className="text-muted" style={{ fontSize: 13, lineHeight: 1.8, marginBottom: 14 }}>
            納期・金額・確認用画像をまとめて管理し、納期が近づくとお知らせします。有料プランは初回のみ14日間無料です。
          </p>
          <div className="row" style={{ justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
            <Link href="/guide" className="btn btn-secondary" style={{ textDecoration: "none" }}>使い方ガイド</Link>
            <Link href="/login" className="btn btn-primary" style={{ textDecoration: "none" }}>無料で始める</Link>
          </div>
        </div>
      </GuestOnly>
    </PublicShell>
  );
}

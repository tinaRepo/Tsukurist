import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import PublicShell from "@/components/PublicShell";
import { GuestOnly } from "@/components/GuideAuth";
import { Section, P, Step } from "@/components/GuideParts";
import { createPublicPageMetadata } from "@/lib/seo";
import { USE_CASES, getUseCase } from "@/lib/use-cases";
import { getTool } from "@/lib/tools";
import { GUIDE_PAGES } from "@/lib/guide-pages";

export function generateStaticParams() {
  return USE_CASES.map(u => ({ slug: u.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const useCase = getUseCase(slug);
  if (!useCase) return {};
  return createPublicPageMetadata(useCase.title, useCase.description, `/use-cases/${useCase.slug}`);
}

export default async function UseCasePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const useCase = getUseCase(slug);
  if (!useCase) notFound();

  const tools = useCase.toolSlugs.map(getTool).filter(t => t !== undefined);
  const others = USE_CASES.filter(u => u.slug !== useCase.slug);
  const guideTitle = (guideSlug: string) => GUIDE_PAGES.find(p => p.slug === guideSlug)?.title;

  const faqJsonLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: useCase.faqs.map(f => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };

  return (
    <PublicShell crumbs={[{ label: "用途別ガイド", href: "/use-cases" }, { label: useCase.name }]}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <div style={{ marginBottom: 32 }}>
        <h1 style={{ fontSize: 24, lineHeight: 1.5, marginBottom: 12 }}>{useCase.title}</h1>
        <p className="text-muted" style={{ fontSize: 14, lineHeight: 1.9 }}>{useCase.lead}</p>
      </div>

      <Section title="こんな困りごとはありませんか">
        {useCase.pains.map(p => (
          <div key={p.title} style={{ marginBottom: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{p.title}</div>
            <P>{p.body}</P>
          </div>
        ))}
      </Section>

      <Section title="ツクリストでできること">
        {useCase.solutions.map(s => (
          <div key={s.title} style={{ marginBottom: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{s.title}</div>
            <P>{s.body}</P>
            {s.guideSlug && guideTitle(s.guideSlug) && (
              <p style={{ margin: "0 0 12px", fontSize: 14 }}>
                <Link href={`/guide/${s.guideSlug}`} style={{ color: "var(--accent)", fontWeight: 600 }}>
                  {guideTitle(s.guideSlug)}
                </Link>
              </p>
            )}
          </div>
        ))}
      </Section>

      <Section title="使いかたは3ステップ">
        {useCase.steps.map((s, i) => (
          <Step key={s.title} num={i + 1} title={s.title}>{s.body}</Step>
        ))}
      </Section>

      <Section title="料金">
        <P>
          無料プランで期限なく使えます（タスクの登録・管理、ステータス管理、納期アラート、画像 合計10枚まで）。
          スタンダード（月300円）でカレンダー表示と画像50枚まで、プレミアム（月800円）で共有用公開ページと画像無制限が使えます。
          有料プランは初回のみ14日間無料で、期間中も有料機能をそのまま試せます。
        </P>
        <p style={{ margin: "0 0 12px", fontSize: 14 }}>
          <Link href="/guide/plans-and-billing" style={{ color: "var(--accent)", fontWeight: 600 }}>
            プランの違いと課金のガイド
          </Link>
        </p>
      </Section>

      <Section title="よくある質問">
        {useCase.faqs.map(f => (
          <div key={f.q} style={{ marginBottom: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{f.q}</div>
            <P>{f.a}</P>
          </div>
        ))}
      </Section>

      <Section title="関連する無料ツール">
        <div style={{ display: "grid", gap: 10 }}>
          {tools.map(t => (
            <Link key={t.slug} href={`/tools/${t.slug}`} className="card card-interactive"
              style={{ padding: "14px 18px", textDecoration: "none" }}>
              <span style={{ display: "block", fontWeight: 600, fontSize: 15 }}>{t.title}</span>
              <span className="text-meta" style={{ display: "block", marginTop: 4 }}>{t.summary}</span>
            </Link>
          ))}
        </div>
      </Section>

      <GuestOnly>
        <div className="card" style={{ marginTop: 32, padding: "20px", textAlign: "center" }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>依頼の進み具合は、ツクリストで一覧管理</div>
          <p className="text-muted" style={{ fontSize: 13, lineHeight: 1.8, marginBottom: 14 }}>
            登録1分・クレジットカード不要。まずは無料プランでお試しください。
          </p>
          <div className="row" style={{ justifyContent: "center", gap: 12, flexWrap: "wrap" }}>
            <Link href="/demo" className="btn btn-secondary" style={{ textDecoration: "none" }}>デモを試す</Link>
            <Link href="/login" className="btn btn-primary" style={{ textDecoration: "none" }}>無料で始める</Link>
          </div>
        </div>
      </GuestOnly>

      <p style={{ marginTop: 28, fontSize: 14, lineHeight: 1.9 }}>
        他の用途も見る：
        {others.map((u, i) => (
          <span key={u.slug}>
            {i > 0 && "／"}
            <Link href={`/use-cases/${u.slug}`} style={{ color: "var(--accent)", fontWeight: 600 }}>{u.name}</Link>
          </span>
        ))}
      </p>
    </PublicShell>
  );
}

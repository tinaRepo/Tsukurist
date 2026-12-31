import PublicShell from "@/components/PublicShell";
import { SITE_URL, SUPPORT_EMAIL } from "@/lib/site";

export default function TokushoPage() {
  return (
    <PublicShell crumbs={[{ label: "特定商取引法に基づく表記" }]}>
        <h1 style={{ fontSize: 24, lineHeight: 1.4, marginBottom: 24 }}>特定商取引法に基づく表記</h1>

        <table className="tokusho-table">
          <tbody>
            {[
              ["販売業者", "請求があった場合は遅滞なく開示します"],
              ["運営責任者", "中沢拓真"],
              ["所在地", "請求があった場合は遅滞なく開示します"],
              ["電話番号", "お問い合わせいただいた場合に遅滞なく開示いたします"],
              ["メールアドレス・お問い合わせ", <a key="support-email" href={`mailto:${SUPPORT_EMAIL}`} style={{ color: "var(--accent)" }}>{SUPPORT_EMAIL}</a>],
              ["サービス名", "ツクリスト"],
              ["サービスURL", SITE_URL],
              ["販売価格",
                "■ 無料プラン：0円\n■ スタンダードプラン：月額300円（税込）\n■ プレミアムプラン：月額800円（税込）\n※料金はすべて日本円・税込表示"],
              ["代金の支払い方法", "クレジットカード決済（Stripe）\n対応カード：Visa・Mastercard・American Express・JCB等"],
              ["代金の支払い時期", "有料プランの初回申込には14日間の無料トライアルがあり、トライアル終了後に初回請求が発生します（過去に有料プランの契約履歴がある場合はトライアル対象外で、申込時に初回請求が発生します）。以降は毎月同日に自動で請求されます。トライアル終了前に解約した場合は請求されません。"],
              ["サービス提供時期", "お支払い完了後、即時にサービスをご利用いただけます。"],
              ["サービス提供方法", "インターネット上のWebアプリケーションとして提供します。"],
              ["契約期間", "月単位の自動更新制です。解約するまで毎月自動で更新されます。"],
              ["解約・キャンセル",
                "アプリ内のプラン画面またはStripeのカスタマーポータルからいつでも解約を予約できます。解約は契約期間終了時に反映され、終了日までは現在のプランをご利用いただけます。\n有料プランへのアップグレード時は、残り期間に応じた差額を日割り計算して請求します。解約による返金は原則行いません。返金が必要な場合はお問い合わせください。アカウント削除時は即時解約となり、残り期間分の返金はありません。"],
              ["返品・返金ポリシー",
                "デジタルコンテンツの性質上、原則として返金・キャンセルは承っておりません。\nただし、サービスの重大な不具合等により提供できなかった場合はこの限りではありません。\nご不明な点はお問い合わせフォームよりご連絡ください。"],
              ["動作環境", "最新バージョンのChrome・Safari・Firefox・Edge（インターネット接続が必要）"],
              ["個人情報の取り扱い", `プライバシーポリシー（${SITE_URL}/privacy）に従い適切に管理します。`],
            ].map(([label, value]) => (
              <tr key={String(label)} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                <td className="tokusho-label">{label}</td>
                <td className="tokusho-value">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>

    </PublicShell>
  );
}

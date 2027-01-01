import Stripe from "stripe";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createAdminClient, getUserFromRequest } from "@/lib/server/admin";
import { getLogger, putContext, withRequestLog } from "@/lib/server/logger";

const log = getLogger("stripe.checkout");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export const POST = withRequestLog("stripe.checkout", async (request: NextRequest) => {
  try {
    const { priceId } = await request.json();
    if (!priceId || typeof priceId !== "string") {
      return NextResponse.json({ error: "priceId is required" }, { status: 400 });
    }

    // 許可した2つのPrice ID以外は拒否する（クライアントから任意のPriceを指定させない）
    const allowedPriceIds = [
      process.env.STRIPE_STANDARD_PRICE_ID,
      process.env.STRIPE_PREMIUM_PRICE_ID,
    ].filter((id): id is string => !!id);
    if (!allowedPriceIds.includes(priceId)) {
      log.warn("invalid priceId rejected", { priceId });
      return NextResponse.json({ error: "invalid priceId" }, { status: 400 });
    }

    // 認証チェック
    const admin = createAdminClient();
    const user = await getUserFromRequest(request, admin);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    putContext({ userId: user.id });

    // 既存のstripe_customer_idを取得
    const { data: profile } = await admin
      .from("user_profiles")
      .select("stripe_customer_id, stripe_subscription_id, plan")
      .eq("id", user.id)
      .single();

    // すでに有料プランの場合はポータルへ
    if (profile?.plan === "standard" || profile?.plan === "premium") {
      return NextResponse.json({ error: "already_subscribed" }, { status: 400 });
    }

    let customerId = profile?.stripe_customer_id;
    let customerLinkPromise: Promise<void> | undefined;

    // 14日間無料トライアルは初回申込のみ。
    // 判定: Stripe顧客に過去のサブスクリプション（解約済み含む）が1件でもあれば対象外。
    // 顧客がまだ無い、または顧客はあるがサブスク履歴が無い（申込途中で離脱等）場合は対象。
    // プロフィールにサブスクIDが残っている場合も対象外にする（安全側）。
    let trialEligible = !profile?.stripe_subscription_id;
    if (customerId) {
      // Stripe側の実状態で二重契約を弾く（プロフィールのplan表示が遅れていても止める）。
      // 解約済み（canceled / incomplete_expired）のみなら再申し込み可。
      // incomplete / paused も契約が生きているため対象に含める。
      const blockingStatuses = ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"];
      let hasHistory = false;
      let startingAfter: string | undefined;
      for (;;) {
        const existing = await stripe.subscriptions.list({
          customer: customerId, status: "all", limit: 100,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
        if (existing.data.length > 0) hasHistory = true;
        const blocking = existing.data.find(s => blockingStatuses.includes(s.status));
        if (blocking) {
          log.warn("checkout blocked: active subscription exists", { customerId, status: blocking.status });
          return NextResponse.json({ error: "already_subscribed" }, { status: 400 });
        }
        if (!existing.has_more || existing.data.length === 0) break;
        startingAfter = existing.data[existing.data.length - 1].id;
      }
      if (hasHistory) trialEligible = false;
    }

    // Stripeカスタマーがなければ作成
    if (!customerId) {
      // 冪等性キー（ユーザーID由来）で、同時リクエストや再試行でも顧客が重複作成されないようにする
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { supabase_user_id: user.id },
      }, { idempotencyKey: `tsukurist-customer-${user.id}` });
      customerId = customer.id;
      customerLinkPromise = (async () => {
        const { error } = await admin
          .from("user_profiles")
          .update({ stripe_customer_id: customerId })
          .eq("id", user.id);
        if (error) throw error;
      })();
    }

    const appUrl = new URL(request.url).origin;

    // チェックアウトセッション作成
    //   payment_method_types は指定しない（Stripeダッシュボードの「支払い方法」設定に従う動的な支払い方法）
    const [session] = await Promise.all([
      stripe.checkout.sessions.create({
        customer: customerId,
        client_reference_id: user.id,
        line_items: [{ price: priceId, quantity: 1 }],
        mode: "subscription",
        subscription_data: {
          metadata: { supabase_user_id: user.id },
          ...(trialEligible ? { trial_period_days: 14 } : {}),
        },
        success_url: `${appUrl}/?checkout=success`,
        cancel_url: `${appUrl}/pricing?checkout=cancelled`,
        locale: "ja",
      }),
      customerLinkPromise ?? Promise.resolve(),
    ]);

    log.info("checkout session created", { sessionId: session.id, priceId, trialEligible });
    return NextResponse.json({ url: session.url, trial: trialEligible });
  } catch (e: any) {
    log.error("checkout error", e);
    return NextResponse.json({ error: "エラーが発生しました" }, { status: 500 });
  }
});

import Stripe from "stripe";
import { Resend } from "resend";
import { getNoReplyFrom, paymentFailedEmail, trialWillEndEmail } from "@/lib/email-templates";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/server/admin";
import { alertAdmin } from "@/lib/server/monitor";
import { getLogger, putContext, withRequestLog } from "@/lib/server/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const log = getLogger("stripe.webhook");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

// Price IDからプランを判定
function getPlanFromPriceId(priceId: string | undefined): "standard" | "premium" | null {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_STANDARD_PRICE_ID) return "standard";
  if (priceId === process.env.STRIPE_PREMIUM_PRICE_ID) return "premium";
  return null;
}

function customerIdOf(c: string | Stripe.Customer | Stripe.DeletedCustomer | null): string | null {
  if (!c) return null;
  return typeof c === "string" ? c : c.id;
}

async function mustUpdate(q: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await q;
  if (error) throw new Error(`profile update failed: ${error.message}`);
}

async function updateSubscriptionProfile(
  admin: SupabaseClient,
  sub: Stripe.Subscription,
  customerId: string,
  values: { plan?: string; stripe_subscription_id: string | null; subscription_status: string },
  onlyIfCurrentSubscription = false,
) {
  const { data: profile, error: lookupError } = await admin
    .from("user_profiles")
    .select("id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (lookupError) throw new Error(`profile lookup failed: ${lookupError.message}`);

  const userId = profile?.id ?? sub.metadata?.supabase_user_id;
  if (!userId) throw new Error(`No user profile found for Stripe customer ${customerId}`);
  putContext({ userId });

  let query = admin.from("user_profiles")
    .update({ ...values, ...(!profile ? { stripe_customer_id: customerId } : {}) })
    .eq("id", userId);
  if (onlyIfCurrentSubscription) {
    query = query.or(`stripe_subscription_id.eq.${sub.id},stripe_subscription_id.is.null`);
  }
  const { data, error } = await query.select("id");
  if (error) throw new Error(`profile update failed: ${error.message}`);
  if (!data?.length && !onlyIfCurrentSubscription) {
    throw new Error(`No user profile updated for Stripe customer ${customerId}`);
  }
  log.info("subscription profile updated", {
    userId, subscriptionId: sub.id, plan: values.plan, status: values.subscription_status,
    skipped: !data?.length,
  });
}

// サブスクリプションの「最新の状態」をプロフィールへ反映する。
// どのイベントから呼ばれても同じ結果になる（イベントの到着順に依存しない）。
async function applySubscription(admin: SupabaseClient, sub: Stripe.Subscription) {
  const customerId = customerIdOf(sub.customer);
  if (!customerId) return;

  switch (sub.status) {
    case "active":
    case "trialing": {
      const priceId = sub.items.data[0]?.price.id;
      const plan = getPlanFromPriceId(priceId);
      if (!plan) {
        log.error("unknown Stripe price id", { priceId, subscriptionId: sub.id, customerId });
        await alertAdmin(admin, "stripe-unknown-price", "Stripeの未知のPrice IDを受信しました",
          `priceId=${priceId} subscription=${sub.id} customer=${customerId}\nSTRIPE_*_PRICE_ID の環境変数を確認してください。`);
        throw new Error(`Unknown priceId: ${priceId}`); // 500を返してStripeに再送させる（環境変数の修正後に回復する）
      }
      await updateSubscriptionProfile(admin, sub, customerId,
        { plan, stripe_subscription_id: sub.id, subscription_status: sub.status });
      break;
    }
    case "past_due":
      // 支払い失敗の再試行中。プランは維持し、状態だけ記録する（画面で支払い方法の更新を促す）
      await updateSubscriptionProfile(admin, sub, customerId,
        { stripe_subscription_id: sub.id, subscription_status: "past_due" });
      break;
    case "canceled":
    case "unpaid":
    case "incomplete_expired":
      // 解約・失効。ただし、別のサブスクリプションに乗り換え済みなら無料に戻さない
      await updateSubscriptionProfile(admin, sub, customerId,
        { plan: "free", stripe_subscription_id: null, subscription_status: "inactive" }, true);
      break;
    default:
      log.debug("subscription status ignored", { status: sub.status, subscriptionId: sub.id });
      break; // incomplete / paused などは何もしない
  }
}

// 通知時点ではなく最新の状態を使う（古いイベントが後から届いても巻き戻らない）
async function retrieveLatest(subId: string, fallback?: Stripe.Subscription): Promise<Stripe.Subscription> {
  try {
    return await stripe.subscriptions.retrieve(subId);
  } catch (e: any) {
    if (e?.code === "resource_missing" && fallback) return fallback;
    throw e;
  }
}

// 支払い失敗の連絡メール（Stripeの再試行が続いている間に、支払い方法の更新を案内する）
async function notifyPaymentFailed(admin: SupabaseClient, customerId: string) {
  const { data: profile } = await admin
    .from("user_profiles").select("id").eq("stripe_customer_id", customerId).maybeSingle();
  if (!profile || !process.env.RESEND_API_KEY) return;
  const { data } = await admin.auth.admin.getUserById(profile.id);
  const email = data?.user?.email;
  if (!email) return;

  const appUrl = process.env.NEXT_PUBLIC_APP_URL!;
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { error } = await resend.emails.send({
    from: getNoReplyFrom(),
    to: email,
    ...paymentFailedEmail(appUrl),
  });
  // 例外化してWebhookを500にし、Stripeの再送でメール送信をやり直せるようにする
  if (error) throw new Error(`payment failed email could not be sent: ${error.message}`);
  log.info("payment failed email sent", { userId: profile.id });
}

// 無料トライアル終了3日前の連絡メール（Stripeの customer.subscription.trial_will_end）
async function notifyTrialWillEnd(admin: SupabaseClient, sub: Stripe.Subscription) {
  const customerId = customerIdOf(sub.customer);
  if (!customerId || !process.env.RESEND_API_KEY) return;
  // 解約予約済みなら課金されないため、終了案内は送らない
  if (sub.cancel_at_period_end) return;
  const { data: profile } = await admin
    .from("user_profiles").select("id").eq("stripe_customer_id", customerId).maybeSingle();
  if (!profile) return;
  const { data } = await admin.auth.admin.getUserById(profile.id);
  const email = data?.user?.email;
  if (!email) return;

  const plan = getPlanFromPriceId(sub.items.data[0]?.price.id);
  const planLabel = plan === "premium" ? "プレミアムプラン" : "スタンダードプラン";
  const trialEnd = sub.trial_end
    ? new Date(sub.trial_end * 1000).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" })
    : null;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL!;
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { error } = await resend.emails.send({
    from: getNoReplyFrom(),
    to: email,
    ...trialWillEndEmail(appUrl, planLabel, trialEnd),
  });
  // 例外化してWebhookを500にし、Stripeの再送でメール送信をやり直せるようにする
  if (error) throw new Error(`trial will end email could not be sent: ${error.message}`);
  log.info("trial will end email sent", { userId: profile.id, subscriptionId: sub.id });
}

export const POST = withRequestLog("stripe.webhook", async (request: NextRequest) => {
  const body = await request.text();
  const sig = request.headers.get("stripe-signature");
  if (!sig) {
    log.warn("webhook rejected: no signature");
    return NextResponse.json({ error: "No signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (e: any) {
    log.warn("webhook signature verification failed", { message: e.message });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }
  putContext({ stripeEventId: event.id, stripeEventType: event.type });

  const admin = createAdminClient();

  // 冪等性: 同じイベントIDは1回だけ処理する（Stripeは再送・重複配信することがある）
  const { data: claimed, error: claimError } = await admin
    .from("stripe_events")
    .upsert({ id: event.id, type: event.type }, { onConflict: "id", ignoreDuplicates: true })
    .select("id");
  if (claimError) {
    log.error("stripe_events claim failed", {
      code: claimError.code,
      message: claimError.message,
      details: claimError.details,
      hint: claimError.hint,
    });
    return NextResponse.json({ error: "temporary error" }, { status: 500 }); // Stripeが再送する
  }
  if (!claimed || claimed.length === 0) {
    log.info("duplicate event ignored");
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      // 決済完了 → プランをアップグレード
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode !== "subscription" || !session.subscription) break;
        const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        await applySubscription(admin, await stripe.subscriptions.retrieve(subId));
        break;
      }

      // サブスクリプションの作成・更新（プラン変更・状態変化）
      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const sub = event.data.object as Stripe.Subscription;
        await applySubscription(admin, await retrieveLatest(sub.id, sub));
        break;
      }

      // 解約 → 無料プランに戻す
      case "customer.subscription.deleted": {
        await applySubscription(admin, event.data.object as Stripe.Subscription);
        break;
      }

      // 無料トライアル終了3日前 → 終了日と課金開始をメールで連絡
      case "customer.subscription.trial_will_end": {
        const sub = event.data.object as Stripe.Subscription;
        const latest = await retrieveLatest(sub.id, sub);
        if (latest.status === "trialing") await notifyTrialWillEnd(admin, latest);
        break;
      }

      // 更新の支払い失敗 → 状態を記録してユーザーに連絡（初回の決済失敗は対象外）
      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        if (invoice.billing_reason === "subscription_create") break;
        const customerId = customerIdOf(invoice.customer);
        if (!customerId) break;
        log.warn("invoice payment failed", { customerId, invoiceId: invoice.id });
        await mustUpdate(admin.from("user_profiles")
          .update({ subscription_status: "past_due" })
          .eq("stripe_customer_id", customerId)
          .neq("plan", "free"));
        await notifyPaymentFailed(admin, customerId);
        break;
      }

      // 支払い成功 → past_due から復帰
      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        const subRef = invoice.subscription;
        if (!subRef) break;
        const subId = typeof subRef === "string" ? subRef : subRef.id;
        await applySubscription(admin, await stripe.subscriptions.retrieve(subId));
        break;
      }

      default:
        log.debug("event type not handled");
        break;
    }
  } catch (e: any) {
    log.error("webhook handler error", e);
    // 再送で再処理できるよう、処理済みの記録を取り消す
    const { error: releaseError } = await admin.from("stripe_events").delete().eq("id", event.id);
    if (releaseError) log.error("stripe event claim could not be released", releaseError);
    await alertAdmin(admin, `stripe-webhook-${event.type}`, `Stripe Webhookの処理に失敗しました（${event.type}）`,
      `event=${event.id}\n${String(e?.stack ?? e)}`);
    return NextResponse.json({ error: "handler error" }, { status: 500 });
  }

  log.info("event processed");
  return NextResponse.json({ received: true });
});

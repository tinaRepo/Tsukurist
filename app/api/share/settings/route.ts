import { randomBytes } from "crypto";
import { createAdminClient } from "@/lib/server/admin";
import { getLogger, putContext, withRequestLog } from "@/lib/server/logger";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const log = getLogger("api.share.settings");
const PRIVATE_HEADERS = { "Cache-Control": "no-store, private" };
const SETTINGS_COLUMNS = "share_token, enabled, show_accepting_status, accepting_requests, show_active_count, show_completed_count, show_capacity, capacity, show_display_name, display_name, show_bio, bio, show_social_link, social_link, social_links, show_portfolio";
const DEFAULT_SETTINGS = {
  enabled: false,
  show_accepting_status: false,
  accepting_requests: false,
  show_active_count: false,
  show_completed_count: false,
  show_capacity: false,
  capacity: 0,
  show_display_name: false,
  display_name: "",
  show_bio: false,
  bio: "",
  show_social_link: false,
  social_link: "",
  social_links: [] as string[],
  show_portfolio: false,
} as const;

function response(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: PRIVATE_HEADERS });
}

async function getAuthorizedUser(request: NextRequest) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;

  const admin = createAdminClient();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  putContext({ userId: data.user.id });
  return { admin, user: data.user };
}

async function requirePremium(request: NextRequest) {
  const auth = await getAuthorizedUser(request);
  if (!auth) return { error: response({ error: "Unauthorized" }, 401) } as const;

  const { data: profile, error } = await auth.admin
    .from("user_profiles")
    .select("plan")
    .eq("id", auth.user.id)
    .maybeSingle();
  if (error) {
    log.error("failed to load plan", error);
    return { error: response({ error: "共有設定を確認できませんでした" }, 500) } as const;
  }
  if (profile?.plan !== "premium") {
    return { error: response({ error: "premium_required" }, 403) } as const;
  }
  return { admin: auth.admin, user: auth.user } as const;
}

export const GET = withRequestLog("api.share.settings", async (request: NextRequest) => {
  try {
    const auth = await requirePremium(request);
    if ("error" in auth && auth.error) return auth.error;

    const { data, error } = await auth.admin
      .from("public_share_pages")
      .select(SETTINGS_COLUMNS)
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (error) throw error;
    const settings = data
      ? {
        ...data,
        social_links: Array.isArray(data.social_links)
          ? data.social_links
          : data.social_link ? [data.social_link] : [],
      }
      : null;

    const { data: selectedGallery, error: galleryError } = await auth.admin
      .from("public_share_gallery")
      .select("image_id, sort_order, caption")
      .eq("user_id", auth.user.id)
      .order("sort_order");
    if (galleryError) throw galleryError;

    const page = Number(request.nextUrl.searchParams.get("imagesPage") ?? "0");
    if (!Number.isInteger(page) || page < 0 || page > 10000) {
      return response({ error: "画像一覧のページ指定が不正です" }, 400);
    }
    const pageSize = 24;
    const { data: images, error: imagesError } = await auth.admin
      .from("task_images")
      .select("id, storage_path, file_name, image_type, uploaded_at, tasks!inner(title, user_id)")
      .eq("tasks.user_id", auth.user.id)
      .order("uploaded_at", { ascending: false })
      .order("id", { ascending: true })
      .range(page * pageSize, (page + 1) * pageSize);
    if (imagesError) throw imagesError;

    const currentImages = (images ?? []).slice(0, pageSize);
    let selectedImages = currentImages;
    if (selectedGallery?.length) {
      const { data, error: selectedImagesError } = await auth.admin
        .from("task_images")
        .select("id, storage_path, file_name, image_type, uploaded_at, tasks!inner(title, user_id)")
        .eq("tasks.user_id", auth.user.id)
        .in("id", selectedGallery.map(item => item.image_id));
      if (selectedImagesError) throw selectedImagesError;
      selectedImages = data ?? [];
    } else {
      selectedImages = [];
    }

    const paths = [...new Set([...currentImages, ...selectedImages].map(image => image.storage_path))];
    const { data: signedImages, error: signedError } = paths.length
      ? await auth.admin.storage.from("task-images").createSignedUrls(paths, 600)
      : { data: [], error: null };
    if (signedError) throw signedError;
    const signedByPath = new Map((signedImages ?? []).map(image => [image.path, image.signedUrl]));

    const mapImage = (image: (typeof currentImages)[number]) => {
      const task = image.tasks as unknown as { title: string; user_id: string };
      return {
        id: image.id,
        fileName: image.file_name,
        imageType: image.image_type,
        taskTitle: task.title,
        previewUrl: signedByPath.get(image.storage_path) ?? null,
      };
    };
    return response({
      settings,
      galleryImageIds: (selectedGallery ?? []).map(item => item.image_id),
      galleryCaptions: Object.fromEntries((selectedGallery ?? []).map(item => [item.image_id, item.caption])),
      selectedImages: selectedImages.map(mapImage),
      images: currentImages.map(mapImage),
      imagesPage: page,
      hasMoreImages: (images ?? []).length > pageSize,
    });
  } catch (error) {
    log.error("share settings GET failed", error);
    return response({ error: "共有設定を読み込めませんでした" }, 500);
  }
});

export const POST = withRequestLog("api.share.settings", async (request: NextRequest) => {
  try {
    const auth = await requirePremium(request);
    if ("error" in auth && auth.error) return auth.error;

    const payload = await request.json().catch(() => null);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return response({ error: "リクエストが不正です" }, 400);
    }

    const { data: existing, error: lookupError } = await auth.admin
      .from("public_share_pages")
      .select("share_token")
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (lookupError) throw lookupError;

    if (payload.action === "regenerate") {
      const { data, error } = await auth.admin
        .from("public_share_pages")
        .upsert({
          user_id: auth.user.id,
          share_token: randomBytes(32).toString("base64url"),
          enabled: false,
        }, { onConflict: "user_id" })
        .select(SETTINGS_COLUMNS)
        .single();
      if (error) throw error;
      log.info("share link regenerated", { rotated: !!existing });
      return response({ settings: data, rotated: !!existing });
    }

    const booleanFields = [
      "enabled", "show_accepting_status", "accepting_requests", "show_active_count",
      "show_completed_count", "show_capacity", "show_display_name", "show_bio", "show_social_link",
      "show_portfolio",
    ] as const;
    for (const field of booleanFields) {
      if (typeof payload[field] !== "boolean") {
        return response({ error: "公開設定の形式が正しくありません" }, 400);
      }
    }
    if (
      payload.enabled &&
      !booleanFields.some(field => field.startsWith("show_") && payload[field] === true)
    ) {
      return response({ error: "公開する項目を1つ以上選択してください" }, 400);
    }

    const { capacity, display_name, bio, galleryImageIds } = payload;
    const socialLinksInput = payload.social_links ?? (
      typeof payload.social_link === "string" ? [payload.social_link] : undefined
    );
    const galleryCaptions = payload.galleryCaptions ?? {};
    if (!Number.isInteger(capacity) || capacity < 0 || capacity > 1000) {
      return response({ error: "受付枠は0〜1000件で入力してください" }, 400);
    }
    if (
      typeof display_name !== "string" || display_name.length > 80 ||
      typeof bio !== "string" || bio.length > 500 ||
      !Array.isArray(socialLinksInput) || socialLinksInput.length > 3 ||
      socialLinksInput.some((link: unknown) => typeof link !== "string" || link.length > 2048)
    ) {
      return response({ error: "公開プロフィールの入力内容を確認してください" }, 400);
    }
    const normalizedSocialLinks = (socialLinksInput as string[]).map(link => link.trim()).filter(Boolean);
    for (const socialLink of normalizedSocialLinks) {
      try {
        const url = new URL(socialLink);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Invalid protocol");
      } catch {
        return response({ error: "SNSリンクはhttpまたはhttpsのURLで入力してください" }, 400);
      }
    }

    if (
      !galleryCaptions || typeof galleryCaptions !== "object" || Array.isArray(galleryCaptions) ||
      Object.entries(galleryCaptions).some(([imageId, caption]) =>
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(imageId) ||
        typeof caption !== "string" || caption.length > 120
      )
    ) {
      return response({ error: "実績画像の説明は120文字以内で入力してください" }, 400);
    }
    if (
      !Array.isArray(galleryImageIds) ||
      galleryImageIds.length > 20 ||
      galleryImageIds.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) ||
      new Set(galleryImageIds).size !== galleryImageIds.length
    ) {
      return response({ error: "実績画像は20枚まで選択できます" }, 400);
    }
    if (payload.show_portfolio && galleryImageIds.length === 0) {
      return response({ error: "実績画像を1枚以上選択してください" }, 400);
    }
    if (galleryImageIds.length > 0) {
      const { data: ownedImages, error: ownedImagesError } = await auth.admin
        .from("task_images")
        .select("id, tasks!inner(user_id)")
        .eq("tasks.user_id", auth.user.id)
        .in("id", galleryImageIds);
      if (ownedImagesError) throw ownedImagesError;
      if ((ownedImages ?? []).length !== galleryImageIds.length) {
        log.warn("gallery images not owned by user", { requested: galleryImageIds.length, owned: (ownedImages ?? []).length });
        return response({ error: "選択した画像を確認できませんでした。再読み込みしてください。" }, 400);
      }
    }
    if (Object.keys(galleryCaptions).some(imageId => !galleryImageIds.includes(imageId))) {
      return response({ error: "実績画像の説明対象を確認してください" }, 400);
    }

    const settingsValues = {
      ...DEFAULT_SETTINGS,
      ...Object.fromEntries(booleanFields.map(field => [field, payload[field]])),
      capacity,
      display_name: display_name.trim(),
      bio: bio.trim(),
      social_link: normalizedSocialLinks[0] ?? "",
      social_links: normalizedSocialLinks,
      updated_at: new Date().toISOString(),
    };

    let savedSettings;
    if (existing) {
      const { data, error } = await auth.admin
        .from("public_share_pages")
        .update(settingsValues)
        .eq("user_id", auth.user.id)
        .select(SETTINGS_COLUMNS)
        .single();
      if (error) throw error;
      savedSettings = data;
    } else {
      const { data, error } = await auth.admin
        .from("public_share_pages")
        .insert({
          user_id: auth.user.id,
          share_token: randomBytes(32).toString("base64url"),
          ...settingsValues,
        })
        .select(SETTINGS_COLUMNS)
        .single();
      if (error) throw error;
      savedSettings = data;
    }

    // ギャラリーは全削除→再insertではなく差分更新する。
    // 途中で失敗しても、変更していない行は残り、被害が「変更しようとした分だけ」に収まる。
    // （RPCトランザクション化が本筋だが、マイグレーション適用が別途必要になるため、
    //   まず差分更新＋失敗時の復旧で被害を最小化する）
    const desiredGallery = galleryImageIds.map((imageId: string, sortOrder: number) => ({
      user_id: auth.user.id,
      image_id: imageId,
      sort_order: sortOrder,
      caption: (galleryCaptions as Record<string, string>)[imageId]?.trim() ?? "",
    }));
    const { data: currentGallery, error: currentGalleryError } = await auth.admin
      .from("public_share_gallery")
      .select("image_id, sort_order, caption")
      .eq("user_id", auth.user.id);
    if (currentGalleryError) throw currentGalleryError;

    const currentByImageId = new Map((currentGallery ?? []).map(row => [row.image_id, row]));
    const desiredIds = new Set(desiredGallery.map(row => row.image_id));
    // 並び順が変わる行は UNIQUE(user_id, sort_order) と衝突するため、一度消して入れ直す対象にする
    const removedIds = (currentGallery ?? [])
      .filter(row => !desiredIds.has(row.image_id)).map(row => row.image_id);
    const reinsertRows = desiredGallery.filter(row => {
      const current = currentByImageId.get(row.image_id);
      return !current || current.sort_order !== row.sort_order;
    });
    const captionOnlyRows = desiredGallery.filter(row => {
      const current = currentByImageId.get(row.image_id);
      return current && current.sort_order === row.sort_order && (current.caption ?? "") !== row.caption;
    });
    const deleteIds = [...removedIds, ...reinsertRows.map(row => row.image_id)
      .filter(imageId => currentByImageId.has(imageId))];

    if (deleteIds.length > 0) {
      const { error: deleteGalleryError } = await auth.admin
        .from("public_share_gallery")
        .delete()
        .eq("user_id", auth.user.id)
        .in("image_id", deleteIds);
      if (deleteGalleryError) throw deleteGalleryError;
    }
    if (reinsertRows.length > 0) {
      const { error: galleryError } = await auth.admin
        .from("public_share_gallery").insert(reinsertRows);
      if (galleryError) {
        // 入れ直しに失敗したら、消した既存行をベストエフォートで戻す
        const restoreRows = (currentGallery ?? [])
          .filter(row => deleteIds.includes(row.image_id))
          .map(row => ({ user_id: auth.user.id, ...row }));
        if (restoreRows.length > 0) {
          const { error: restoreError } = await auth.admin
            .from("public_share_gallery").insert(restoreRows);
          if (restoreError) log.error("failed to restore gallery after insert error", restoreError);
        }
        throw galleryError;
      }
    }
    for (const row of captionOnlyRows) {
      const { error: captionError } = await auth.admin
        .from("public_share_gallery")
        .update({ caption: row.caption })
        .eq("user_id", auth.user.id)
        .eq("image_id", row.image_id);
      if (captionError) throw captionError;
    }

    log.info("share settings saved", { enabled: payload.enabled, galleryImages: galleryImageIds.length });
    return response({
      settings: {
        ...savedSettings,
        social_links: normalizedSocialLinks,
      },
      galleryImageIds,
      galleryCaptions: Object.fromEntries(galleryImageIds.map((imageId: string) => [
        imageId,
        (galleryCaptions as Record<string, string>)[imageId]?.trim() ?? "",
      ])),
    });
  } catch (error) {
    log.error("share settings POST failed", error);
    return response({ error: "共有設定を保存できませんでした" }, 500);
  }
});

export const DELETE = withRequestLog("api.share.settings", async (request: NextRequest) => {
  try {
    const auth = await requirePremium(request);
    if ("error" in auth && auth.error) return auth.error;

    const { error } = await auth.admin
      .from("public_share_pages")
      .delete()
      .eq("user_id", auth.user.id);
    if (error) throw error;
    log.info("share page deleted");
    return response({ deleted: true });
  } catch (error) {
    log.error("share settings DELETE failed", error);
    return response({ error: "共有ページを削除できませんでした" }, 500);
  }
});

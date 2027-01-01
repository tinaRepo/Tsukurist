import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";
import { GUIDE_PAGES } from "@/lib/guide-pages";
import { TOOLS } from "@/lib/tools";
import { USE_CASES } from "@/lib/use-cases";

export default function sitemap(): MetadataRoute.Sitemap {
    const publicPages = [
        ["/", 1.0],
        ["/about", 0.6],
        ["/guide", 0.7],
        ["/tools", 0.7],
        ["/use-cases", 0.7],
        ["/demo", 0.8],
        ["/terms", 0.3],
        ["/privacy", 0.3],
        ["/tokusho", 0.3],
    ] as const;

    return [
        ...publicPages.map(([path, priority]) => ({
            url: `${SITE_URL}${path}`,
            changeFrequency: "monthly" as const,
            priority,
        })),
        ...GUIDE_PAGES.map(p => ({
            url: `${SITE_URL}/guide/${p.slug}`,
            changeFrequency: "monthly" as const,
            priority: 0.6,
        })),
        ...TOOLS.map(t => ({
            url: `${SITE_URL}/tools/${t.slug}`,
            changeFrequency: "monthly" as const,
            priority: 0.7,
        })),
        ...USE_CASES.map(u => ({
            url: `${SITE_URL}/use-cases/${u.slug}`,
            changeFrequency: "monthly" as const,
            priority: 0.7,
        })),
    ];
}

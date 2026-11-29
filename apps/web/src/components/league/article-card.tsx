"use client";

import Link from "next/link";
import type { NewsArticleSummaryDTO } from "@azhl/types";
import { Card, CardContent } from "@/components/ui/card";
import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { ArticleDate } from "./article-date";
import { useTranslation } from "@/lib/i18n/use-translation";

export function ArticleCard({ article }: { article: NewsArticleSummaryDTO }) {
  const { t } = useTranslation();
  return (
    <Link href={`/news/${article.slug}`} className="block">
      <Card className="hover:border-accent h-full overflow-hidden transition-colors duration-150">
        <ImagePlaceholder ratio="aspect-[16/10]" />
        <CardContent className="flex h-full flex-col gap-3 p-5">
          <span className="text-foreground-secondary text-xs font-medium uppercase tracking-wide">
            <ArticleDate iso={article.publishedAt} />
          </span>
          <h3 className="font-display text-foreground-primary text-lg font-semibold uppercase leading-snug">
            {article.title}
          </h3>
          <span className="text-accent mt-auto pt-1 text-xs font-semibold uppercase tracking-wide">
            {t("common.readMore")}
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

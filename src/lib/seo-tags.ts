/*
  The two tags a search engine reads off a public page: which address is the
  real one (`rel=canonical`), and, on a story, what the story is (schema.org
  NewsArticle as JSON-LD).

  Both need the paper's public address. With none configured `siteUrl` hands
  back a bare path, and a relative canonical is not a canonical, so both stay
  off in local development.
*/
import { siteUrl } from "./paper.ts";

/*
  The router turns a `script:ld+json` meta entry into the script tag, but its
  `meta` type only lists ordinary <meta> attributes. The unused `name` is what
  lets this entry sit in that list without a cast at the call site.
*/
type JsonLdMeta = { "script:ld+json": Record<string, unknown>; name?: undefined };

export function canonicalLinks(path: string): { rel: "canonical"; href: string }[] {
  const url = siteUrl(path);
  return url.startsWith("http") ? [{ rel: "canonical", href: url }] : [];
}

function iso(value: string | undefined): string | undefined {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * The head entry that describes one published story, or nothing.
 *
 * The router serialises and HTML-escapes the object, so a headline holding
 * `</script>` cannot close the tag. `dateModified` is the newest correction:
 * the one change to a published story the paper keeps a public record of.
 */
export function newsArticleMeta(story: {
  path: string;
  headline: string;
  description: string;
  publishedAt: string;
  section: string;
  paperName: string;
  corrections?: { date: string }[];
}): JsonLdMeta[] {
  const url = siteUrl(story.path);
  if (!url.startsWith("http")) return [];
  const published = iso(story.publishedAt);
  const corrected = (story.corrections ?? [])
    .map((correction) => iso(correction.date))
    .filter((date): date is string => Boolean(date))
    .sort()
    .at(-1);
  const newsroom = {
    "@type": "NewsMediaOrganization",
    name: story.paperName,
    url: siteUrl("/"),
  };
  return [
    {
      "script:ld+json": {
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        headline: story.headline,
        description: story.description,
        url,
        mainEntityOfPage: url,
        image: [siteUrl("/og.jpg")],
        ...(published ? { datePublished: published } : {}),
        ...(corrected ? { dateModified: corrected } : {}),
        articleSection: story.section,
        author: newsroom,
        publisher: newsroom,
      },
    },
  ];
}

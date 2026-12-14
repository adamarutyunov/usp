import { describe, expect, it } from "vitest";
import { detectFacets, parseLinkMetadata, toRecordFacets } from "./bluesky-rich-text.js";

const bytes = (value: string) => new TextEncoder().encode(value).length;

describe("detectFacets", () => {
  it("measures links in UTF-8 bytes and drops trailing punctuation", () => {
    const text = "Статья: https://adam.ci/train/quit-social-media/.";
    const [link] = detectFacets(text);
    expect(link).toEqual({
      kind: "link",
      uri: "https://adam.ci/train/quit-social-media/",
      byteStart: bytes("Статья: "),
      byteEnd: bytes("Статья: https://adam.ci/train/quit-social-media/"),
    });
  });

  it("keeps balanced parentheses inside a link and drops the closing one around it", () => {
    const facets = detectFacets("(see https://en.wikipedia.org/wiki/Friction_(physics))");
    expect(facets.map((facet) => facet.kind === "link" && facet.uri)).toEqual([
      "https://en.wikipedia.org/wiki/Friction_(physics)",
    ]);
  });

  it("finds handles but not emails or bare words", () => {
    const text = "Thanks @Someone.bsky.social. Mail me@adam.ci or ping @nobody";
    const facets = detectFacets(text);
    expect(facets).toEqual([
      {
        kind: "mention",
        handle: "someone.bsky.social",
        byteStart: bytes("Thanks "),
        byteEnd: bytes("Thanks @Someone.bsky.social"),
      },
    ]);
  });

  it("finds hashtags without trailing punctuation and skips numeric ones", () => {
    const text = "#DigitalMinimalism, #2026 and #фокус!";
    const tags = detectFacets(text).map((facet) => facet.kind === "tag" && facet.tag);
    expect(tags).toEqual(["DigitalMinimalism", "фокус"]);
  });

  it("returns facets in text order", () => {
    const text = "#focus https://adam.ci @someone.bsky.social";
    expect(detectFacets(text).map((facet) => facet.kind)).toEqual(["tag", "link", "mention"]);
  });
});

describe("toRecordFacets", () => {
  it("drops mentions whose handle did not resolve", () => {
    const facets = detectFacets("@known.bsky.social @unknown.bsky.social https://adam.ci");
    const record = toRecordFacets(facets, new Map([["known.bsky.social", "did:plc:known"]]));
    expect(record.map((facet) => facet.features[0])).toEqual([
      { $type: "app.bsky.richtext.facet#mention", did: "did:plc:known" },
      { $type: "app.bsky.richtext.facet#link", uri: "https://adam.ci" },
    ]);
  });
});

describe("parseLinkMetadata", () => {
  it("reads Open Graph tags in any attribute order and decodes entities", () => {
    const html = `
      <title>Fallback</title>
      <meta content="I&#8217;ve quit social media" property="og:title">
      <meta property='og:description' content='Tom &amp; Jerry'>
      <meta property="og:image" content="/images/og.jpg">
    `;
    expect(parseLinkMetadata(html, "https://adam.ci/train/post/")).toEqual({
      title: "I’ve quit social media",
      description: "Tom & Jerry",
      imageUrl: "https://adam.ci/images/og.jpg",
    });
  });

  it("falls back to the document title and meta description", () => {
    const html = `<title>Plain &lt;page&gt;</title><meta name="description" content="About">`;
    expect(parseLinkMetadata(html, "https://example.com/")).toEqual({
      title: "Plain <page>",
      description: "About",
      imageUrl: undefined,
    });
  });
});

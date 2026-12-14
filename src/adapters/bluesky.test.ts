import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublishContext } from "./common.js";
import { publishToBluesky } from "./bluesky.js";

const ARTICLE_URL = "https://adam.ci/train/quit-social-media/";
const ARTICLE_HTML = `<meta property="og:title" content="I’ve quit social media with zero willpower">
<meta property="og:description" content="A blog on personal productivity">
<meta property="og:image" content="https://adam.ci/images/train/og.jpg">`;

function context(units: PublishContext["plan"]["units"], media: PublishContext["media"] = []): PublishContext {
  return {
    targetId: "bluesky/main/default",
    target: { platform: "bluesky", account: "main" },
    config: {
      accounts: {
        bluesky: {
          main: { identifier: "me.bsky.social", appPassword: "password" },
        },
      },
    },
    plan: { units },
    media,
    dryRun: false,
  };
}

function mockBluesky() {
  const records: Array<Record<string, unknown>> = [];
  const requestedUrls: string[] = [];
  globalThis.fetch = vi.fn(async (url, init) => {
    const target = String(url);
    requestedUrls.push(target);
    if (target.endsWith("com.atproto.server.createSession")) {
      return Response.json({ accessJwt: "jwt", did: "did:plc:me", handle: "me.bsky.social" });
    }
    if (target.includes("com.atproto.identity.resolveHandle")) {
      return target.includes("friend.bsky.social")
        ? Response.json({ did: "did:plc:friend" })
        : Response.json({ error: "InvalidRequest" }, { status: 400 });
    }
    if (target === ARTICLE_URL) {
      return new Response(ARTICLE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (target === "https://adam.ci/images/train/og.jpg") {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    }
    if (target.endsWith("com.atproto.repo.uploadBlob")) {
      return Response.json({ blob: { $type: "blob", ref: { $link: "thumb" } } });
    }
    if (target.endsWith("com.atproto.repo.createRecord")) {
      const body = JSON.parse(String(init?.body));
      records.push(body.record);
      return Response.json({ uri: `at://did:plc:me/app.bsky.feed.post/${records.length}`, cid: `cid-${records.length}` });
    }
    throw new Error(`Unexpected request: ${target}`);
  }) as typeof fetch;
  return { records, requestedUrls };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("publishToBluesky", () => {
  it("adds link and mention facets and a link card with a thumbnail", async () => {
    const { records } = mockBluesky();
    const text = `New post: ${ARTICLE_URL} with thanks to @friend.bsky.social and @ghost.bsky.social`;

    await publishToBluesky(context([{ text }]));

    const [record] = records;
    expect(record.facets).toEqual([
      {
        index: { byteStart: 10, byteEnd: 10 + ARTICLE_URL.length },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: ARTICLE_URL }],
      },
      {
        index: { byteStart: text.indexOf("@friend"), byteEnd: text.indexOf("@friend") + "@friend.bsky.social".length },
        features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:friend" }],
      },
    ]);
    expect(record.embed).toEqual({
      $type: "app.bsky.embed.external",
      external: {
        uri: ARTICLE_URL,
        title: "I’ve quit social media with zero willpower",
        description: "A blog on personal productivity",
        thumb: { $type: "blob", ref: { $link: "thumb" } },
      },
    });
  });

  it("keeps the image embed instead of a link card when the post has images", async () => {
    const { records, requestedUrls } = mockBluesky();
    const image = {
      id: "img1",
      alt: "Blocked page",
      rawPath: "./blocked.png",
      resolvedPath: "/tmp/blocked.png",
      isRemote: false,
      mime: "image/png",
      data: Buffer.from([1]),
    };

    await publishToBluesky(context([{ text: `Read it: ${ARTICLE_URL}`, mediaRefs: ["img1"] }], [image]));

    expect((records[0].embed as { $type: string }).$type).toBe("app.bsky.embed.images");
    expect(requestedUrls).not.toContain(ARTICLE_URL);
    expect(records[0].facets).toHaveLength(1);
  });

  it("posts without a card when the page cannot be fetched", async () => {
    const { records } = mockBluesky();

    await publishToBluesky(context([{ text: "Dead link https://example.invalid/page" }]));

    expect(records[0].embed).toBeUndefined();
    expect(records[0].facets).toHaveLength(1);
  });

  it("leaves plain text posts without facets", async () => {
    const { records } = mockBluesky();

    await publishToBluesky(context([{ text: "Just words" }, { text: "More words" }]));

    expect(records.map((record) => record.facets)).toEqual([undefined, undefined]);
    expect(records[1].reply).toBeDefined();
  });
});

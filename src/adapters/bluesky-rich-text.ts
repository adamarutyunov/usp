export type DetectedFacet =
  | { kind: "link"; byteStart: number; byteEnd: number; uri: string }
  | { kind: "mention"; byteStart: number; byteEnd: number; handle: string }
  | { kind: "tag"; byteStart: number; byteEnd: number; tag: string };

export type RecordFacet = {
  index: { byteStart: number; byteEnd: number };
  features: Array<Record<string, string>>;
};

export type LinkMetadata = {
  title: string;
  description: string;
  imageUrl?: string;
};

const encoder = new TextEncoder();

const LINK_PATTERN = /(^|[\s(])(https?:\/\/\S+)/gi;
const MENTION_PATTERN = /(^|[\s(])(@([a-zA-Z0-9][a-zA-Z0-9.-]*))/g;
const TAG_PATTERN = /(^|\s)([#＃]([^\s#＃]+))/gu;
const LINK_TRAILING_PUNCTUATION = /[.,;:!?"'”’»]$/;
const MAX_TAG_LENGTH = 64;

function byteLength(value: string) {
  return encoder.encode(value).length;
}

function byteRange(text: string, start: number, value: string) {
  const byteStart = byteLength(text.slice(0, start));
  return { byteStart, byteEnd: byteStart + byteLength(value) };
}

function count(value: string, character: string) {
  return value.split(character).length - 1;
}

function trimLink(uri: string) {
  let trimmed = uri;
  for (;;) {
    if (LINK_TRAILING_PUNCTUATION.test(trimmed)) {
      trimmed = trimmed.slice(0, -1);
    } else if (trimmed.endsWith(")") && count(trimmed, "(") < count(trimmed, ")")) {
      trimmed = trimmed.slice(0, -1);
    } else {
      return trimmed;
    }
  }
}

function isHandle(value: string) {
  const labels = value.split(".");
  return labels.length >= 2 && labels.every(Boolean) && /^[a-zA-Z]{2,}$/.test(labels.at(-1)!);
}

export function detectFacets(text: string): DetectedFacet[] {
  const facets: DetectedFacet[] = [];

  for (const match of text.matchAll(LINK_PATTERN)) {
    const uri = trimLink(match[2]);
    if (!URL.canParse(uri)) {
      continue;
    }
    facets.push({ kind: "link", uri, ...byteRange(text, match.index + match[1].length, uri) });
  }

  for (const match of text.matchAll(MENTION_PATTERN)) {
    const handle = match[3].replace(/[.-]+$/, "");
    if (!isHandle(handle)) {
      continue;
    }
    facets.push({ kind: "mention", handle: handle.toLowerCase(), ...byteRange(text, match.index + match[1].length, `@${handle}`) });
  }

  for (const match of text.matchAll(TAG_PATTERN)) {
    const tag = match[3].replace(/\p{P}+$/u, "");
    if (!tag || tag.length > MAX_TAG_LENGTH || !/[^\d\p{P}]/u.test(tag) || tag.startsWith("️")) {
      continue;
    }
    facets.push({ kind: "tag", tag, ...byteRange(text, match.index + match[1].length, `#${tag}`) });
  }

  return facets.sort((first, second) => first.byteStart - second.byteStart);
}

export function toRecordFacets(facets: DetectedFacet[], didByHandle: Map<string, string>): RecordFacet[] {
  return facets.flatMap((facet): RecordFacet[] => {
    const index = { byteStart: facet.byteStart, byteEnd: facet.byteEnd };
    if (facet.kind === "link") {
      return [{ index, features: [{ $type: "app.bsky.richtext.facet#link", uri: facet.uri }] }];
    }
    if (facet.kind === "tag") {
      return [{ index, features: [{ $type: "app.bsky.richtext.facet#tag", tag: facet.tag }] }];
    }
    const did = didByHandle.get(facet.handle);
    return did ? [{ index, features: [{ $type: "app.bsky.richtext.facet#mention", did }] }] : [];
  });
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
    }
    if (code.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
  });
}

function parseAttributes(tag: string) {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attributes.set(match[1].toLowerCase(), decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return attributes;
}

export function parseLinkMetadata(html: string, pageUrl: string): LinkMetadata {
  const meta = new Map<string, string>();
  for (const match of html.matchAll(/<meta\s[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const key = (attributes.get("property") ?? attributes.get("name"))?.toLowerCase();
    const content = attributes.get("content");
    if (key && content && !meta.has(key)) {
      meta.set(key, content.trim());
    }
  }

  const documentTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = meta.get("og:title") ?? meta.get("twitter:title") ?? (documentTitle ? decodeEntities(documentTitle).trim() : "");
  const description = meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description") ?? "";
  const image = meta.get("og:image") ?? meta.get("twitter:image");

  let imageUrl: string | undefined;
  if (image) {
    try {
      imageUrl = new URL(image, pageUrl).toString();
    } catch {
      imageUrl = undefined;
    }
  }
  return { title, description, imageUrl };
}

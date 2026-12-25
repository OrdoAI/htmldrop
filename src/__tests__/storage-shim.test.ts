import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";
import { bytesToStream, collectStream, pipeThrough } from "../envelope";
import { STORAGE_SHIM, injectStorageShim } from "../storage-shim";

const S = STORAGE_SHIM;

function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

async function run(page: string | Uint8Array, size?: number): Promise<string> {
  const bytes = typeof page === "string" ? new TextEncoder().encode(page) : page;
  const source = size ? chunked(bytes, size) : bytesToStream(bytes);
  const out = await collectStream(pipeThrough(source, injectStorageShim()));
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(out);
}

describe("injectStorageShim", () => {
  // [what, bytes that stay in front of the shim, bytes that follow it]
  const cases: [string, string, string][] = [
    ["a full page", "<!doctype html>", "\n<html lang=\"zh\"><head class=\"a\"><script>1</script></head></html>"],
    ["an uppercase doctype with a public id", "<!DOCTYPE HTML PUBLIC \"-//W3C//DTD HTML 4.01//EN\">", "<HTML></HTML>"],
    ["whitespace and comments before the doctype", "\n <!-- a > b --><!--><!DOCTYPE html>", "<p>x</p>"],
    ["an XML declaration", "<?xml version=\"1.0\"?>\n<!DOCTYPE html>", "<html></html>"],
    ["a byte order mark", "\ufeff<!doctype html>", "<p>中文</p>"],
    ["no doctype", "", "<h1>Test</h1>"],
    ["no doctype, script first", "", "<script>localStorage.x</script>"],
    ["plain text", "", "中文"],
    ["a doctype that is only text later on", "", "<p>&lt;</p><!doctype html>"],
    ["an empty page", "", ""],
    ["one byte", "", "<"],
  ];

  for (const [what, before, after] of cases) {
    it(`${what}: same result whole and split into any chunks`, async () => {
      expect(await run(before + after)).toBe(before + S + after);
      for (const size of [1, 2, 3, 7, 16]) {
        expect(await run(before + after, size)).toBe(before + S + after);
      }
    });
  }

  it("leaves a page alone when the shim could not go ahead of its scripts safely", async () => {
    const unclosed = "<!-- never closed <p>x</p>";
    expect(await run(unclosed)).toBe(unclosed);
    // A doctype may still follow past the bytes it is willing to hold back.
    const long = `<!--${"x".repeat(70 * 1024)}--><!doctype html><p>x</p>`;
    expect(await run(long)).toBe(long);
    expect(await run(long, 4096)).toBe(long);
  });

  it("leaves UTF-16 pages byte for byte as uploaded", async () => {
    for (const bom of [[0xff, 0xfe], [0xfe, 0xff]]) {
      const page = new Uint8Array([...bom, 0x3c, 0x00, 0x70, 0x00, 0x3e, 0x00]);
      const out = await collectStream(pipeThrough(chunked(page, 1), injectStorageShim()));
      expect(out).toEqual(page);
    }
  });
});

describe("previews carry the storage shim", () => {
  const html = "<!doctype html><html><head><script>sessionStorage.getItem('t')</script></head><body>x</body></html>";

  async function create(extra: object = {}) {
    const res = await SELF.fetch("http://localhost/api/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ html, filename: "t.html", ...extra }),
    });
    return res.json<{ id: string; password: string }>();
  }

  it("ahead of the page's own scripts, once, with the sandbox unchanged", async () => {
    const priv = await create();
    const boot = await SELF.fetch(`http://localhost/${priv.id}?p=${priv.password}`, { redirect: "manual" });
    const cookie = boot.headers.get("Set-Cookie")!.split(";")[0];
    const open = await create({ public: true });
    const views: [string, Record<string, string>][] = [
      [priv.id, { Cookie: cookie }],
      [priv.id, { Cookie: cookie, "Sec-Fetch-Dest": "iframe" }],
      [open.id, {}],
    ];
    for (const [id, headers] of views) {
      const res = await SELF.fetch(`http://localhost/${id}`, { headers });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Security-Policy")).toBe("sandbox allow-scripts; frame-ancestors 'self'");
      const body = await res.text();
      expect(body.startsWith(`<!doctype html>${S}<html><head><script>sessionStorage`)).toBe(true);
      expect(body.split(S).length).toBe(2);
    }
  });

  it("the password page does not", async () => {
    const page = await create();
    const res = await SELF.fetch(`http://localhost/${page.id}`);
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(S);
  });
});

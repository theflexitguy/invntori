import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GET } from "@/app/api/mcp/route";
import { handleRpc, PROTOCOL_VERSION, SERVER_INFO } from "@/lib/mcp/server";
import { serverInfoFor } from "@/lib/mcp/identity";
import { renderLandingPage, wantsLandingPage } from "@/lib/mcp/landing";
import type { McpCaller } from "@/lib/mcp/auth";
import type { ToolContext } from "@/lib/mcp/types";

const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
const get = (headers: Record<string, string> = {}, url = "https://www.invntori.app/api/mcp") => GET(new NextRequest(url, { method: "GET", headers }));
const headersOf = (h: Record<string, string>) => new Headers(h);

describe("GET /api/mcp: who gets the page and who gets JSON", () => {
  it("serves the page to a browser navigation", () => {
    expect(wantsLandingPage(headersOf({ accept: BROWSER_ACCEPT, "user-agent": "Mozilla/5.0 Safari/605.1.15" }))).toBe(true);
    expect(wantsLandingPage(headersOf({ "sec-fetch-dest": "document", accept: "*/*" }))).toBe(true);
  });

  it.each([
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Twitterbot/1.0",
    "WhatsApp/2.23.20.0",
    "TelegramBot (like TwitterBot)",
    "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605.1.15 (Applebot/0.1)",
    "LinkedInBot/1.0 (compatible; Mozilla/5.0)",
  ])("serves the page to the link-preview crawler %s even with Accept */*", (ua) => {
    expect(wantsLandingPage(headersOf({ accept: "*/*", "user-agent": ua }))).toBe(true);
  });

  it.each([
    ["no headers", {}],
    ["curl", { accept: "*/*", "user-agent": "curl/8.5.0" }],
    ["application/json", { accept: "application/json" }],
    ["a streamable HTTP client", { accept: "application/json, text/event-stream" }],
    ["an SSE listener", { accept: "text/event-stream" }],
    ["an MCP client that sends a browser-like Accept but MCP headers", { accept: BROWSER_ACCEPT, "mcp-protocol-version": "2025-06-18" }],
    ["a client with a session", { accept: "text/html", "mcp-session-id": "abc" }],
    ["a client with a token", { accept: BROWSER_ACCEPT, authorization: "Bearer invntori_at_x" }],
    ["a bot whose user agent only mentions a browser", { accept: "*/*", "user-agent": "Mozilla/5.0 (compatible; MyMcpClient/1.0)" }],
    ["an SSE listener that is also called a crawler", { accept: "text/event-stream", "user-agent": "Googlebot" }],
  ])("keeps serving JSON to %s", (_name, h) => {
    expect(wantsLandingPage(headersOf(h))).toBe(false);
  });

  it("responds with HTML and the preview metadata to a browser", async () => {
    const res = await get({ accept: BROWSER_ACCEPT });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("vary")).toMatch(/Accept/);
    const html = await res.text();
    expect(html).toContain("Inventory connector");
    expect(html).toContain("https://www.invntori.app/api/mcp");
    expect(html).toContain("Press Connect");
    expect(html).toContain('<meta property="og:image" content="https://www.invntori.app/icon-512.png">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain('<meta name="twitter:image" content="https://www.invntori.app/icon-512.png">');
    expect(html).toContain('<meta property="og:title"');
    expect(html).toContain('<link rel="icon" href="/favicon.ico"');
    expect(html).not.toContain("logo.png");
  });

  it("responds with the same JSON discovery document as before, plus the icons, to an MCP client", async () => {
    const res = await get({ accept: "application/json, text/event-stream" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    const body = await res.json();
    expect(body).toMatchObject({ name: "invntori", version: "2.0.0", protocolVersion: PROTOCOL_VERSION, transport: "http" });
    expect(body.auth).toMatch(/^OAuth 2\.1/);
    expect(body.icons[0]).toEqual({ src: "https://www.invntori.app/icon.png", mimeType: "image/png", sizes: ["1024x1024"] });
  });

  it("returns JSON when Accept is */* and the caller is not a known preview crawler", async () => {
    const res = await get({ accept: "*/*", "user-agent": "curl/8.5.0" });
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
  });

  it("builds absolute URLs from the forwarded origin", async () => {
    const res = await get({ accept: "text/html", "x-forwarded-host": "preview.example.test", "x-forwarded-proto": "https" });
    expect(await res.text()).toContain('content="https://preview.example.test/icon-512.png"');
  });

  it("escapes a hostile Host header", () => {
    const html = renderLandingPage('https://x"><script>alert(1)</script>');
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;alert(1)");
  });
});

describe("the Inventory icon", () => {
  const publicFile = (name: string) => join(process.cwd(), "public", name);

  it("is advertised in serverInfo on initialize, from the request origin", async () => {
    const boom = new Proxy({}, { get: () => () => { throw new Error("must not be touched"); } });
    const caller = { name: "Una", email: "una@x.test" } as McpCaller;
    const ctx = (origin?: string) => ({ db: boom, caller, company: boom, auth: boom, callFunction: boom, origin }) as unknown as ToolContext;

    const res = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize" }, ctx("https://www.invntori.app"));
    const info = (res?.result as { serverInfo: ReturnType<typeof serverInfoFor> }).serverInfo;
    expect(info).toMatchObject({ name: "invntori", version: "2.0.0", title: "Inventory" });
    expect(info.icons).toEqual([
      { src: "https://www.invntori.app/icon.png", mimeType: "image/png", sizes: ["1024x1024"] },
      { src: "https://www.invntori.app/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
    ]);

    const fallback = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize" }, ctx());
    expect((fallback?.result as { serverInfo: { icons: { src: string }[] } }).serverInfo.icons[0].src).toBe("https://www.invntori.app/icon.png");
  });

  it("leaves the bare server identity unchanged", () => {
    expect(SERVER_INFO).toEqual({ name: "invntori", version: "2.0.0" });
  });

  it("ships the files the icon URLs point at, as real PNG and ICO data", () => {
    const png = readFileSync(publicFile("icon-512.png"));
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.readUInt32BE(16)).toBe(512);
    expect(png.readUInt32BE(20)).toBe(512);
    expect(png.length).toBeLessThan(300 * 1024);
    expect(existsSync(publicFile("icon.png"))).toBe(true);

    const ico = readFileSync(join(process.cwd(), "src/app/favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThan(0);
  });
});

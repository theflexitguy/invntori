import { ICON_PATH, ICON_PREVIEW_PATH } from "@/lib/mcp/identity";

/**
 * `GET /api/mcp` serves two audiences. MCP clients and scripts get the JSON discovery document, as they always
 * have. People opening or sharing the link, and the crawlers that build link previews, get a web page.
 *
 * Accept alone cannot tell them apart: preview crawlers such as facebookexternalhit send `Accept: *\/*`, and so
 * do curl and many MCP clients. So the decision uses, in order:
 *   1. Signals only an API client sends: Authorization, MCP-Protocol-Version, MCP-Session-Id, or an Accept that
 *      asks for text/event-stream. These always get JSON.
 *   2. Signals of a person or a preview crawler: an Accept that asks for text/html, a browser navigation
 *      (Sec-Fetch-Dest: document or iframe), or a known link-preview crawler User-Agent. These get the page.
 *   3. Anything else (`*\/*`, no Accept, application/json) gets JSON, which is what every client got before.
 */
const PREVIEW_CRAWLER =
  /facebookexternalhit|facebot|twitterbot|slackbot|slack-imgproxy|discordbot|telegrambot|whatsapp|linkedinbot|skypeuripreview|embedly|pinterestbot|redditbot|mastodon|iframely|vkshare|applebot|googlebot|bingbot|bingpreview|google-pagerenderer|signal-?preview|line-poker|kakaotalk-scrap|naverbot|yandex|duckduckbot|baiduspider|w3c_validator/i;

export function wantsLandingPage(headers: Headers): boolean {
  if (headers.has("authorization") || headers.has("mcp-protocol-version") || headers.has("mcp-session-id")) return false;

  const accept = (headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/event-stream")) return false;
  if (accept.includes("text/html") || accept.includes("application/xhtml+xml")) return true;

  const dest = headers.get("sec-fetch-dest");
  if (dest === "document" || dest === "iframe") return true;

  return PREVIEW_CRAWLER.test(headers.get("user-agent") ?? "");
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const TITLE = "Inventory connector · invntori";
const DESCRIPTION = "Connect your AI assistant to Inventory. Add this URL as a custom connector, press Connect, and sign in with your Inventory email and password.";

const STYLE = `
:root{color-scheme:dark;--card:#1c1c1e;--card-2:#2c2c2e;--label-2:rgba(235,235,245,.6);--label-3:rgba(235,235,245,.3);--blue:#0a84ff}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;min-height:100vh;min-height:100dvh;background:#000;color:#fff;letter-spacing:-.01em;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","Segoe UI",Roboto,system-ui,"Helvetica Neue",Arial,sans-serif}
main{min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:calc(2rem + env(safe-area-inset-top,0px)) calc(1rem + env(safe-area-inset-right,0px)) calc(2rem + env(safe-area-inset-bottom,0px)) calc(1rem + env(safe-area-inset-left,0px))}
.wrap{width:100%;max-width:28rem}
header{text-align:center;margin-bottom:2rem}
.icon{display:block;width:128px;height:128px;margin:0 auto 1rem;border-radius:22%;background:#000}
h1{margin:0;font-size:34px;line-height:1.1;font-weight:700;letter-spacing:-.02em}
.tag{margin:.5rem 0 0;font-size:15px;color:var(--label-2)}
.card{background:var(--card);border-radius:18px;padding:1.5rem}
.label{margin:0 0 .5rem;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--label-2)}
.url{display:flex;align-items:center;gap:.5rem;background:var(--card-2);border-radius:12px;padding:.375rem .375rem .375rem 1rem}
.url code{flex:1;min-width:0;overflow-wrap:anywhere;font:500 15px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0;user-select:all}
.copy{display:none;flex:none;appearance:none;border:0;cursor:pointer;background:var(--blue);color:#fff;font-weight:600;font-size:15px;line-height:1;font-family:inherit;border-radius:10px;padding:.75rem 1rem;min-height:44px}
.copy:active{background:#0071e3}
.copy:focus-visible{outline:2px solid #fff;outline-offset:2px}
.js .copy{display:inline-block}
ol{list-style:none;margin:1.5rem 0 0;padding:0;display:grid;gap:1rem}
li{display:flex;gap:.875rem;align-items:flex-start}
.n{flex:none;width:28px;height:28px;border-radius:50%;background:var(--card-2);color:var(--blue);font-size:14px;font-weight:700;display:flex;align-items:center;justify-content:center}
li strong{display:block;font-size:17px;font-weight:600;line-height:28px}
li span{display:block;font-size:15px;color:var(--label-2);line-height:1.35}
.dev{margin:1.5rem 0 0;padding-top:1.25rem;border-top:1px solid #38383a;font-size:13px;line-height:1.45;color:var(--label-2)}
.dev code{font:500 12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0;color:#fff;overflow-wrap:anywhere}
.foot{margin:1.5rem 0 0;text-align:center;font-size:13px;color:var(--label-3)}
.foot a{color:var(--label-2);text-decoration:none}
.foot a:hover{color:#fff}
@media (min-width:640px){.icon{width:144px;height:144px}h1{font-size:40px}.card{padding:2rem}}
@media (max-width:480px){.url{flex-direction:column;align-items:stretch;padding:.75rem}.url code{padding:.25rem;font-size:14px}.copy{width:100%}}
@media (max-width:380px){h1{font-size:30px}}
`;

const COPY_SCRIPT = `
document.documentElement.classList.add("js");
var b=document.querySelector(".copy");
if(b){b.addEventListener("click",function(){
var t=b.getAttribute("data-url");
function done(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1600)}
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(done,function(){})}
else{var r=document.createRange();r.selectNodeContents(document.getElementById("mcp-url"));var s=getSelection();s.removeAllRanges();s.addRange(r);try{document.execCommand("copy");done()}catch(e){}}
})}
`;

/** The page people see at `/api/mcp`. Every interpolated value is escaped: the origin comes from request headers. */
export function renderLandingPage(origin: string): string {
  const o = escapeHtml(origin);
  const url = `${o}/api/mcp`;
  const image = `${o}${ICON_PREVIEW_PATH}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${TITLE}</title>
<meta name="description" content="${DESCRIPTION}">
<meta name="theme-color" content="#000000">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="${ICON_PATH}" type="image/png">
<link rel="apple-touch-icon" href="${ICON_PATH}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="invntori">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESCRIPTION}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:secure_url" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta property="og:image:alt" content="The Inventory app icon: a teal cube on black">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${TITLE}">
<meta name="twitter:description" content="${DESCRIPTION}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="The Inventory app icon: a teal cube on black">
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="wrap">
<header>
<img class="icon" src="${ICON_PREVIEW_PATH}" width="144" height="144" alt="Inventory">
<h1>Inventory connector</h1>
<p class="tag">Let your AI assistant work with your team's inventory</p>
</header>
<div class="card">
<p class="label">Connector URL</p>
<div class="url"><code id="mcp-url">${url}</code><button class="copy" type="button" data-url="${url}">Copy</button></div>
<ol>
<li><span class="n">1</span><div><strong>Add a custom connector</strong><span>In your assistant, add a custom connector and paste the URL above.</span></div></li>
<li><span class="n">2</span><div><strong>Press Connect</strong><span>Your assistant opens the Inventory sign-in.</span></div></li>
<li><span class="n">3</span><div><strong>Sign in</strong><span>Use your Inventory email and password, then allow the connection.</span></div></li>
</ol>
<p class="dev">Building a client? This URL speaks MCP over HTTP: <code>POST</code> JSON-RPC here, or <code>GET</code> it with <code>Accept: application/json</code> for the discovery document.</p>
</div>
<p class="foot">Access is managed by your company administrator. <a href="/">Open Inventory</a></p>
</div>
</main>
<script>${COPY_SCRIPT}</script>
</body>
</html>
`;
}

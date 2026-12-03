/** Name, version and icon the server advertises. `SERVER_INFO` stays the bare identity; icons need an absolute URL, so they depend on the request origin. */
export const SERVER_INFO = { name: "invntori", version: "2.0.0" };

/** Used when a caller's public origin is unknown (the origin is normally taken from the request). */
export const CANONICAL_ORIGIN = "https://www.invntori.app";

/** The Inventory app icon (teal cube on black). `/icon.png` is the app's own icon file; `/icon-512.png` is the same artwork scaled down for previews. */
export const ICON_PATH = "/icon.png";
export const ICON_PREVIEW_PATH = "/icon-512.png";

export interface McpIcon {
  src: string;
  mimeType: string;
  sizes: string[];
}

export function serverIcons(origin: string): McpIcon[] {
  return [
    { src: `${origin}${ICON_PATH}`, mimeType: "image/png", sizes: ["1024x1024"] },
    { src: `${origin}${ICON_PREVIEW_PATH}`, mimeType: "image/png", sizes: ["512x512"] },
  ];
}

/** MCP `Implementation` (spec 2025-11-25): name, version, title, websiteUrl and icons. Older clients ignore the extra fields. */
export function serverInfoFor(origin: string = CANONICAL_ORIGIN) {
  return { ...SERVER_INFO, title: "Inventory", websiteUrl: origin, icons: serverIcons(origin) };
}

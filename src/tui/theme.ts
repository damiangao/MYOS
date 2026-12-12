/** Minimal theme: no third-party color library, ANSI only */
const c = (code: string) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
export const cyan = c('36');
export const dim = c('2');
export const bold = c('1');
export const yellow = c('33');
export const red = c('31');

export const editorTheme = {
  borderColor: dim,
  selectList: {
    selectedPrefix: cyan,
    selectedText: bold,
    description: dim,
    scrollInfo: dim,
    noMatch: dim,
  },
};

export const markdownTheme = {
  heading: bold, link: cyan, linkUrl: dim, code: yellow, codeBlock: yellow,
  codeBlockBorder: dim, quote: dim, quoteBorder: dim, hr: dim, listBullet: cyan,
  bold, italic: dim, strikethrough: dim, underline: dim,
};

/**
 * Theme: use pi's implementation rather than hand-picked colors (path B, 2026-12-10).
 *
 * pi exports `getMarkdownTheme()` / `getSelectListTheme()` with colors, code blocks and inline styles
 * already tuned; a home-made minimal theme only looks like a different product.
 */
export async function piThemes(): Promise<{ markdown: any; selectList: any } | undefined> {
  try {
    const pi = await import('@earendil-works/pi-coding-agent');
    pi.initTheme?.();
    return { markdown: pi.getMarkdownTheme?.(), selectList: pi.getSelectListTheme?.() };
  } catch {
    return undefined; // Fall back to the minimal theme when unavailable; the main flow is unaffected
  }
}

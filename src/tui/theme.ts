/** 最小主题：不引第三方颜色库，只用 ANSI */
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
 * 主题：直接用 pi 的实现，不自己配色（路 B，2026-12-10）。
 *
 * pi 的 `getMarkdownTheme()` / `getSelectListTheme()` 是公开导出，颜色、代码块、行内样式
 * 都已调过；我们自造的极简主题只会显得"不是同一个东西"。
 */
export async function piThemes(): Promise<{ markdown: any; selectList: any } | undefined> {
  try {
    const pi = await import('@earendil-works/pi-coding-agent');
    pi.initTheme?.();
    return { markdown: pi.getMarkdownTheme?.(), selectList: pi.getSelectListTheme?.() };
  } catch {
    return undefined; // 拿不到就退回极简主题，不影响主流程
  }
}

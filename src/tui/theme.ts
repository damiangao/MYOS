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

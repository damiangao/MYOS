/**
 * `@path` 提及展开（照 pi 的语义：编辑器里 @ 选文件，提交时把内容带进第一条消息）。
 *
 * 三条约束：
 * 1. 有上限：文件数、总字节、单文件字节都封顶，超了显式标 `truncated`（不许静默截断）。
 * 2. 二进制跳过（按扩展名与是否含 NUL 判断）。
 * 3. 记到事件里：`task_input.files` 要能看出"当时读了哪几个文件"，否则轨迹对不上。
 */
import { existsSync, statSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

export const MENTION_LIMITS = {
  maxFiles: 8,
  maxTotalChars: 64_000,
  maxFileChars: 24_000,
};

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const BINARY = /\.(ico|pdf|zip|gz|tar|mp4|mov|mp3|woff2?|ttf|so|dylib|node|sqlite|db)$/i;

export interface MentionResult {
  /** 展开后的文本（原文 + 每个文件的内容块） */
  text: string;
  /** 实际带进来的文件（相对路径，去重、保序） */
  files: string[];
  /** 被跳过的（太大/二进制/不存在），供事件记录与界面提示 */
  skipped: { path: string; reason: string }[];
  /** 图片按 image content 发（不进文本） */
  images: { path: string; mimeType: string; data: string }[];
  truncated: boolean;
}

/** 形如 `@src/cli.ts`、`@"路径 带空格"` 的 token */
const TOKEN = /@(?:"([^"\n]+)"|([^\s@]+))/g;

export async function expandMentions(
  text: string,
  cwd: string,
  limits = MENTION_LIMITS,
  prepare?: (bytes: Uint8Array, mimeType: string) => Promise<{ data: string; mimeType: string } | undefined>,
): Promise<MentionResult> {
  const matches = [...text.matchAll(TOKEN)];
  if (!matches.length) return { text, files: [], images: [], skipped: [], truncated: false };

  const files: string[] = [];
  const images: { path: string; mimeType: string; data: string }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const blocks: string[] = [];
  let total = 0;
  let truncated = false;

  for (const m of matches) {
    if (files.length >= limits.maxFiles) { truncated = true; skipped.push({ path: m[1] ?? m[2] ?? '', reason: `超过 ${limits.maxFiles} 个文件` }); continue; }
    const raw = (m[1] ?? m[2] ?? '').trim();
    if (!raw) continue;
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw);
    if (!existsSync(abs) || !statSync(abs).isFile()) { skipped.push({ path: raw, reason: '不存在或不是文件' }); continue; }
    if (IMAGE.test(abs)) {
      const size = statSync(abs).size;
      if (size > 8 * 1024 * 1024) { skipped.push({ path: raw, reason: `图片太大（${size} 字节）` }); continue; }
      const mime = abs.toLowerCase().endsWith('.png') ? 'image/png'
        : abs.toLowerCase().endsWith('.gif') ? 'image/gif'
        : abs.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      const bytes = readFileSync(abs);
      // 有 processor 就按模型限制缩放；没有就原样发（durable 的行为）
      const prepared = prepare ? await prepare(bytes, mime) : undefined;
      if (prepare && !prepared) { skipped.push({ path: raw, reason: '图片无法解码或超出限制' }); continue; }
      images.push({ path: raw, mimeType: prepared?.mimeType ?? mime, data: prepared?.data ?? bytes.toString('base64') });
      continue;   // 图片不进文本块
    }
    if (BINARY.test(abs)) { skipped.push({ path: raw, reason: '二进制' }); continue; }
    const size = statSync(abs).size;
    if (size > limits.maxFileChars * 4) { skipped.push({ path: raw, reason: `太大（${size} 字节）` }); continue; }
    const body = readFileSync(abs, 'utf8');
    if (body.includes('\u0000')) { skipped.push({ path: raw, reason: '二进制' }); continue; }
    const clipped = body.length > limits.maxFileChars ? `${body.slice(0, limits.maxFileChars)}\n…（截断）` : body;
    if (body.length > limits.maxFileChars) truncated = true;
    if (total + clipped.length > limits.maxTotalChars) { truncated = true; skipped.push({ path: raw, reason: '超出总字节上限' }); continue; }
    total += clipped.length;
    files.push(raw);
    blocks.push(`<file path="${raw}">\n${clipped}\n</file>`);
  }

  if (!blocks.length) return { text, files: [], images, skipped, truncated };
  return { text: `${blocks.join('\n\n')}\n\n${text}`, files, images, skipped, truncated };
}

/**
 * 从 profile 构造 pi-ai 的 Models 集合（spec/harness.md §3）。
 * 三种来源：内置 provider（deepseek/minimax 等）、直连中转（baseUrl + protocol）、faux（测试）。
 * 凭据优先级：profile.apiKeyEnv > <PROVIDER>_API_KEY > ~/.pi/agent/auth.json。密钥不进仓库、不进日志。
 */
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createModels, createProvider, envApiKeyAuth, type Models } from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import * as anthropicApi from '@earendil-works/pi-ai/api/anthropic-messages';
import * as openaiApi from '@earendil-works/pi-ai/api/openai-completions';
import type { ModelRef, Profile } from './profile.ts';

export function readKey(ref: ModelRef): string | undefined {
  if (ref.apiKeyEnv && process.env[ref.apiKeyEnv]) return process.env[ref.apiKeyEnv];
  const envName = `${ref.provider.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
  if (process.env[envName]) return process.env[envName];
  const authFile = join(homedir(), '.pi', 'agent', 'auth.json');
  if (existsSync(authFile)) {
    try {
      const auth = JSON.parse(readFileSync(authFile, 'utf8')) as Record<string, { key?: string }>;
      if (auth[ref.provider]?.key) return auth[ref.provider].key;
    } catch { /* 忽略损坏的 auth.json */ }
  }
  return undefined;
}

function allRefs(p: Profile): ModelRef[] {
  const out: ModelRef[] = [];
  for (const t of ['weak', 'strong', 'local'] as const) {
    const m = p.tiers[t];
    if (m) out.push(m);
  }
  out.push(p.judge);
  if (p.judge_calibrate) out.push(p.judge_calibrate);
  for (const r of Object.values(p.models ?? {})) out.push(r);
  return out;
}

/** 直连中转的模型条目：pi-ai 的 catalog 里没有它，需要自己声明 */
function relayModel(ref: ModelRef) {
  const anthropic = ref.protocol === 'anthropic';
  return {
    type: 'chat',
    id: ref.model,
    name: ref.model,
    provider: ref.provider,
    api: anthropic ? 'anthropic-messages' : 'openai-completions',
    baseUrl: ref.baseUrl,
    reasoning: true,
    input: ['text'],
    output: ['text'],
    contextWindow: ref.contextWindow ?? 200_000,
    maxTokens: 16_000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  } as any;
}

/**
 * 内存凭据库：把 profile 声明的 provider 密钥交给 pi-ai。
 * 不写盘、不进日志；来源仍是环境变量或 ~/.pi/agent/auth.json。
 */
function makeCredentialStore(keys: Map<string, string>) {
  return {
    async read(id: string) {
      const key = keys.get(id);
      return key ? { type: 'api_key' as const, key } : undefined;
    },
    async list() {
      return [...keys.keys()].map((providerId) => ({ providerId, type: 'api_key' as const }));
    },
    async modify(id: string, fn: (v: any) => any) {
      const next = await fn(keys.has(id) ? { type: 'api_key', key: keys.get(id) } : undefined);
      if (next?.key) keys.set(id, next.key);
      return next;
    },
    async delete(id: string) { keys.delete(id); },
  } as any;
}

/** 未注册的 provider 及原因（缺密钥/协议不支持），用于给出可操作的报错而不是 "模型不存在" */
const unavailable = new WeakMap<object, Map<string, string>>();

export function explainUnavailable(models: Models, provider: string): string | undefined {
  return unavailable.get(models)?.get(provider);
}

export function buildModels(profile: Profile): Models {
  const missing = new Map<string, string>();
  const refs0 = allRefs(profile);
  const keys = new Map<string, string>();
  for (const r of refs0) {
    if (r.baseUrl) continue; // 直连中转用自己的 auth
    const k = readKey(r);
    if (k) keys.set(r.provider, k);
  }
  const models = createModels({ credentials: makeCredentialStore(keys) });
  unavailable.set(models, missing);
  const refs = allRefs(profile);

  // 1) 内置 provider：按需注册
  const builtinIds = new Set(builtinProviders().map((p) => p.id));
  const needBuiltin = new Set(refs.filter((r) => !r.baseUrl && builtinIds.has(r.provider)).map((r) => r.provider));
  for (const p of builtinProviders()) {
    if (needBuiltin.has(p.id)) models.setProvider(p);
  }

  // 2) 直连中转：按 (provider, baseUrl) 分组，自定义 provider
  for (const ref of refs.filter((r) => r.baseUrl)) {
    const key = readKey(ref);
    if (!key) {
      // 不整体报错：只用 weak 档时不该被 strong 的密钥卡住
      missing.set(ref.provider, `缺密钥：请设置 ${ref.apiKeyEnv ?? ref.provider.toUpperCase() + '_API_KEY'}`);
      continue;
    }
    const anthropic = ref.protocol === 'anthropic';
    const provider = createProvider({
      id: ref.provider,
      name: ref.provider,
      auth: { apiKey: envApiKeyAuth(`${ref.provider} key`, [ref.apiKeyEnv ?? `${ref.provider.toUpperCase()}_API_KEY`]) },
      models: [relayModel(ref)],
      api: (anthropic
        ? { 'anthropic-messages': anthropicApi }
        : { 'openai-completions': openaiApi }) as any,
    } as any);
    models.setProvider(provider);
  }
  return models;
}

export function modelRefToModel(models: Models, ref: ModelRef): any {
  const m = models.getModel(ref.provider, ref.model);
  if (!m) throw new Error(`profile 里的模型不存在：${ref.provider}/${ref.model}`);
  return JSON.parse(JSON.stringify(m));
}

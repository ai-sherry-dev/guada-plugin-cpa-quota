import type { Account, Level, QuotaError, QuotaRow } from './types';

/** 后端只产出结构化事实；所有文案、时间格式都在这里按语言落地。 */

export interface Lang {
  zh: boolean;
  t: (zh: string, en: string) => string;
}

export function langOf(locale: string | undefined | null): Lang {
  const zh = String(locale || navigator.language || 'zh').toLowerCase().startsWith('zh');
  return { zh, t: (a, b) => (zh ? a : b) };
}

const PLAN_LABELS: Record<string, string> = {
  free: 'Free',
  'free-tier': 'Free',
  plan_free: 'Free',
  basic: 'Basic',
  standard: 'Standard',
  team: 'Team',
  plan_pro: 'Pro',
  'g1-pro-tier': 'Pro',
  pro: 'Pro',
  plan_max: 'Max',
  max: 'Max',
  plan_team: 'Team',
  plus: 'Plus',
  prolite: 'ProLite',
  ultra: 'Ultra',
  'g1-ultra-tier': 'Ultra',
  'ultra-lite': 'Ultra Lite',
  'g1-ultra-lite-tier': 'Ultra Lite',
  paid: 'Paid',
  enterprise: 'Enterprise',
};

export const PROVIDER_LABELS: Record<string, string> = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  'gemini-cli': 'Gemini CLI',
  gemini: 'Gemini',
  claude: 'Claude',
  anthropic: 'Claude',
  kimi: 'Kimi',
  qwen: 'Qwen',
  glm: 'GLM',
  deepseek: 'DeepSeek',
  xai: 'xAI / Grok',
  grok: 'xAI / Grok',
  iflow: 'iFlow',
  vertex: 'Vertex',
  interactions: 'Interactions API',
  aistudio: 'AI Studio',
  'openai-compatibility': 'OpenAI-compatible',
  'openai-compatible': 'OpenAI-compatible',
  openai: 'OpenAI',
  'gemini-api': 'Gemini API',
  'opencode-go': 'OpenCode Go',
  copilot: 'GitHub Copilot',
  infistar: 'Infistar',
};

/** 后端 scope 限定词（英文规范）→ 中文。 */
const SCOPE_ZH: Record<string, string> = {
  'Code review': '代码审查',
  'OAuth apps': 'OAuth 应用',
  'Extra usage': '额外用量',
};

function normalizePlanToken(value: string): string {
  const raw = String(value || '').trim();
  if (raw === '') return '';
  const key = raw.toLowerCase().replace(/[\s_]+/g, '-');
  if (PLAN_LABELS[key] !== undefined) return key;
  if (/g1[- ]?ultra[- ]?lite|ultra[- ]?lite|ultralite/.test(key)) return 'ultra-lite';
  if (/g1[- ]?ultra|ultra/.test(key)) return 'ultra';
  if (/g1[- ]?pro|(^|[- ])pro($|[- ]|plan|tier)/.test(key)) return 'pro';
  if (/free[- ]?tier|(^|[- ])free($|[- ]|plan|tier)/.test(key)) return 'free';
  if (/plus/.test(key)) return 'plus';
  if (/max/.test(key)) return 'max';
  if (/team/.test(key)) return 'team';
  if (/enterprise/.test(key)) return 'enterprise';
  return '';
}

export function planLabel(value: string): string {
  const raw = String(value || '');
  const key = normalizePlanToken(raw) || raw.toLowerCase().replace(/[\s_]+/g, '-');
  return PLAN_LABELS[key] ?? raw;
}

export function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export function scopeLabel(scope: string, lang: Lang): string {
  if (!scope) return '';
  return lang.zh ? SCOPE_ZH[scope] ?? scope : scope;
}

/** 云端 Code Assist 即使在中文环境也返回英文桶名，这里映射成当前语言。 */
export function localizeLimitLabel(raw: string, type: string, lang: Lang): string {
  const value = String(raw || '').trim();
  const lower = value.toLowerCase();
  if (/five\s*[-_ ]?hour|5\s*[-_ ]?hour|5小时/.test(lower)) return defaultWindowLabel('5h', lang);
  if (/weekly|week|每周/.test(lower)) return defaultWindowLabel('7d', lang);
  if (/monthly|month|每月|月度/.test(lower)) return defaultWindowLabel('30d', lang);
  if (/daily|day|每日|每天/.test(lower)) return defaultWindowLabel('1d', lang);
  return value !== '' ? value : defaultWindowLabel(type, lang);
}

export function defaultWindowLabel(type: string, lang: Lang): string {
  const zh = lang.zh;
  if (type === '5h') return zh ? '5小时窗口' : '5-hour window';
  if (type === '7d') return zh ? '每周窗口' : 'Weekly window';
  if (type === '30d') return zh ? '每月窗口' : 'Monthly window';
  if (type === '1d') return zh ? '每日窗口' : 'Daily window';
  if (type === 'health') return zh ? '账户可用性' : 'Account health';
  return zh ? '额度' : 'Quota';
}

export function localizeGroupLabel(raw: string, lang: Lang): string {
  const value = String(raw || '');
  if (!lang.zh) return value;
  const lower = value.toLowerCase();
  if (lower.includes('gemini')) return 'Gemini 模型';
  if (lower.includes('claude') || lower.includes('gpt')) return 'Claude 和 GPT 模型';
  if (lower.includes('other')) return '其他模型';
  return value;
}

export function displayGroupDescription(raw: string, lang: Lang): string {
  const value = String(raw || '');
  const match = value.match(/^models within this group:\s*(.+)$/i);
  if (match && lang.zh) return `此分组包含：${match[1].trim()}`;
  return value;
}

/** 一行的完整窗口名：`scope · 窗口名`，模型专属行直接用模型名。 */
export function rowLabel(row: QuotaRow, lang: Lang): string {
  const base = localizeLimitLabel(row.label, row.windowType, lang);
  const scope = scopeLabel(row.scope, lang);
  return scope ? `${scope} · ${base}` : base;
}

/** 避免把 99.97% 显示成满格：边缘保留一位小数。 */
export function pctText(value: number | null): string {
  if (value === null || value === undefined) return '--';
  const rounded = Math.round(value);
  if (rounded === 100 && value < 100) return `${(Math.floor(value * 10) / 10).toFixed(1)}%`;
  if (rounded === 0 && value > 0) return `${(Math.ceil(value * 10) / 10).toFixed(1)}%`;
  return `${rounded}%`;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 相对重置时间的各分量；已过期/未知返回 null（调用方按「可用」处理）。 */
export function fmtResetRelative(resetAt: number | null, now = Date.now()): { days: number; hours: number; minutes: number } | null {
  if (resetAt === null || !Number.isFinite(resetAt)) return null;
  const delta = resetAt - now;
  if (delta <= 0) return null;
  const totalMinutes = Math.max(1, Math.ceil(delta / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return { days, hours, minutes };
}

export function resetText(row: QuotaRow, lang: Lang, now = Date.now()): string {
  if (row.resetAt === null) return '';
  if (row.resetAt <= now) return lang.zh ? '已重置' : 'reset';
  const rel = fmtResetRelative(row.resetAt, now);
  if (!rel) return '';
  if (lang.zh) {
    if (rel.days > 0) return `${rel.days}天${rel.hours}小时后刷新`;
    if (rel.hours > 0) return `${rel.hours}小时${rel.minutes}分钟后刷新`;
    return `${rel.minutes}分钟后刷新`;
  }
  if (rel.days > 0) return `refreshes in ${rel.days}d ${rel.hours}h`;
  if (rel.hours > 0) return `refreshes in ${rel.hours}h ${rel.minutes}m`;
  return `refreshes in ${rel.minutes}m`;
}

/** 进度条右侧的数值文案：百分比 + 重置时间。 */
export function windowRowText(row: QuotaRow, lang: Lang, now = Date.now()): string {
  const reset = resetText(row, lang, now);
  const suffix = reset && !/已重置|^reset$/.test(reset) ? ` · ${reset}` : '';
  if (row.windowType === 'health') return lang.zh ? `账户可用${suffix}` : `healthy${suffix}`;
  if (row.exhausted && row.remainingPercent === null) return (lang.zh ? '额度耗尽' : 'exhausted') + suffix;
  if (row.remainingPercent === null) return lang.zh ? '无数据' : 'no data';
  if (row.exhausted || row.remainingPercent <= 0) return (lang.zh ? '额度耗尽' : 'exhausted') + suffix;
  const head = row.remainingPercent >= 100 ? (lang.zh ? '额度可用' : 'quota available') : pctText(row.remainingPercent);
  return `${head}${suffix}`;
}

export function fmtTokensCompact(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

export function fmtAgo(ts: number, lang: Lang, now = Date.now()): string {
  if (!ts) return lang.zh ? '从未' : 'never';
  const minutes = Math.max(1, Math.round((now - ts) / 60000));
  if (minutes < 60) return lang.zh ? `${minutes} 分钟前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lang.zh ? `${hours} 小时前` : `${hours}h ago`;
  return lang.zh ? `${Math.floor(hours / 24)} 天前` : `${Math.floor(hours / 24)}d ago`;
}

export function fmtRefreshAge(lastRefreshedAt: number, lang: Lang, now = Date.now()): string {
  if (lastRefreshedAt <= 0) return lang.zh ? '等待首次刷新' : 'waiting for first refresh';
  const ageSeconds = Math.max(0, Math.floor((now - lastRefreshedAt) / 1000));
  if (ageSeconds < 5) return lang.zh ? '刚刚更新' : 'updated just now';
  if (ageSeconds < 60) return lang.zh ? `${ageSeconds} 秒前更新` : `updated ${ageSeconds}s ago`;
  return lang.zh ? `${Math.floor(ageSeconds / 60)} 分钟前更新` : `updated ${Math.floor(ageSeconds / 60)}m ago`;
}

export function fmtNextRefresh(nextRefreshAt: number, refreshing: boolean, lang: Lang, now = Date.now()): string {
  if (refreshing) return lang.zh ? '正在刷新…' : 'refreshing…';
  if (nextRefreshAt <= 0) return lang.zh ? '等待排程' : 'waiting for schedule';
  const seconds = Math.max(0, Math.ceil((nextRefreshAt - now) / 1000));
  if (seconds <= 0) return lang.zh ? '即将刷新' : 'refreshing soon';
  return `${lang.zh ? '下次刷新' : 'next'} ${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
}

/** 级别 → 颜色。走玻璃风格自有的 --g-* token（定义在 .gdcpa-root，随亮/暗切换）。 */
export const LEVEL_COLOR: Record<string, string> = {
  ok: 'var(--g-ok)',
  low: 'var(--g-warn)',
  exhausted: 'var(--g-bad)',
  error: 'var(--g-bad)',
  pending: 'var(--g-fg3)',
  nokey: 'var(--g-fg3)',
  none: 'var(--g-fg3)',
};

export function levelColor(level: Level | string): string {
  return LEVEL_COLOR[level] ?? LEVEL_COLOR.pending;
}

/** 进度条/数值的色调：耗尽 → bad，低于阈值 → low，其余 ok；无数据为空串。 */
export function rowTone(row: QuotaRow, lowPct: number): 'ok' | 'low' | 'bad' | '' {
  if (row.remainingPercent === null) return row.exhausted ? 'bad' : '';
  if (row.exhausted || row.remainingPercent <= 0) return 'bad';
  if (row.remainingPercent < lowPct) return 'low';
  return 'ok';
}

/** 行右侧的大号数值。 */
export function rowValueText(row: QuotaRow, lang: Lang): string {
  if (row.windowType === 'health') return lang.zh ? '可用' : 'OK';
  if (row.remainingPercent === null) return row.exhausted ? (lang.zh ? '耗尽' : 'empty') : '--';
  if (row.exhausted || row.remainingPercent <= 0) return '0%';
  return pctText(row.remainingPercent);
}

/** 账号紧迫度：0 耗尽 → 1 低额度 → 2 使用中且正常 → 3 正常闲置 → 4 禁用/不可用。排序与默认展开都按它。 */
export function accountUrgency(account: Account, lowPct: number): 0 | 1 | 2 | 3 | 4 {
  if (account.disabled || account.unavailable) return 4;
  const tones = (account.grouped ?? []).flatMap((g) => g.rows.map((r) => rowTone(r, lowPct)));
  if (tones.includes('bad')) return 0;
  if (tones.includes('low')) return 1;
  if (account.usage?.active) return 2;
  return 3;
}

/** 账号最紧迫的一行：剩余最少的有数据窗口；没有就取第一行。 */
export function worstRow(account: Account): QuotaRow | null {
  const rows = (account.grouped ?? []).flatMap((g) => g.rows);
  if (rows.length === 0) return null;
  const withData = rows.filter((r) => r.remainingPercent !== null);
  return withData.length > 0 ? withData.reduce((m, r) => ((r.remainingPercent ?? 100) < (m.remainingPercent ?? 100) ? r : m)) : rows[0];
}

export function overallHead(level: Level, remaining: number | null, lang: Lang): { text: string; percent: boolean } {
  if (remaining !== null && (level === 'ok' || level === 'low' || level === 'exhausted')) return { text: `${Math.round(remaining)}`, percent: true };
  switch (level) {
    case 'error':
      return { text: '!', percent: false };
    case 'exhausted':
      return { text: '0', percent: true };
    case 'low':
      // 有账号耗尽、其余账号额度未知：不给假数字
      return { text: lang.zh ? '额度偏低' : 'running low', percent: false };
    case 'nokey':
      return { text: lang.zh ? '待配置' : 'no key', percent: false };
    case 'none':
      return { text: lang.zh ? '无实例' : 'none', percent: false };
    default:
      return { text: lang.zh ? '加载中' : 'loading', percent: false };
  }
}

export function levelText(level: Level, remaining: number | null, lang: Lang): string {
  switch (level) {
    case 'ok':
      return remaining === null ? (lang.zh ? '可用' : 'available') : pctText(remaining);
    case 'low':
      return remaining === null ? (lang.zh ? '额度偏低' : 'low') : pctText(remaining);
    case 'exhausted':
      return lang.zh ? '已耗尽' : 'exhausted';
    case 'error':
      return lang.zh ? '出错' : 'error';
    case 'nokey':
      return lang.zh ? '未配置密钥' : 'no key';
    case 'none':
      return lang.zh ? '无实例' : 'no instance';
    default:
      return lang.zh ? '加载中' : 'loading';
  }
}

/** 后端错误码 → 文案；未知码退回原始 message。 */
export function errorText(error: QuotaError | null | undefined, lang: Lang): string {
  if (!error) return '';
  const status = Number(error.status) || 0;
  if (error.code === 'nokey') return lang.zh ? '未配置 management key' : 'management key not configured';
  if (error.code === 'timeout') return lang.zh ? '上游响应超时' : 'upstream timed out';
  if (error.code === 'network') return lang.zh ? '无法连接到该 CPA 实例' : 'cannot reach this CPA instance';
  if (error.code === 'upstream_empty') return lang.zh ? '上游返回空数据' : 'upstream returned an empty payload';
  if (error.code === 'missing_auth_index') return lang.zh ? '缺少 auth_index' : 'missing auth_index';
  if (error.code === 'missing_project_id') return lang.zh ? '缺少 project_id' : 'missing project_id';
  if (error.code === 'not_started') return lang.zh ? '插件尚未启动' : 'plugin not started';
  if (error.code === 'invalid_args') return lang.zh ? '参数无效' : 'invalid arguments';
  if (error.code === 'http' || error.code === 'upstream') {
    if (status === 401) return lang.zh ? '管理密钥无效' : 'invalid management key';
    if (status === 403) return lang.zh ? 'IP 被 CPA 临时封禁，请稍候或重启 CPA' : 'IP temporarily banned by CPA';
    if (status === 429) return lang.zh ? '请求过于频繁' : 'too many requests';
    return String(error.message || '').replace(/^upstream\s+/i, '') || `HTTP ${status}`;
  }
  return String(error.message || error.code);
}

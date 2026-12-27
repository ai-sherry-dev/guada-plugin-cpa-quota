/** 与后端 lib/service.js `state()` 的输出形状对齐（不含任何密钥）。 */

export type Level = 'none' | 'pending' | 'nokey' | 'ok' | 'low' | 'exhausted' | 'error';

export interface QuotaError {
  code: string;
  message: string;
  status?: number;
}

export interface QuotaRow {
  id: string;
  /** 上游给的窗口名（可能为空，前端按 windowType 兜底） */
  label: string;
  /** 同一账号下多组限额的限定词（如 "Code review"、"Opus"） */
  scope: string;
  modelId: string | null;
  modelIds?: string[];
  prefixes?: string[];
  groupId: string | null;
  groupLabel: string;
  groupDescription: string;
  windowType: string;
  usedPercent: number | null;
  remainingPercent: number | null;
  /** 重置时间 epoch ms；null 表示未知 */
  resetAt: number | null;
  exhausted: boolean;
}

export interface AccountUsage {
  active: boolean;
  lastTs: number;
  count: number;
  tokens: number;
}

/** 后端已按额度组归类并排序的窗口行（无模型过滤）。 */
export interface RowGroup {
  id: string;
  label: string;
  description: string;
  rows: QuotaRow[];
}

export interface Account {
  name: string;
  provider: string;
  authIndex: string;
  status: string;
  statusMessage: string;
  disabled: boolean;
  unavailable: boolean;
  recent: { h5: number; d7: number } | null;
  plan: string;
  windows: QuotaRow[];
  grouped: RowGroup[];
  error: QuotaError | null;
  hasModelList: boolean;
  usage: AccountUsage;
}

export interface InstanceQuota {
  state: 'ok' | 'error' | 'nokey';
  error: QuotaError | null;
  fetchedAt: number;
  usageStatsEnabled: boolean | null;
  stale: boolean;
  accounts: Account[];
}

export interface InstanceState {
  key: string;
  baseURL: string;
  hasKey: boolean;
  manual: boolean;
  provider: { id: string; name: string } | null;
  verdict: 'cpa' | 'no' | 'unknown' | 'unreachable' | null;
  /** level.remaining = 还能用多少（已剔除耗尽账号）；blocked = 被耗尽窗口卡住的账号数 */
  level: { level: Level; remaining: number | null; blocked?: number };
  usage: { count24h: number };
  quota: InstanceQuota | null;
}

export interface ProviderVerdict {
  id: string;
  name: string;
  baseURL: string;
  verdict: 'cpa' | 'no' | 'unknown' | 'unreachable' | null;
}

/** 被用户隐藏的自动发现实例（设置页提供「恢复显示」）。 */
export interface IgnoredInstance {
  key: string;
  baseURL: string;
  provider: { id: string; name: string } | null;
}

export interface PluginState {
  now: number;
  settings: { refreshMinutes: number; usageWindowMinutes: number; lowPct: number };
  instances: InstanceState[];
  ignored: IgnoredInstance[];
  overall: { level: Level; remaining: number | null; accounts: number; attention: number; blocked?: number };
  providers: ProviderVerdict[];
  refreshing: boolean;
  probing: boolean;
  lastRefreshedAt: number;
  nextRefreshAt: number;
}

export interface PluginHost {
  call?: (pluginId: string, method: string, args?: unknown) => Promise<any>;
  url?: (pluginId: string, path: string) => string;
  /** 跳到设置页里本插件的 tab（宿主桥 v3+；旧宿主没有，调用方需回退）。 */
  openSettings?: (pluginId: string) => void;
  registerTitlebarAction?: (pluginId: string, handler: () => void) => (() => void) | void;
}

/** 宿主 GET /providers 返回的供应商条目（只取用得到的字段）。 */
export interface HostProvider {
  id: string;
  name: string;
  apiUrl?: string;
  apiBase?: string;
  baseUrl?: string;
  protocol?: string;
  isActive?: boolean;
}

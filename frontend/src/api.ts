import type { HostProvider, PluginHost, PluginState } from './types';

export interface PluginApi {
  call: <T = any>(method: string, args?: unknown) => Promise<T>;
  getState: () => Promise<PluginState>;
  discover: (providers: HostProvider[], force?: boolean) => Promise<PluginState>;
  saveInstance: (args: { baseURL: string; managementKey?: string; remove?: boolean; unignore?: boolean }) => Promise<PluginState>;
  removeInstance: (baseURL: string) => Promise<PluginState>;
  unignoreInstance: (baseURL: string) => Promise<PluginState>;
  updateSettings: (patch: Partial<PluginState['settings']>) => Promise<PluginState>;
  refresh: () => Promise<PluginState>;
  enableUsageStats: (key: string) => Promise<PluginState>;
  /** 读取宿主的模型供应商列表（自动发现 CPA 实例的数据源）；读取失败返回 null，调用方应跳过本轮发现。 */
  loadHostProviders: () => Promise<HostProvider[] | null>;
}

/** 后端错误经 RPC 传回来通常是 `{ code, message }` 或带 `code` 的 Error。 */
export function errorCode(error: unknown): string {
  const anyErr = error as any;
  return String(anyErr?.code ?? anyErr?.data?.code ?? anyErr?.body?.code ?? '');
}

export function errorMessage(error: unknown): string {
  const anyErr = error as any;
  return String(anyErr?.message ?? anyErr?.data?.message ?? anyErr ?? '');
}

export function createApi(pluginId: string, host: PluginHost | null): PluginApi {
  const shared = (window as any).__GuaDaShared__;
  const call = <T>(method: string, args?: unknown): Promise<T> => {
    if (host && typeof host.call === 'function') return host.call(pluginId, method, args) as Promise<T>;
    const base = shared?.pluginApi;
    if (!base) return Promise.reject(new Error('cpa-quota: host plugin API unavailable'));
    return base.call(pluginId, method, args) as Promise<T>;
  };
  return {
    call,
    getState: () => call<PluginState>('get_state'),
    discover: (providers, force = false) => call<PluginState>('discover', { providers, force }),
    saveInstance: (args) => call<PluginState>('save_instance', args),
    removeInstance: (baseURL) => call<PluginState>('save_instance', { baseURL, remove: true }),
    unignoreInstance: (baseURL) => call<PluginState>('save_instance', { baseURL, unignore: true }),
    updateSettings: (patch) => call<PluginState>('update_settings', patch),
    refresh: () => call<PluginState>('refresh'),
    enableUsageStats: (key) => call<PluginState>('enable_usage_stats', { key }),
    /** 读取宿主的模型供应商列表（自动发现 CPA 实例的数据源）。 */
    loadHostProviders: async () => {
      const base = shared?.pluginApi;
      if (!base) return null;
      let payload: any;
      try {
        if (typeof base._request === 'function') {
          // 走宿主 axios：HttpOnly 会话 cookie + X-Client-Id 都由宿主拦截器补齐
          payload = await base._request('/providers');
        } else {
          // 兜底：同源 cookie 直连
          const baseURL = String(base.baseURL || '/api/v1').replace(/\/$/, '');
          const response = await fetch(`${baseURL}/providers`, { credentials: 'include' });
          if (!response.ok) return null;
          payload = await response.json();
        }
      } catch {
        return null;
      }
      // 宿主当前返回 { items, size }；兼容数组与 { providers } 两种历史形状
      const list = [payload, payload?.items, payload?.providers].find((v) => Array.isArray(v));
      if (!list) return null;
      return list.filter((p: any) => p && typeof p === 'object').map((p: any) => ({ id: p.id, name: p.name, apiUrl: p.apiUrl, apiBase: p.apiBase, baseUrl: p.baseUrl, protocol: p.protocol, isActive: p.isActive }));
    },
  };
}

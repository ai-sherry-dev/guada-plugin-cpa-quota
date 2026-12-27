<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { createApi, errorMessage } from './api';
import { fmtAgo, fmtNextRefresh, langOf, levelColor, type Lang } from './format';
import { useHostTheme } from './theme';
import type { IgnoredInstance, PluginState } from './types';

/**
 * 设置页（宿主 `settings` slot）：全宽的实例与参数管理。
 * 悬浮窗只负责监控；填密钥、移除实例、自动发现、阈值都在这里。
 * 密钥只上行不回显：已保存的实例只显示「已配置」，输入框留空提交 = 保留原密钥。
 */
const props = withDefaults(defineProps<{ pluginId?: string; sessionId?: string | null; host?: any }>(), { pluginId: 'cpa-quota' });

const api = createApi(props.pluginId, props.host || null);
const shared = (window as any).__GuaDaShared__;
const locale = ref<string>(shared?.runtime?.locale ?? '');
watch(
  () => shared?.runtime?.locale,
  (v) => {
    locale.value = v ?? '';
  },
);
const lang = computed<Lang>(() => langOf(locale.value));
const { isDark } = useHostTheme();

const state = ref<PluginState | null>(null);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const now = ref(Date.now());
let noticeTimer = 0;

function flash(text: string) {
  notice.value = text;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    notice.value = '';
  }, 2500);
}

function applyState(next: PluginState) {
  // 轮询不能覆盖用户正在编辑、尚未保存的阈值：有未保存改动时只更新快照，不动表单
  const unsaved = dirty.value;
  state.value = next;
  now.value = Date.now();
  if (!unsaved) Object.assign(form, next.settings);
  error.value = '';
}

/** 执行一个 RPC 动作；成功返回 true 并显示 done 提示，失败把错误留在页面上。 */
async function run(fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  busy.value = true;
  try {
    await fn();
    if (done) flash(done);
    return true;
  } catch (e) {
    error.value = errorMessage(e) || String(e);
    return false;
  } finally {
    busy.value = false;
  }
}

async function loadState() {
  try {
    applyState(await api.getState());
  } catch (e) {
    error.value = errorMessage(e) || String(e);
  }
}

/** 读不到宿主供应商列表就跳过——后端 discover 是整表替换语义。 */
async function discoverFromHost(force = false) {
  const providers = await api.loadHostProviders();
  if (providers === null) return;
  applyState(await api.discover(providers, force));
}

// ── 阈值 ──
const form = reactive({ refreshMinutes: 10, usageWindowMinutes: 1440, lowPct: 60 });
const dirty = computed(() => {
  const s = state.value?.settings;
  return !!s && (Number(form.refreshMinutes) !== s.refreshMinutes || Number(form.usageWindowMinutes) !== s.usageWindowMinutes || Number(form.lowPct) !== s.lowPct);
});

/** 保存成功后把表单对齐到服务端实际生效（可能被夹取过）的值。 */
async function saveSettings() {
  const ok = await run(async () => applyState(await api.updateSettings({ refreshMinutes: Number(form.refreshMinutes), usageWindowMinutes: Number(form.usageWindowMinutes), lowPct: Number(form.lowPct) })), lang.value.t('设置已保存', 'Settings saved'));
  if (ok && state.value) Object.assign(form, state.value.settings);
}

// ── 实例 ──
const keys = reactive<Record<string, string>>({});
const confirmKey = ref('');
const addUrl = ref('');
const addKey = ref('');

function submitKey(baseURL: string, key: string) {
  const value = (keys[key] ?? '').trim();
  if (!value) return;
  // 成功后才清空输入框；失败时保留，方便用户改一改重试
  void run(async () => applyState(await api.saveInstance({ baseURL, managementKey: value })), lang.value.t('密钥已保存，正在刷新额度', 'Key saved; refreshing quota')).then((ok) => {
    if (ok) keys[key] = '';
  });
}

function removeInstance(baseURL: string, key: string) {
  if (confirmKey.value !== key) {
    confirmKey.value = key;
    return;
  }
  confirmKey.value = '';
  void run(async () => applyState(await api.removeInstance(baseURL)), lang.value.t('实例已移除', 'Instance removed'));
}

function submitAdd() {
  const url = addUrl.value.trim();
  if (!url) return;
  const key = addKey.value.trim();
  addUrl.value = '';
  addKey.value = '';
  void run(async () => applyState(await api.saveInstance({ baseURL: url, managementKey: key })), lang.value.t('实例已添加', 'Instance added'));
}

function restoreIgnored(item: IgnoredInstance) {
  void run(async () => applyState(await api.unignoreInstance(item.baseURL)), lang.value.t('已恢复显示', 'Restored'));
}

function hostOf(raw: string): string {
  const s = String(raw || '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = s.indexOf('/');
  return slash === -1 ? s : s.slice(0, slash);
}

function instanceBadge(inst: PluginState['instances'][number]): { tone: string; text: string } {
  const zh = lang.value.zh;
  const q = inst.quota;
  if (q?.state === 'ok') return { tone: 'ok', text: zh ? `可用 · ${q.accounts.length} 个账号` : `ok · ${q.accounts.length} account(s)` };
  if (q?.state === 'error') {
    if (q.error?.status === 401) return { tone: 'bad', text: zh ? '管理密钥无效' : 'invalid management key' };
    if (q.error?.status === 403) return { tone: 'bad', text: zh ? 'IP 遭 CPA 临时封禁' : 'IP temporarily rate-limited by CPA' };
    return { tone: 'bad', text: zh ? '刷新出错' : 'refresh error' };
  }
  if (!inst.hasKey) return { tone: '', text: zh ? '未配置密钥' : 'key not set' };
  return { tone: '', text: zh ? '加载中' : 'loading' };
}

function verdictText(verdict: string | null): string {
  const zh = lang.value.zh;
  if (verdict === 'cpa') return 'CliProxyAPI';
  if (verdict === 'no') return zh ? '非 CPA' : 'not CPA';
  if (verdict === 'unreachable') return zh ? '无法连接' : 'unreachable';
  if (verdict === 'unknown') return zh ? '未识别' : 'unknown';
  return zh ? '待检测' : 'pending';
}

const instances = computed(() => state.value?.instances ?? []);
const ignored = computed(() => state.value?.ignored ?? []);
const providers = computed(() => state.value?.providers ?? []);
const overall = computed(() => state.value?.overall ?? { level: 'none' as const, remaining: null, accounts: 0, attention: 0 });

let pollTimer = 0;
let tickTimer = 0;
onMounted(() => {
  void loadState();
  void discoverFromHost(false).catch(() => {});
  pollTimer = window.setInterval(() => void loadState(), 30_000);
  tickTimer = window.setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onUnmounted(() => {
  window.clearInterval(pollTimer);
  window.clearInterval(tickTimer);
  window.clearTimeout(noticeTimer);
});
</script>

<template>
  <div class="gdcpa-page" :class="{ 'is-dark': isDark }">
    <header class="gdcpa-page-hd">
      <div class="gdcpa-page-title">
        <h2>{{ lang.t('CPA 额度监控', 'CPA quota monitor') }}</h2>
        <p>{{ lang.t('监控 CliProxyAPI 各账号的剩余额度。右下角悬浮球常驻显示最紧迫窗口的剩余比例；实例、密钥与自动发现在这里管理。', 'Monitors remaining quota across CliProxyAPI accounts. The floating ball shows the tightest window; manage instances, keys and discovery here.') }}</p>
      </div>
      <div class="gdcpa-page-kpis">
        <div class="gdcpa-kpi" :title="lang.t('已剔除被耗尽窗口卡住的账号；耗尽账号数见右侧面板', 'Accounts blocked by an exhausted window are excluded')">
          <span class="gdcpa-kpi-v" :style="{ color: levelColor(overall.level) }">{{ overall.remaining === null ? '–' : `${Math.round(overall.remaining)}%` }}</span>
          <span class="gdcpa-kpi-l">{{ lang.t('剩余（可用账号）', 'remaining (usable)') }}{{ overall.blocked ? ` · ${lang.t(`${overall.blocked} 耗尽`, `${overall.blocked} exhausted`)}` : '' }}</span>
        </div>
        <div class="gdcpa-kpi"><span class="gdcpa-kpi-v">{{ overall.accounts }}</span><span class="gdcpa-kpi-l">{{ lang.t('账号', 'accounts') }}</span></div>
        <div class="gdcpa-kpi"><span class="gdcpa-kpi-v">{{ instances.filter((i) => i.hasKey).length }}</span><span class="gdcpa-kpi-l">{{ lang.t('监控中实例', 'instances') }}</span></div>
        <div class="gdcpa-kpi"><span class="gdcpa-kpi-v small">{{ state ? fmtAgo(state.lastRefreshedAt, lang, now) : '–' }}</span><span class="gdcpa-kpi-l">{{ lang.t('上次刷新', 'last refresh') }}</span></div>
      </div>
    </header>

    <div v-if="error" class="gdcpa-alert bad">{{ error }}</div>
    <div v-else-if="notice" class="gdcpa-alert ok">{{ notice }}</div>

    <!-- 阈值 -->
    <section class="gdcpa-card">
      <div class="gdcpa-card-hd">
        <h3>{{ lang.t('刷新与阈值', 'Refresh & thresholds') }}</h3>
        <span class="gdcpa-card-sub">{{ state ? fmtNextRefresh(state.nextRefreshAt, !!state.refreshing, lang, now) : lang.t('等待排程', 'waiting for schedule') }}</span>
      </div>
      <div class="gdcpa-form-grid">
        <label class="gdcpa-field">
          <span>{{ lang.t('刷新间隔（分钟）', 'Refresh interval (minutes)') }}</span>
          <input v-model.number="form.refreshMinutes" type="number" min="1" max="1440" />
          <small>{{ lang.t('1–1440，默认 10。每个实例按这个周期重新拉取全部账号的额度。', '1–1440, default 10. Every instance re-fetches all accounts on this cycle.') }}</small>
        </label>
        <label class="gdcpa-field">
          <span>{{ lang.t('「使用中」窗口（分钟）', '"In use" window (minutes)') }}</span>
          <input v-model.number="form.usageWindowMinutes" type="number" min="5" max="10080" />
          <small>{{ lang.t('5–10080，默认 1440（24 小时）。账本里这个时间窗内服务过请求的账号标为「使用中」，悬浮球优先反映它们。', '5–10080, default 1440 (24h). Accounts that served requests within this window are "in use"; the ball reflects them first.') }}</small>
        </label>
        <label class="gdcpa-field">
          <span>{{ lang.t('低额度阈值（%）', 'Low-quota threshold (%)') }}</span>
          <input v-model.number="form.lowPct" type="number" min="1" max="80" />
          <small>{{ lang.t('1–80，默认 60。剩余 ≥ 阈值为绿，低于阈值变黄；耗尽或出错变红。', '1–80, default 60. Remaining at or above this stays green; below turns yellow; exhausted or errors turn red.') }}</small>
        </label>
      </div>
      <div class="gdcpa-card-ft">
        <button type="button" class="gdcpa-btn primary" :disabled="!dirty || busy" @click="saveSettings">{{ lang.t('保存设置', 'Save settings') }}</button>
        <button type="button" class="gdcpa-btn" :disabled="busy || !!state?.refreshing" @click="run(async () => applyState(await api.refresh()), lang.t('已刷新', 'Refreshed'))">{{ state?.refreshing ? lang.t('刷新中…', 'Refreshing…') : lang.t('立即刷新额度', 'Refresh quota now') }}</button>
      </div>
    </section>

    <!-- 实例 -->
    <section class="gdcpa-card">
      <div class="gdcpa-card-hd">
        <h3>{{ lang.t('实例', 'Instances') }}</h3>
        <span class="gdcpa-card-sub">{{ lang.t('指向 CliProxyAPI 的宿主供应商会被自动识别；也可以手动添加。management key 只保存在后端数据目录，不会回传到页面。', 'Host providers pointing at a CliProxyAPI are detected automatically; you can also add one manually. Management keys stay in the backend data directory and are never sent back to the page.') }}</span>
      </div>

      <div v-if="instances.length === 0" class="gdcpa-blank">{{ lang.t('还没有实例。在下方手动添加，或在宿主「模型供应商」里启用一个指向 CPA 的条目。', 'No instances yet. Add one below, or enable a host provider that points at a CPA.') }}</div>

      <div v-for="inst in instances" :key="inst.key" class="gdcpa-inst">
        <div class="gdcpa-inst-hd">
          <span class="gdcpa-inst-url" :title="inst.baseURL">{{ hostOf(inst.baseURL) }}</span>
          <span class="gdcpa-chip">{{ inst.manual ? lang.t('手动添加', 'manual') : lang.t('自动发现', 'discovered') }}</span>
          <span v-if="inst.provider?.name || inst.provider?.id" class="gdcpa-chip" :title="lang.t('来自宿主供应商', 'from host provider')">{{ inst.provider.name || inst.provider.id }}</span>
          <span class="gdcpa-chip" :class="instanceBadge(inst).tone">{{ instanceBadge(inst).text }}</span>
          <span v-if="inst.quota?.state === 'ok'" class="gdcpa-inst-meta">{{ lang.t(`近24h ${inst.usage.count24h} 次请求`, `${inst.usage.count24h} requests / 24h`) }}</span>
        </div>
        <div v-if="inst.quota?.state === 'error'" class="gdcpa-inline bad">{{ inst.quota.error?.message }}<span v-if="inst.quota.stale"> · {{ lang.t('以下为上次成功数据', 'showing last good data') }}</span></div>
        <div class="gdcpa-inst-row">
          <input v-model="keys[inst.key]" type="password" autocomplete="off" :placeholder="inst.hasKey ? lang.t('••••••••（已配置；留空则保留）', '•••••••• (saved; leave blank to keep)') : lang.t('management key', 'management key')" @keydown.enter.prevent="submitKey(inst.baseURL, inst.key)" />
          <button type="button" class="gdcpa-btn" :disabled="busy || !(keys[inst.key] || '').trim()" @click="submitKey(inst.baseURL, inst.key)">{{ inst.hasKey ? lang.t('更新密钥', 'Update key') : lang.t('保存密钥', 'Save key') }}</button>
          <button v-if="inst.quota?.usageStatsEnabled === false && inst.hasKey" type="button" class="gdcpa-btn" :disabled="busy" @click="run(async () => applyState(await api.enableUsageStats(inst.key)), lang.t('已开启用量统计', 'Usage statistics enabled'))">{{ lang.t('开启用量统计', 'Enable usage stats') }}</button>
          <button type="button" class="gdcpa-btn danger" :disabled="busy" @click="removeInstance(inst.baseURL, inst.key)">{{ confirmKey === inst.key ? lang.t('确认移除？', 'Confirm removal?') : lang.t('移除实例', 'Remove instance') }}</button>
        </div>
        <div v-if="confirmKey === inst.key" class="gdcpa-hint">{{ inst.manual && !inst.provider ? lang.t('将删除该实例及其密钥、账本。', 'This deletes the instance, its key and ledger.') : lang.t('将删除密钥并隐藏该实例；它仍会被自动发现，可在下方「已隐藏」里恢复。', 'The key is deleted and the instance hidden; it will still be discovered and can be restored under "Hidden".') }}</div>
      </div>

      <div class="gdcpa-inst new">
        <div class="gdcpa-inst-hd"><span class="gdcpa-inst-url">{{ lang.t('手动添加实例', 'Add instance manually') }}</span></div>
        <div class="gdcpa-inst-row">
          <input v-model="addUrl" type="text" :placeholder="lang.t('baseURL，如 http://127.0.0.1:8317/v1', 'baseURL, e.g. http://127.0.0.1:8317/v1')" @keydown.enter.prevent="submitAdd" />
          <input v-model="addKey" type="password" autocomplete="off" :placeholder="lang.t('management key（可选，稍后也能填）', 'management key (optional)')" @keydown.enter.prevent="submitAdd" />
          <button type="button" class="gdcpa-btn primary" :disabled="busy || !addUrl.trim()" @click="submitAdd">{{ lang.t('添加', 'Add') }}</button>
        </div>
      </div>
    </section>

    <!-- 自动发现 -->
    <section class="gdcpa-card">
      <div class="gdcpa-card-hd">
        <h3>{{ lang.t('自动发现', 'Auto-discovery') }}</h3>
        <span class="gdcpa-card-sub">{{ lang.t('对宿主每个启用的模型供应商探测管理 API 指纹：根路径带 CPA 签名头或管理路由返回 401 → CliProxyAPI；管理路由 404 → 非 CPA；其它含糊响应 → 未识别。', 'Probes every enabled host provider for the management API fingerprint: CPA signature headers or 401 on the management route → CliProxyAPI; 404 → not CPA; anything ambiguous → unknown.') }}</span>
      </div>
      <div class="gdcpa-prov-list">
        <div v-if="providers.length === 0" class="gdcpa-blank small">{{ lang.t('宿主没有可探测的供应商。', 'No host providers to probe.') }}</div>
        <div v-for="p in providers" :key="p.id || p.baseURL" class="gdcpa-prov">
          <span class="gdcpa-prov-name" :title="p.baseURL">{{ p.name || p.id || hostOf(p.baseURL) }}</span>
          <span class="gdcpa-prov-url">{{ hostOf(p.baseURL) }}</span>
          <span class="gdcpa-chip" :class="p.verdict === 'cpa' ? 'ok' : p.verdict === 'unreachable' ? 'bad' : p.verdict === 'unknown' ? 'warn' : ''">{{ verdictText(p.verdict) }}</span>
        </div>
      </div>
      <div v-if="ignored.length" class="gdcpa-ignored">
        <div class="gdcpa-ignored-title">{{ lang.t('已隐藏的实例', 'Hidden instances') }}</div>
        <div v-for="item in ignored" :key="item.key" class="gdcpa-prov">
          <span class="gdcpa-prov-name" :title="item.baseURL">{{ hostOf(item.baseURL) }}</span>
          <span class="gdcpa-prov-url">{{ item.provider?.name || item.provider?.id || lang.t('自动发现', 'discovered') }}</span>
          <button type="button" class="gdcpa-btn small" :disabled="busy" @click="restoreIgnored(item)">{{ lang.t('恢复显示', 'Restore') }}</button>
        </div>
      </div>
      <div class="gdcpa-card-ft">
        <button type="button" class="gdcpa-btn" :disabled="busy || !!state?.probing" @click="run(() => discoverFromHost(true))">{{ state?.probing ? lang.t('探测中…', 'Probing…') : lang.t('立即重新探测', 'Re-probe now') }}</button>
      </div>
    </section>

    <section class="gdcpa-card legend">
      {{ lang.t('颜色：绿 ≥ 阈值剩余，黄 < 阈值，红 已耗尽 / 出错，灰 加载中 / 未配置密钥。确认结论缓存 1 小时，「未识别 / 无法连接」2 分钟后自动重试。', 'Colors: green ≥ threshold remaining, yellow below, red exhausted / error, gray loading / no key. Confirmed verdicts are cached for an hour; "unknown" / "unreachable" retry after 2 minutes.') }}
    </section>
  </div>
</template>

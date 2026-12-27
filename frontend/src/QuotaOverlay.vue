<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { createApi, errorMessage } from './api';
import { accountUrgency, fmtNextRefresh, fmtRefreshAge, langOf, levelColor, overallHead } from './format';
import { useHostTheme } from './theme';
import type { Account, PluginState } from './types';
import QuotaBall from './components/QuotaBall.vue';
import AccountCard from './components/AccountCard.vue';

/** 设置页组件名：注册 settings slot 时用的同一个标识，旧宿主回退导航时要拼进 tab 路径 */
const SETTINGS_COMPONENT = 'QuotaSettings';

/**
 * CPA 额度悬浮窗（玻璃风格）：右下角常驻一个圆环小球（跨实例保守剩余额度），点击展开面板查看
 * 每个实例 → 每个账号 → 每个额度窗口。只负责监控；实例、密钥、阈值都在宿主设置页
 * （`settings` slot → QuotaSettings）里管理，齿轮一键跳过去。
 * 后端按自己的时钟刷新，这里只每 30 秒拉一次快照 + 每秒重绘相对时间。
 */
const props = withDefaults(defineProps<{ pluginId?: string; sessionId?: string | null; host?: any }>(), { pluginId: 'cpa-quota' });

const PLUGIN_ID = props.pluginId;
const UI_KEY = 'gdcpa:ui:v1';
const POLL_MS = 30_000;
const BALL_SIZE = 46;
const PANEL_W = 360;

const api = createApi(PLUGIN_ID, props.host || null);
const shared = (window as any).__GuaDaShared__;
const locale = ref<string>(shared?.runtime?.locale ?? '');
watch(
  () => shared?.runtime?.locale,
  (v) => {
    locale.value = v ?? '';
  },
);
const lang = computed(() => langOf(locale.value));
const hasTitlebarIcon = !!(props.host && typeof props.host.registerTitlebarAction === 'function');
const { isDark } = useHostTheme();

// ── 持久化的 UI 状态（小球/面板位置、展开） ──
interface UiState {
  bx: number;
  by: number;
  px: number;
  py: number;
  open: boolean;
}
function loadUi(): UiState {
  const fallback: UiState = { bx: window.innerWidth - BALL_SIZE - 20, by: window.innerHeight - BALL_SIZE - 64, px: 0, py: 0, open: false };
  try {
    const raw = window.localStorage.getItem(UI_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}
const ui = reactive<UiState>(loadUi());
let saveTimer = 0;
function saveUiSoon() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveUiNow(), 300);
}
function saveUiNow() {
  window.clearTimeout(saveTimer);
  try {
    window.localStorage.setItem(UI_KEY, JSON.stringify(ui));
  } catch {
    /* storage full / disabled */
  }
}

// ── 数据 ──
const state = ref<PluginState | null>(null);
const refreshing = ref(false);
const loadError = ref('');
const now = ref(Date.now());

const overall = computed(() => state.value?.overall ?? { level: 'none' as const, remaining: null, accounts: 0, attention: 0, blocked: 0 });
/** 被耗尽窗口卡住的账号数：头部/悬浮球用红色提示它们，但剩余比例只按还能用的账号算 */
const blocked = computed(() => Number(overall.value.blocked) || 0);
const blockedText = computed(() => (blocked.value > 0 ? lang.value.t(`${blocked.value} 个账号耗尽`, `${blocked.value} exhausted`) : ''));
const overallColor = computed(() => levelColor(overall.value.level));
const head = computed(() => overallHead(overall.value.level, overall.value.remaining, lang.value));
const instances = computed(() => state.value?.instances ?? []);
const settings = computed(() => state.value?.settings ?? { refreshMinutes: 10, usageWindowMinutes: 1440, lowPct: 60 });

const ballTitle = computed(() => {
  const o = overall.value;
  const body = instances.value.length === 0 ? lang.value.t('尚未发现 CliProxyAPI 实例', 'No CliProxyAPI instance yet') : `${head.value.text}${head.value.percent ? '%' : ''} · ${o.accounts} ${lang.value.t('个账号', 'accounts')}${blockedText.value ? ` · ${blockedText.value}` : ''}`;
  return `${lang.value.t('CPA 额度', 'CPA quota')}\n${body}`;
});

function applyState(next: PluginState) {
  state.value = next;
  now.value = Date.now();
  loadError.value = '';
}

async function loadState() {
  try {
    applyState(await api.getState());
  } catch (error) {
    loadError.value = errorMessage(error) || String(error);
  }
}

/** 从宿主供应商列表自动发现 CPA 实例；后端带指纹缓存，重复调用很便宜。
 *  读不到列表时跳过——后端的 discover 是「整表替换」语义，传空数组会把已发现的实例清掉。 */
async function discoverFromHost(force = false) {
  const providers = await api.loadHostProviders();
  if (providers === null) return;
  applyState(await api.discover(providers, force));
}

async function refreshNow() {
  refreshing.value = true;
  try {
    applyState(await api.refresh());
  } catch (error) {
    loadError.value = errorMessage(error) || String(error);
  } finally {
    refreshing.value = false;
  }
}

// ── 跳转到宿主设置页里的本插件 tab ──
const instance = getCurrentInstance();
/**
 * 优先走宿主桥 `host.openSettings(pluginId)`（由宿主负责 tab 路径格式）；
 * 没有这个方法的旧宿主回退到组件实例上的 `$router`，按 `plugin:<id>:<component>` 拼 tab。
 */
function openSettings(): boolean {
  togglePanel(false);
  if (typeof props.host?.openSettings === 'function') {
    try {
      props.host.openSettings(PLUGIN_ID);
      return true;
    } catch {
      /* 落到下面的回退 */
    }
  }
  const router = (instance?.appContext?.config?.globalProperties as Record<string, any> | undefined)?.$router;
  if (router?.push) {
    void router.push({ name: 'SystemSettings', params: { tab: `plugin:${PLUGIN_ID}:${SETTINGS_COMPONENT}` } });
    return true;
  }
  loadError.value = lang.value.t('当前宿主不支持跳转，请手动打开：设置 → 插件 → CPA 额度监控', 'Open Settings → Plugins → CPA quota monitor manually');
  return false;
}

// ── 面板 / 小球几何 ──
const panelEl = ref<HTMLElement | null>(null);
const rootZ = ref<number | undefined>(undefined);
const viewportW = ref(window.innerWidth);
const viewportH = ref(window.innerHeight);
/** 窄屏时面板不超出视口 */
const panelW = computed(() => Math.max(200, Math.min(PANEL_W, viewportW.value - 16)));

function clampBall() {
  ui.bx = Math.max(8, Math.min(ui.bx, viewportW.value - BALL_SIZE - 8));
  ui.by = Math.max(8, Math.min(ui.by, viewportH.value - BALL_SIZE - 8));
}
function clampPanel() {
  const w = panelW.value;
  const h = panelEl.value?.offsetHeight ?? 400;
  const maxH = viewportH.value - 16;
  ui.px = Math.max(8, Math.min(ui.px, viewportW.value - w - 8));
  ui.py = Math.max(8, Math.min(ui.py, viewportH.value - Math.min(h, maxH) - 8));
  // 面板不能压住小球：横向有交叠且纵向盖到小球时，整体上移到小球之上（放得下才移）
  const overlapsX = ui.px < ui.bx + BALL_SIZE && ui.px + w > ui.bx;
  if (overlapsX && ui.py + h > ui.by - 8 && ui.by - 8 - h >= 8) ui.py = ui.by - 8 - h;
}
/** 默认贴着小球左侧展开；放不下就放右边；再放不下（窄屏）就放小球正上方。 */
function placePanelNearBall() {
  const w = panelW.value;
  const left = ui.bx - w - 10;
  const right = ui.bx + BALL_SIZE + 10;
  if (left >= 8) ui.px = left;
  else if (right + w <= viewportW.value - 8) ui.px = right;
  else ui.px = Math.max(8, Math.min(ui.bx + BALL_SIZE / 2 - w / 2, viewportW.value - w - 8));
  ui.py = ui.by;
  nextTick(clampPanel);
}

/** 面板内容高度会随展开/折叠变化，位置要跟着重新夹取到视口内。 */
let resizeObserver: ResizeObserver | null = null;
watch(panelEl, (el) => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (el && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => clampPanel());
    resizeObserver.observe(el);
  }
});

let ballDrag: { sx: number; sy: number; x: number; y: number } | null = null;
let movedBall = false;
let panelDrag: { sx: number; sy: number; x: number; y: number } | null = null;

function beginBallDrag(event: PointerEvent) {
  if (event.button !== 0) return;
  movedBall = false;
  ballDrag = { sx: event.clientX, sy: event.clientY, x: ui.bx, y: ui.by };
  window.addEventListener('pointermove', onBallMove);
  window.addEventListener('pointerup', onBallUp);
}
function onBallMove(event: PointerEvent) {
  if (!ballDrag) return;
  if (Math.abs(event.clientX - ballDrag.sx) + Math.abs(event.clientY - ballDrag.sy) > 3) movedBall = true;
  ui.bx = ballDrag.x + event.clientX - ballDrag.sx;
  ui.by = ballDrag.y + event.clientY - ballDrag.sy;
  clampBall();
}
function onBallUp() {
  ballDrag = null;
  window.removeEventListener('pointermove', onBallMove);
  window.removeEventListener('pointerup', onBallUp);
  if (!movedBall) togglePanel();
  saveUiSoon();
}
/** 键盘触发（Enter / 空格）的 click 没有 pointer 事件在前面，detail 为 0；鼠标点击的 detail ≥ 1，已在 onBallUp 处理过。 */
function onBallClick(event: MouseEvent) {
  if (event.detail === 0) togglePanel();
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && ui.open) {
    togglePanel(false);
    event.stopPropagation();
  }
}

function beginPanelDrag(event: PointerEvent) {
  if (event.button !== 0) return;
  if ((event.target as HTMLElement)?.closest('button, input, a, select')) return;
  panelDrag = { sx: event.clientX, sy: event.clientY, x: ui.px, y: ui.py };
  window.addEventListener('pointermove', onPanelMove);
  window.addEventListener('pointerup', onPanelUp);
}
function onPanelMove(event: PointerEvent) {
  if (!panelDrag) return;
  ui.px = panelDrag.x + event.clientX - panelDrag.sx;
  ui.py = panelDrag.y + event.clientY - panelDrag.sy;
  clampPanel();
}
function onPanelUp() {
  panelDrag = null;
  window.removeEventListener('pointermove', onPanelMove);
  window.removeEventListener('pointerup', onPanelUp);
  saveUiSoon();
}

function togglePanel(force?: boolean) {
  const next = force ?? !ui.open;
  if (next && !ui.open) {
    bringRootToFront();
    if (ui.px === 0 && ui.py === 0) placePanelNearBall();
    nextTick(clampPanel);
    // 面板打开时顺带刷新一次供应商发现（后端有缓存，通常零网络）
    void discoverFromHost(false).catch(() => {});
  }
  ui.open = next;
  saveUiSoon();
}
function bringRootToFront() {
  rootZ.value = 2147483000;
  window.setTimeout(() => {
    rootZ.value = undefined;
  }, 0);
}

function onResize() {
  viewportW.value = window.innerWidth;
  viewportH.value = window.innerHeight;
  clampBall();
  if (ui.open) clampPanel();
}

const panelStyle = computed(() => ({ left: `${ui.px}px`, top: `${ui.py}px`, width: `${panelW.value}px` }));
const ballStyle = computed(() => ({ left: `${ui.bx}px`, top: `${ui.by}px` }));
/** 绿/黄/红态给小球外圈一层同色柔光；灰态不加。 */
const ballGlow = computed(() => {
  const level = overall.value.level;
  if (!['ok', 'low', 'exhausted', 'error'].includes(level)) return undefined;
  return `0 0 0 4px color-mix(in srgb, ${overallColor.value} 28%, transparent), 0 10px 24px rgba(0,0,0,.18)`;
});

/** 实例折叠状态：undefined = 展开（默认），false = 折叠。 */
const collapsed = reactive<Record<string, boolean | undefined>>({});
function toggleInstance(key: string) {
  collapsed[key] = collapsed[key] === false ? true : false;
}

/**
 * 账号排序与展开：按紧迫度（耗尽 → 低额度 → 使用中 → 正常闲置 → 禁用）排序；
 * 默认展开耗尽 / 低额度 / 使用中的账号，正常闲置的折叠成一行。用户点过就以用户为准。
 */
const accOpen = reactive<Record<string, boolean | undefined>>({});
const accKey = (inst: PluginState['instances'][number], a: Account) => `${inst.key}\u0000${a.authIndex || a.name}`;
function sortedAccounts(inst: PluginState['instances'][number]): Account[] {
  const lowPct = settings.value.lowPct;
  return (inst.quota?.accounts ?? [])
    .map((a, i) => ({ a, i, u: accountUrgency(a, lowPct) }))
    .sort((x, y) => x.u - y.u || x.i - y.i)
    .map((x) => x.a);
}
function isAccExpanded(inst: PluginState['instances'][number], a: Account) {
  const k = accKey(inst, a);
  return accOpen[k] ?? accountUrgency(a, settings.value.lowPct) <= 2;
}
function toggleAccount(inst: PluginState['instances'][number], a: Account) {
  accOpen[accKey(inst, a)] = !isAccExpanded(inst, a);
}

function hostOf(raw: string): string {
  const s = String(raw || '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = s.indexOf('/');
  return slash === -1 ? s : s.slice(0, slash);
}

/** 实例徽章跟随实例级别：可用 / 额度偏低 / 已耗尽 / 出错 / 待配置密钥。 */
function instanceBadge(inst: PluginState['instances'][number]): { tone: string; text: string } {
  const zh = lang.value.zh;
  const q = inst.quota;
  const n = q?.state === 'ok' ? q.accounts.length : 0;
  const count = n > 0 ? ` · ${n} ${zh ? '账号' : 'accts'}` : '';
  if (q?.state === 'error') {
    if (q.error?.status === 401) return { tone: 'bad', text: zh ? '密钥无效' : 'invalid key' };
    if (q.error?.status === 403) return { tone: 'bad', text: zh ? 'IP 被封禁' : 'IP banned' };
    return { tone: 'bad', text: zh ? '刷新出错' : 'error' };
  }
  if (!inst.hasKey) return { tone: '', text: zh ? '待配置密钥' : 'no key' };
  switch (inst.level.level) {
    case 'exhausted':
      return { tone: 'bad', text: (zh ? '已耗尽' : 'exhausted') + count };
    case 'low':
      return { tone: 'warn', text: (zh ? '额度偏低' : 'running low') + count };
    case 'ok':
      return { tone: 'ok', text: (zh ? '可用' : 'available') + count };
    default:
      return { tone: '', text: (zh ? '加载中' : 'loading') + count };
  }
}

let pollTimer = 0;
let tickTimer = 0;
let disposeTitlebar: (() => void) | null = null;

onMounted(() => {
  clampBall();
  void loadState();
  void discoverFromHost(false).catch(() => {});
  pollTimer = window.setInterval(() => void loadState(), POLL_MS);
  tickTimer = window.setInterval(() => {
    now.value = Date.now();
  }, 1000);
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKeydown);
  if (hasTitlebarIcon) {
    try {
      disposeTitlebar = props.host.registerTitlebarAction(PLUGIN_ID, () => togglePanel(true)) || null;
    } catch {
      disposeTitlebar = null;
    }
  }
});

onUnmounted(() => {
  window.clearInterval(pollTimer);
  window.clearInterval(tickTimer);
  window.clearTimeout(saveTimer);
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener('resize', onResize);
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('pointermove', onBallMove);
  window.removeEventListener('pointerup', onBallUp);
  window.removeEventListener('pointermove', onPanelMove);
  window.removeEventListener('pointerup', onPanelUp);
  saveUiNow();
  try {
    disposeTitlebar?.();
  } catch {
    /* host already dropped it */
  }
});
</script>

<template>
  <div class="gdcpa-root" :class="{ 'is-dark': isDark }" :style="{ zIndex: rootZ || undefined }">
    <button class="gdcpa-ball" type="button" :style="{ ...ballStyle, boxShadow: ballGlow }" :title="ballTitle" :aria-label="ballTitle" :aria-expanded="ui.open" @pointerdown="beginBallDrag" @click="onBallClick">
      <QuotaBall :level="overall.level" :remaining="overall.remaining" />
      <i v-if="blocked > 0" class="gdcpa-ball-dot" :title="blockedText" />
    </button>

    <section v-if="ui.open" ref="panelEl" class="gdcpa-window" :style="panelStyle" role="dialog" aria-label="CPA quota">
      <header class="gdcpa-hd" @pointerdown="beginPanelDrag">
        <div class="gdcpa-hd-title"><i :style="{ background: overallColor, boxShadow: `0 0 10px ${overallColor}` }" />{{ lang.t('CPA 额度', 'CPA quota') }}</div>
        <span v-if="blocked > 0" class="gdcpa-chip bad gdcpa-hd-blocked" :title="lang.t('这些账号的某个额度窗口已耗尽，已从剩余比例中剔除', 'These accounts have an exhausted window and are excluded from the remaining figure')">{{ blockedText }}</span>
        <div class="gdcpa-hd-pct" :class="{ txt: !head.percent }" :style="{ color: overallColor }">{{ head.text }}<small v-if="head.percent">%</small></div>
        <div class="gdcpa-hd-acts">
          <button type="button" class="gdcpa-hbtn" :disabled="refreshing" :title="lang.t('立即刷新', 'Refresh now')" @click="refreshNow">
            <svg :class="{ 'gdcpa-spin': refreshing }" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5" /></svg>
          </button>
          <button type="button" class="gdcpa-hbtn" :title="lang.t('设置：管理实例与密钥', 'Settings: manage instances & keys')" @click="openSettings">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
          </button>
          <button type="button" class="gdcpa-hbtn" :title="lang.t('收起', 'Close')" @click="togglePanel(false)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </header>

      <div class="gdcpa-body">
        <div v-if="loadError" class="gdcpa-banner">{{ loadError }}</div>

        <div v-if="!state" class="gdcpa-empty">{{ lang.t('加载中…', 'Loading…') }}</div>
        <div v-else-if="instances.length === 0" class="gdcpa-empty">
          <p>{{ lang.t('还没有实例', 'No instance yet') }}</p>
          <p class="muted">{{ lang.t('在设置里填入 CliProxyAPI 的 management key 开始监控', 'Add a CliProxyAPI management key in Settings to start monitoring') }}</p>
          <button type="button" class="gdcpa-btn primary" @click="openSettings">{{ lang.t('打开设置', 'Open settings') }}</button>
        </div>

        <section v-for="inst in instances" :key="inst.key" class="gdcpa-isec">
          <header class="gdcpa-isec-h" @click="toggleInstance(inst.key)">
            <b :title="inst.baseURL">{{ hostOf(inst.baseURL) }}</b>
            <span v-if="inst.provider?.name || inst.provider?.id" class="gdcpa-chip">{{ inst.provider.name || inst.provider.id }}</span>
            <span class="gdcpa-chip" :class="instanceBadge(inst).tone">{{ instanceBadge(inst).text }}</span>
            <span v-if="(inst.level.blocked || 0) > 0" class="gdcpa-chip bad" :title="lang.t('被耗尽窗口卡住的账号数', 'accounts blocked by an exhausted window')">{{ lang.t(`${inst.level.blocked} 耗尽`, `${inst.level.blocked} exhausted`) }}</span>
            <span class="cnt">{{ lang.t(`近24h ${inst.usage.count24h} 次`, `24h ${inst.usage.count24h} req`) }}</span>
            <i class="gdcpa-caret" :class="{ closed: collapsed[inst.key] === false }" />
          </header>

          <div v-if="collapsed[inst.key] !== false" class="gdcpa-isec-b">
            <div v-if="!inst.hasKey" class="gdcpa-need">
              <span><b>{{ lang.t('填入 management key', 'Set management key') }}</b><span class="sub">{{ lang.t('在设置页开始监控此实例', 'in Settings to monitor this instance') }}</span></span>
              <button type="button" class="gdcpa-btn primary small" @click="openSettings">{{ lang.t('去配置', 'Set up') }}</button>
            </div>
            <div v-else-if="inst.quota?.state === 'error'" class="gdcpa-banner">
              {{ lang.t('刷新失败：', 'Refresh failed: ') }}{{ inst.quota.error?.message }}
              <span v-if="inst.quota.stale" class="muted"> · {{ lang.t('以下为上次成功数据', 'showing last good data') }}</span>
            </div>
            <div v-if="inst.quota?.state === 'ok' && inst.quota.accounts.length === 0" class="gdcpa-empty small">{{ lang.t('该实例没有账号（auth-files 为空）', 'No auth files on this instance') }}</div>
            <AccountCard v-for="account in sortedAccounts(inst)" :key="account.authIndex || account.name" :account="account" :lang="lang" :now="now" :low-pct="settings.lowPct" :collapsed="!isAccExpanded(inst, account)" @toggle="toggleAccount(inst, account)" />
            <div v-if="inst.quota?.usageStatsEnabled === false" class="gdcpa-inline muted">
              <span>{{ lang.t('用量统计未开启，「使用中」识别不可用', 'Usage statistics off; "in use" detection unavailable') }}</span>
              <button type="button" class="gdcpa-btn small" @click="openSettings">{{ lang.t('去开启', 'Enable') }}</button>
            </div>
          </div>
        </section>
      </div>

      <footer class="gdcpa-ft" @click="openSettings">
        <span>{{ fmtRefreshAge(state?.lastRefreshedAt ?? 0, lang, now) }}</span>
        <span class="gdcpa-ft-link">{{ fmtNextRefresh(state?.nextRefreshAt ?? 0, refreshing || !!state?.refreshing, lang, now) }} · {{ lang.t('设置', 'Settings') }} ›</span>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { Account, QuotaRow } from '../types';
import {
  displayGroupDescription,
  errorText,
  fmtTokensCompact,
  fmtAgo,
  localizeGroupLabel,
  planLabel,
  providerLabel,
  rowLabel,
  rowTone,
  rowValueText,
  resetText,
  worstRow as worstRowOf,
  type Lang,
} from '../format';

/**
 * 一个账号的额度卡（玻璃风格）：头部（名称 / 厂商 / 状态 / 套餐）+ 按组归类的窗口行
 * （标签 · 重置时间 · 大号百分比 + 渐变进度条）。
 * 折叠态只占一行：名称、徽章、最紧迫窗口的百分比和一条细进度条；点头部或摘要行切换。
 */
const props = withDefaults(defineProps<{ account: Account; lang: Lang; now: number; lowPct: number; collapsed?: boolean }>(), { collapsed: false });
const emit = defineEmits<{ (e: 'toggle'): void }>();

/** 最紧迫的一行：剩余最少的有数据窗口；没有就取第一行。 */
const worstRow = computed<QuotaRow | null>(() => worstRowOf(props.account));

/** 徽章只保留一条状态：使用中 > 已禁用 > 不可用 > 异常状态 > 可用。 */
const statusBadge = computed<{ tone: string; text: string } | null>(() => {
  const a = props.account;
  const zh = props.lang.zh;
  if (a.usage?.active) return { tone: 'live', text: zh ? '使用中' : 'in use' };
  if (a.disabled) return { tone: 'bad', text: zh ? '已禁用' : 'disabled' };
  if (a.unavailable) return { tone: 'bad', text: zh ? '不可用' : 'unavailable' };
  const status = (a.status || '').toLowerCase();
  if (status !== '' && status !== 'available' && status !== 'active' && status !== 'ok' && status !== 'enabled') return { tone: 'warn', text: a.status };
  if (a.error) return null;
  return { tone: 'ok', text: zh ? '可用' : 'available' };
});

const plan = computed(() => (props.account.plan ? planLabel(props.account.plan) : ''));

const groups = computed(() =>
  (props.account.grouped ?? []).map((g) => ({ id: g.id, label: localizeGroupLabel(g.label, props.lang), description: displayGroupDescription(g.description, props.lang), rows: g.rows })),
);

const showRecent = computed(() => groups.value.length === 0 && !!props.account.recent && (props.account.recent.h5 > 0 || props.account.recent.d7 > 0));
const showNoProbe = computed(() => groups.value.length === 0 && !showRecent.value && !props.account.error);

const usageLine = computed(() => {
  const u = props.account.usage;
  if (!u || !(u.active || u.count > 0)) return '';
  const zh = props.lang.zh;
  const parts = [zh ? `近24h ${u.count} 次` : `24h: ${u.count} req`];
  if (u.tokens > 0) parts.push(fmtTokensCompact(u.tokens) + (zh ? ' tokens' : ' tok'));
  if (u.lastTs > 0) parts.push(fmtAgo(u.lastTs, props.lang, props.now));
  return parts.join(' · ');
});

const off = computed(() => props.account.disabled || props.account.unavailable);

function barStyle(row: QuotaRow) {
  if (row.remainingPercent !== null) return { width: `${Math.max(0, Math.min(100, row.remainingPercent))}%` };
  if (row.usedPercent !== null) return { width: `${Math.max(0, Math.min(100, 100 - row.usedPercent))}%` };
  return { width: '0%' };
}

const summaryTitle = computed(() => {
  const r = worstRow.value;
  if (!r) return '';
  return `${rowLabel(r, props.lang)} · ${resetText(r, props.lang, props.now)}`;
});

const toggleTitle = computed(() => (props.collapsed ? props.lang.t('展开', 'Expand') : props.lang.t('收起', 'Collapse')));
</script>

<template>
  <div class="gdcpa-acc" :class="{ off, 'is-collapsed': collapsed }">
    <div v-if="collapsed" class="gdcpa-acc-min" role="button" tabindex="0" :title="summaryTitle" :aria-expanded="false" @click="emit('toggle')" @keydown.enter.prevent="emit('toggle')" @keydown.space.prevent="emit('toggle')">
      <div class="gdcpa-acc-h">
        <span class="gdcpa-acc-nm">{{ account.name }}</span>
        <span class="gdcpa-chip">{{ providerLabel(account.provider) }}</span>
        <span v-if="statusBadge" class="gdcpa-chip" :class="statusBadge.tone">{{ statusBadge.text }}</span>
        <span v-if="plan" class="gdcpa-chip plan">{{ plan }}</span>
      </div>
      <div class="gdcpa-acc-min-foot">
        <div v-if="worstRow" class="gdcpa-bar slim" :class="rowTone(worstRow, lowPct)"><i :style="barStyle(worstRow)" /></div>
        <span v-if="worstRow" class="gdcpa-row-vl" :class="rowTone(worstRow, lowPct)">{{ rowValueText(worstRow, lang) }}</span>
        <span v-else class="gdcpa-row-vl muted">--</span>
        <i class="gdcpa-caret closed" />
      </div>
    </div>

    <template v-else>
      <div class="gdcpa-acc-h is-toggle" role="button" tabindex="0" :title="toggleTitle" :aria-expanded="true" @click="emit('toggle')" @keydown.enter.prevent="emit('toggle')" @keydown.space.prevent="emit('toggle')">
        <span class="gdcpa-acc-nm" :title="account.name">{{ account.name }}</span>
        <span class="gdcpa-chip">{{ providerLabel(account.provider) }}</span>
        <span v-if="statusBadge" class="gdcpa-chip" :class="statusBadge.tone">{{ statusBadge.text }}</span>
        <span v-if="plan" class="gdcpa-chip plan" :title="account.plan">{{ plan }}</span>
        <i class="gdcpa-caret" />
      </div>

      <div v-if="account.error" class="gdcpa-err" @click.stop>{{ lang.t('额度查询失败：', 'quota probe failed: ') }}{{ errorText(account.error, lang) }}</div>

      <div class="gdcpa-acc-b" @click.stop>
        <template v-for="group in groups" :key="group.id">
          <div v-if="group.label" class="gdcpa-group">
            <div class="gdcpa-group-label">{{ group.label }}</div>
            <div v-if="group.description" class="gdcpa-group-desc">{{ group.description }}</div>
          </div>
          <template v-for="row in group.rows" :key="row.id">
            <div class="gdcpa-row">
              <span class="gdcpa-row-lb">{{ rowLabel(row, lang) }}</span>
              <span class="gdcpa-row-rs">{{ resetText(row, lang, now) }}</span>
              <span class="gdcpa-row-vl" :class="rowTone(row, lowPct)">{{ rowValueText(row, lang) }}</span>
            </div>
            <div class="gdcpa-bar" :class="rowTone(row, lowPct)"><i :style="barStyle(row)" /></div>
          </template>
        </template>

        <template v-if="showRecent">
          <div class="gdcpa-row-plain"><span>{{ lang.t('5小时窗口', '5-hour window') }}</span><span>{{ lang.t(`${account.recent!.h5} 次请求`, `${account.recent!.h5} requests`) }}</span></div>
          <div class="gdcpa-row-plain"><span>{{ lang.t('7天窗口', '7-day window') }}</span><span>{{ lang.t(`${account.recent!.d7} 次请求`, `${account.recent!.d7} requests`) }}</span></div>
        </template>
        <div v-if="showNoProbe" class="gdcpa-row-plain muted"><span>{{ lang.t('该厂商无额度查询接口', 'no quota probe for this provider') }}</span></div>
      </div>

      <div v-if="usageLine" class="gdcpa-usage" @click.stop>{{ usageLine }}</div>
    </template>
  </div>
</template>

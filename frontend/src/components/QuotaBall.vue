<script setup lang="ts">
import { computed } from 'vue';
import type { Level } from '../types';
import { levelColor } from '../format';

/**
 * 悬浮球里的圆环：外圈按剩余额度画弧，中心是百分比整数。
 * 绿 ≥ 阈值 / 黄 < 阈值 / 红 耗尽或出错 / 灰 加载中或未配置密钥。
 */
const props = defineProps<{ level: Level; remaining: number | null }>();

const R = 17;
const C = 2 * Math.PI * R;

const color = computed(() => levelColor(props.level));
const dash = computed(() => {
  if (props.remaining === null) return `${C * 0.2} ${C}`;
  const frac = Math.max(0, Math.min(100, props.remaining)) / 100;
  return `${C * frac} ${C}`;
});
const center = computed(() => {
  if (props.level === 'error') return '!';
  if (props.level === 'exhausted') return '0';
  if (props.level === 'none') return '–';
  if (props.remaining === null) return '…';
  return `${Math.round(props.remaining)}`;
});
const pending = computed(() => props.level === 'pending');
const hollow = computed(() => props.remaining === null && !pending.value && props.level !== 'exhausted');
</script>

<template>
  <svg class="gdcpa-ring" :class="{ pending, hollow }" viewBox="0 0 40 40" aria-hidden="true">
    <circle class="gdcpa-ring-track" cx="20" cy="20" :r="R" />
    <circle class="gdcpa-ring-arc" cx="20" cy="20" :r="R" :stroke="color" :stroke-dasharray="dash" />
  </svg>
  <span class="gdcpa-ring-text">{{ center }}</span>
</template>

/**
 * CPA 额度监控 — 后端半身。
 *
 * onLoad 只注册 RPC 与 overlay / 标题栏槽位；读盘、探测与定时刷新全部放 onStart。
 * 额度抓取在后端完成（Node fetch，无 CORS 顾虑），management key 只落 dataDir，
 * 前端经 RPC 拿到的是不含密钥的快照。
 */
'use strict';

const path = require('node:path');

// 开发期 rescan：清掉本插件目录下的 require 缓存，让 lib/ 改动随重扫生效。
try {
	const pluginRoot = `${__dirname}${path.sep}`;
	for (const key of Object.keys(require.cache)) {
		if (key.startsWith(pluginRoot)) delete require.cache[key];
	}
} catch {
	/* 清理失败不影响加载 */
}

const { createService } = require('./lib/service');

const PLUGIN_ID = 'cpa-quota';

class CpaQuotaPlugin {
	constructor() {
		this.manifest = {
			id: PLUGIN_ID,
			name: 'CPA 额度监控',
			version: '0.4.0',
			description: 'CliProxyAPI 额度悬浮窗：常驻小球显示剩余额度，展开查看各账号的额度窗口、套餐与近期用量',
			category: 'user',
			apiVersion: 4,
		};
		this.api = null;
		this.service = null;
	}

	async onLoad(api) {
		this.api = api;
		api.registerRpc({
			// 前端拿快照：实例、账号、窗口、级别、刷新时钟
			get_state: async () => this.requireService().state(),

			// 自动发现：前端传宿主供应商列表，后端逐个探测 CPA 指纹
			discover: async (args) => this.requireService().discover(args?.providers ? { providers: args.providers } : {}, { force: args?.force === true }),

			// 手动添加 / 更新密钥 / 移除
			save_instance: async (args) => this.requireService().saveInstance(args ?? {}),

			update_settings: async (args) => this.requireService().updateSettings(args ?? {}),

			refresh: async () => this.requireService().refresh(),

			enable_usage_stats: async (args) => this.requireService().enableUsage(args?.key),
		});

		api.registerSlot({
			name: 'overlay',
			component: 'QuotaOverlay',
			mode: 'single',
			order: 150,
			loadMode: 'immediate',
			meta: { label: 'CPA 额度' },
		});

		// 宿主设置页 → 插件分组下的入口；悬浮窗的齿轮经 host.openSettings 跳到这里
		api.registerSlot({
			name: 'settings',
			component: 'QuotaSettings',
			mode: 'list',
			order: 90,
			meta: { label: 'CPA 额度监控', group: 'plugin' },
		});

		// 标题栏图标：宿主只消费 meta；点击动作由 overlay 通过 host.registerTitlebarAction 注册。
		api.registerSlot({
			name: 'shell.titlebar',
			component: 'QuotaOverlay',
			mode: 'single',
			order: 150,
			loadMode: 'lazy',
			meta: { label: 'CPA 额度' },
		});
	}

	async onStart() {
		if (!this.api) return;
		const dataDir = this.api.getDataDir();
		this.service = createService({ dataDir, log: (line) => console.warn(line) });
		await this.service.start();
	}

	/** 禁用/卸载后不再提供 RPC；再次启用时 onStart 会从磁盘重建服务。 */
	async release() {
		const service = this.service;
		this.service = null;
		await service?.stop();
	}

	async onStop() {
		await this.release();
	}

	async onUnload() {
		await this.release();
	}

	requireService() {
		if (!this.service) {
			const error = new Error('cpa-quota: plugin not started');
			error.code = 'not_started';
			throw error;
		}
		return this.service;
	}
}

module.exports = CpaQuotaPlugin;
module.exports.default = CpaQuotaPlugin;
module.exports.CpaQuotaPlugin = CpaQuotaPlugin;

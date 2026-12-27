'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');

const { createMockCpa } = require('./mock-cpa');
const C = require('../lib/cpa-client');
const A = require('../lib/accounts');
const { createService } = require('../lib/service');
const Plugin = require('../index');

async function tmpDir(t) {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cpa-quota-svc-'));
	t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
	return dir;
}

async function withCpa(t, options) {
	const cpa = await createMockCpa(options);
	t.after(() => cpa.close());
	C.resetCaches();
	A.resetCaches();
	return cpa;
}

/** 普通 OpenAI 兼容服务（不是 CPA）。 */
async function withPlain(t) {
	const server = createServer((req, res) => {
		res.writeHead(404, { 'Content-Type': 'application/json' });
		res.end('{"error":"not found"}');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.closeAllConnections?.();
		return new Promise((r) => server.close(() => r()));
	});
	return `http://127.0.0.1:${server.address().port}`;
}

async function startService(t, dir, log) {
	const service = createService({ dataDir: dir, log });
	await service.start();
	t.after(() => service.stop());
	return service;
}

test('空数据目录启动：没有实例、级别 none、不抛错', async (t) => {
	const dir = await tmpDir(t);
	const service = await startService(t, dir);
	await service.ready;
	const state = service.state();
	assert.deepEqual(state.instances, []);
	assert.equal(state.overall.level, 'none');
	assert.deepEqual(state.settings, { refreshMinutes: 10, usageWindowMinutes: 1440, lowPct: 60 }, '默认阈值 60：≥60 绿、<60 黄');
	assert.ok(state.nextRefreshAt > Date.now());
	assert.deepEqual(state.providers, []);
});

test('saveInstance → 刷新 → 快照含账号但绝不含 management key', async (t) => {
	const cpa = await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);

	await service.saveInstance({ baseURL: `${cpa.base}/v1`, managementKey: cpa.key });
	let state = service.state();
	assert.equal(state.instances.length, 1);
	const inst = state.instances[0];
	assert.equal(inst.hasKey, true);
	assert.equal(inst.manual, true);
	assert.equal(inst.baseURL, `${cpa.base}/v1`);
	assert.equal(inst.quota.state, 'ok');
	assert.equal(inst.quota.accounts.length, 8);
	assert.equal(inst.quota.usageStatsEnabled, true);
	assert.equal(inst.level.level, 'low', 'mock 里最紧迫的 5h 窗口最低 12%');
	// 快照里不出现密钥，也不把整张模型表灌给前端
	const json = JSON.stringify(state);
	assert.equal(json.includes(cpa.key), false);
	assert.equal(json.includes('mock-key'), false);
	assert.equal(json.includes('"modelList"'), false);
	assert.equal(inst.quota.accounts.every((a) => typeof a.hasModelList === 'boolean' && a.usage && typeof a.usage.active === 'boolean'), true);
	assert.equal(inst.quota.accounts.find((a) => a.name === 'codex-demo@example.com').hasModelList, true);

	// 空密钥保存 = 保留原密钥
	await service.saveInstance({ baseURL: `${cpa.base}/v1`, managementKey: '' });
	assert.equal(service.state().instances[0].hasKey, true);

	// 密钥写进了 dataDir/config.json（0600），是唯一落盘位置
	const config = JSON.parse(await fs.promises.readFile(path.join(dir, 'config.json'), 'utf8'));
	assert.equal(config.instances[0].managementKey, cpa.key);
});

test('discover：宿主供应商指向 CPA 的成为「发现实例」，普通服务与非启用供应商被跳过', async (t) => {
	const cpa = await withCpa(t);
	const plain = await withPlain(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);

	let state = await service.discover({
		providers: [
			{ id: 'p1', name: '我的 CPA', apiUrl: `${cpa.base}/v1`, isActive: true },
			{ id: 'p2', name: 'OpenAI 官方', apiUrl: plain, isActive: true },
			{ id: 'p3', name: '已停用', apiUrl: 'http://127.0.0.1:9', isActive: false },
		],
	});
	assert.equal(state.instances.length, 1);
	const inst = state.instances[0];
	assert.equal(inst.manual, false);
	assert.equal(inst.hasKey, false);
	assert.equal(inst.verdict, 'cpa');
	assert.deepEqual(inst.provider, { id: 'p1', name: '我的 CPA' });
	assert.equal(inst.level.level, 'nokey');
	assert.equal(inst.quota, null);
	assert.equal(state.overall.level, 'nokey');
	assert.deepEqual(
		state.providers.map((p) => [p.id, p.verdict]),
		[
			['p1', 'cpa'],
			['p2', 'no'],
		],
	);

	// 指纹结论已落盘；再次 discover 走缓存——把 CPA 关掉也仍是 cpa（未过 TTL）
	const probeCache = JSON.parse(await fs.promises.readFile(path.join(dir, 'probe-cache.json'), 'utf8'));
	assert.equal(probeCache[Object.keys(probeCache)[0]].verdict, 'cpa');
	await cpa.close();
	state = await service.discover({ providers: [{ id: 'p1', apiUrl: `${cpa.base}` }] });
	assert.equal(state.instances[0].verdict, 'cpa');
	// 强制重新探测：CPA 已关 → unreachable，且不再是实例
	state = await service.discover({ providers: [{ id: 'p1', apiUrl: `${cpa.base}` }] }, { force: true });
	assert.equal(state.instances.length, 0);
	assert.equal(state.providers[0].verdict, 'unreachable');
});

test('发现实例：填密钥升级为手动；移除 = 隐藏（可恢复）；纯手动实例移除后彻底消失', async (t) => {
	const cpa = await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);

	await service.discover({ providers: [{ id: 'p1', name: 'CPA', apiUrl: cpa.base }] });
	assert.equal(service.state().instances[0].hasKey, false);

	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	let inst = service.state().instances[0];
	assert.equal(inst.hasKey, true);
	assert.equal(inst.manual, true);
	assert.equal(inst.quota.state, 'ok');
	assert.deepEqual(inst.provider, { id: 'p1', name: 'CPA' }, '手动条目仍带供应商来源');

	// 移除自动发现过的实例：从列表消失、进入隐藏列表，但再次 discover 也不会回来
	await service.saveInstance({ baseURL: cpa.base, remove: true });
	let state = service.state();
	assert.equal(state.instances.length, 0);
	assert.deepEqual(state.ignored.map((i) => [i.key, i.provider?.id]), [[cpa.base.replace('http://', ''), 'p1']]);
	await service.discover({ providers: [{ id: 'p1', name: 'CPA', apiUrl: cpa.base }] });
	assert.equal(service.state().instances.length, 0, '隐藏对后续 discover 生效');

	// 恢复显示 → 回到无密钥的发现状态
	state = await service.saveInstance({ baseURL: cpa.base, unignore: true });
	assert.equal(state.instances.length, 1);
	assert.equal(state.instances[0].hasKey, false);
	assert.equal(state.ignored.length, 0);

	// 隐藏后重新填密钥：自动解除隐藏并恢复监控
	await service.saveInstance({ baseURL: cpa.base, remove: true });
	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	state = service.state();
	assert.equal(state.instances[0].hasKey, true);
	assert.equal(state.instances[0].quota.state, 'ok');
	assert.equal(state.ignored.length, 0);

	// 纯手动添加、宿主没有对应供应商的实例，移除后彻底消失且不进隐藏列表
	await service.saveInstance({ baseURL: 'http://127.0.0.1:9', managementKey: 'k' });
	assert.equal(service.state().instances.length, 2);
	await service.saveInstance({ baseURL: 'http://127.0.0.1:9', remove: true });
	state = service.state();
	assert.equal(state.instances.length, 1);
	assert.equal(state.ignored.length, 0);

	// 隐藏列表随配置持久化
	const config = JSON.parse(await fs.promises.readFile(path.join(dir, 'config.json'), 'utf8'));
	assert.deepEqual(config.ignored, []);

	// 非法输入
	await assert.rejects(service.saveInstance({ baseURL: '  ', managementKey: 'k' }), (e) => e.code === 'invalid_args');
});

test('updateSettings 夹取范围并持久化；刷新间隔反映在 nextRefreshAt', async (t) => {
	await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);

	// 与参考实现一致：低于下限 → 回默认值；高于上限 → 夹到上限
	let state = await service.updateSettings({ refreshMinutes: 2000, usageWindowMinutes: 999999, lowPct: 50 });
	assert.deepEqual(state.settings, { refreshMinutes: 1440, usageWindowMinutes: 10080, lowPct: 50 });
	const ms = state.nextRefreshAt - state.now;
	assert.ok(ms > 1440 * 60_000 - 2000 && ms <= 1440 * 60_000 + 1000, `next refresh in ${ms}ms`);

	state = await service.updateSettings({ refreshMinutes: 0.5 });
	assert.equal(state.settings.refreshMinutes, 10);
	// 低于下限 → 回默认值 60
	state = await service.updateSettings({ lowPct: 0 });
	assert.equal(state.settings.lowPct, 60);
	const config = JSON.parse(await fs.promises.readFile(path.join(dir, 'config.json'), 'utf8'));
	assert.deepEqual({ refreshMinutes: config.refreshMinutes, usageWindowMinutes: config.usageWindowMinutes, lowPct: config.lowPct }, { refreshMinutes: 10, usageWindowMinutes: 10080, lowPct: 60 });
});

test('快照跨重启：重启后立刻显示上次成功数据并标 stale，低额度阈值来自设置', async (t) => {
	const cpa = await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);
	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	assert.equal(service.state().instances[0].quota.stale, false);
	await service.stop();

	// 重启：还没刷新就已拿到旧快照
	const again = createService({ dataDir: dir, log: () => {} });
	await again.start();
	t.after(() => again.stop());
	const before = again.state().instances[0];
	assert.equal(before.quota.state, 'ok');
	assert.equal(before.quota.accounts.length, 8);
	assert.equal(before.quota.stale, true);
	assert.equal(before.hasKey, true);
	await again.ready;
	assert.equal(again.state().instances[0].quota.stale, false);
});

test('刷新失败保留上次成功数据并标 error；全部实例出错时整体级别为 error', async (t) => {
	const cpa = await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);
	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	assert.equal(service.state().overall.level, 'low');

	// CPA 下线后刷新：状态 error，账号数据保留（stale）
	await cpa.close();
	await service.refresh({ force: true });
	let inst = service.state().instances[0];
	assert.equal(inst.quota.state, 'error');
	assert.equal(inst.quota.error.code, 'network');
	assert.equal(inst.quota.stale, true);
	assert.equal(inst.quota.accounts.length, 8);
	assert.equal(service.state().overall.level, 'error');
});

test('用量账本驱动「使用中」：刷新弹出队列后账号带 active 与 24h 统计', async (t) => {
	const cpa = await withCpa(t);
	const dir = await tmpDir(t);
	const service = await startService(t, dir);
	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	const byName = Object.fromEntries(service.state().instances[0].quota.accounts.map((a) => [a.name, a]));
	assert.equal(byName['antigravity-demo@example.com'].usage.active, false);

	// 两条不同时间戳的记录（同一毫秒的同名记录会被账本按指纹去重）
	const justNow = Date.now();
	cpa.pushUsage([
		{ auth_index: 'ag-1', model: 'gemini-3-pro', timestamp: new Date(justNow - 1000).toISOString(), tokens: { total_tokens: 500 }, failed: false },
		{ auth_index: 'ag-1', model: 'gemini-3-pro', timestamp: new Date(justNow - 2000).toISOString(), tokens: { total_tokens: 700 }, failed: false },
	]);
	await service.refresh();
	const inst = service.state().instances[0];
	const acc = Object.fromEntries(inst.quota.accounts.map((a) => [a.name, a]));
	const ag1 = acc['antigravity-demo@example.com'];
	assert.equal(ag1.usage.active, true);
	assert.deepEqual({ count: ag1.usage.count, tokens: ag1.usage.tokens }, { count: 2, tokens: 1200 });
	assert.ok(ag1.usage.lastTs > Date.now() - 10_000);
	assert.equal(acc['antigravity-second@example.com'].usage.active, false);
	assert.equal(inst.usage.count24h, 2);
	// 只有 ag-1 在用：悬浮球级别只看它（5h 最低 75%）→ ok
	assert.equal(inst.level.level, 'ok');
	assert.equal(service.state().overall.level, 'ok');
});

test('enable_usage_stats：无密钥实例拒绝；开启后刷新并把开关状态带回快照', async (t) => {
	const cpa = await withCpa(t, { usageStatsEnabled: false });
	const dir = await tmpDir(t);
	const service = await startService(t, dir);

	await service.discover({ providers: [{ id: 'p1', apiUrl: cpa.base }] });
	await assert.rejects(service.enableUsage(service.state().instances[0].key), (e) => e.code === 'nokey');

	await service.saveInstance({ baseURL: cpa.base, managementKey: cpa.key });
	assert.equal(service.state().instances[0].quota.usageStatsEnabled, false);
	const state = await service.enableUsage(service.state().instances[0].key);
	assert.equal(state.instances[0].quota.usageStatsEnabled, true);
});

test('插件入口：onLoad 只注册（无 I/O），onStart 才读盘；RPC 与两个槽位接线正确', async (t) => {
	const dir = await tmpDir(t);
	const rpc = {};
	const slots = [];
	let dataDirAsked = 0;
	const api = {
		registerRpc(methods) {
			Object.assign(rpc, methods);
		},
		registerSlot(slot) {
			slots.push(slot);
		},
		getDataDir() {
			dataDirAsked += 1;
			return dir;
		},
	};
	const plugin = new Plugin();
	assert.equal(plugin.manifest.id, 'cpa-quota');
	await plugin.onLoad(api);
	// onLoad 阶段没有读盘、没有创建数据目录
	assert.equal(dataDirAsked, 0);
	await assert.rejects(rpc.get_state(), (e) => e.code === 'not_started');

	assert.deepEqual(Object.keys(rpc).sort(), ['discover', 'enable_usage_stats', 'get_state', 'refresh', 'save_instance', 'update_settings']);
	assert.deepEqual(
		slots.map((s) => [s.name, s.component, s.loadMode]),
		[
			['overlay', 'QuotaOverlay', 'immediate'],
			['settings', 'QuotaSettings', undefined],
			['shell.titlebar', 'QuotaOverlay', 'lazy'],
		],
	);
	// 设置页入口必须带 meta.label，否则宿主设置页不会把它放进侧栏
	assert.equal(slots.find((s) => s.name === 'settings').meta.label, 'CPA 额度监控');
	for (const name of Object.keys(rpc)) assert.match(name, /^[a-z][a-zA-Z0-9_]*$/);

	await plugin.onStart();
	assert.equal(dataDirAsked, 1);
	const state = await rpc.get_state();
	assert.deepEqual(state.instances, []);
	await rpc.update_settings({ refreshMinutes: 5 });
	assert.equal((await rpc.get_state()).settings.refreshMinutes, 5);
	assert.deepEqual((await rpc.discover({ providers: [] })).providers, []);
	// 禁用后 RPC 不再可用；再次启用从磁盘重建并保留设置
	await plugin.onStop();
	await assert.rejects(rpc.get_state(), (e) => e.code === 'not_started');
	await plugin.onStart();
	assert.equal((await rpc.get_state()).settings.refreshMinutes, 5);
	await plugin.onStop();
	await assert.rejects(rpc.get_state(), (e) => e.code === 'not_started');
});

/**
 * 聚合层：账号 ↔ 模型匹配、窗口分组、悬浮球级别。
 *
 * 级别语义（与参考实现一致）：绿 ≥ lowPct 剩余，黄 < lowPct，红 已耗尽/错误，灰 加载中/未配置密钥。
 * 悬浮球对一个实例取「最紧迫窗口」里所有匹配账号的保守最小值；跨实例再取一次最小值。
 */
'use strict';

const { text, seriesKey, windowSortRank, modelFamily, providerFamilyFromId, modelListMatches } = require('./util');
const { antigravityGroupForModel } = require('./parsers');

/** 低额度阈值默认值：剩余 ≥60% 绿，<60% 黄，耗尽/出错 红。 */
const LOW_PCT = 60;

function modelSpecificWindows(account, modelId) {
	const lower = text(modelId).toLowerCase();
	if (lower === '') return [];
	const series = seriesKey(lower);
	const rows = Array.isArray(account.windows) ? account.windows : [];
	return rows.filter((row) => {
		if (row.modelId !== null) {
			const rowModel = text(row.modelId).toLowerCase();
			if (rowModel === lower || seriesKey(rowModel) === series) return true;
		}
		if (Array.isArray(row.modelIds) && row.modelIds.some((id) => text(id).toLowerCase() === lower || seriesKey(text(id).toLowerCase()) === series)) return true;
		return Array.isArray(row.prefixes) && row.prefixes.some((prefix) => lower.startsWith(text(prefix).toLowerCase()));
	});
}

function providerMatchesFamily(provider, family) {
	if (family === '') return true;
	switch (provider) {
		case 'antigravity':
			return ['gemini', 'claude', 'gpt'].includes(family);
		case 'gemini':
		case 'gemini-cli':
			return family === 'gemini';
		case 'claude':
			return family === 'claude';
		case 'codex':
		case 'openai':
			return family === 'gpt';
		case 'kimi':
			return family === 'kimi';
		case 'xai':
			return family === 'xai';
		case 'qwen':
			return family === 'qwen';
		case 'iflow':
			return family === 'iflow';
		case 'glm':
			return family === 'glm';
		case 'deepseek':
			return family === 'deepseek';
		case 'vertex':
			return family === 'gemini' || family === 'claude';
		case 'interactions':
			return ['gemini', 'claude', 'gpt'].includes(family);
		default:
			return false;
	}
}

/** 注册表精确匹配 ∪（特定窗口 ∪ 泛厂商匹配）。 */
function familyMatches(list, modelId, family) {
	const specific = list.filter((account) => modelSpecificWindows(account, modelId).length > 0);
	const generic = list.filter((account) => {
		if (!providerMatchesFamily(account.provider, family)) return false;
		const rows = Array.isArray(account.windows) ? account.windows : [];
		// 一个账号若带着**其它**厂商的模型/前缀标签行，就不能再作为该模型的泛厂商账号兜底。
		const hasTaggedRows = rows.some((row) => row.modelId !== null || Array.isArray(row.modelIds) || Array.isArray(row.prefixes));
		return !hasTaggedRows;
	});
	return [...specific, ...generic];
}

/** 注册表精确匹配 ∪ 厂商候选——「使用中」层把非活跃账号折进来时的第 2/3 级兜底。 */
function accountsFallback(accounts, modelId, providerHint) {
	let family = modelFamily(modelId);
	if (family === '') family = providerFamilyFromId(providerHint);
	const usable = (list) => list.filter((account) => !account.disabled && !account.unavailable);
	const listed = accounts.filter((account) => Array.isArray(account.modelList) && account.modelList.length > 0);
	const exact = usable(listed).filter((account) => account.modelList.some((id) => modelListMatches(id, modelId)));
	if (exact.length > 0) return exact;
	const unlisted = accounts.filter((account) => !(Array.isArray(account.modelList) && account.modelList.length > 0));
	if (family === '') return usable(unlisted);
	return familyMatches(usable(unlisted), modelId, family);
}

/**
 * 服务指定模型的账号。`active` 只含用量账本验证过的账号（账本说明 CPA 正在往它们上面轮额度）；
 * `others` 是注册表/厂商候选。悬浮球级别聚合两者。
 */
function accountsForModelDetailed(accounts, modelId, providerHint = '', usage = null) {
	if (!Array.isArray(accounts)) return { active: [], others: [] };
	const usable = (list) => list.filter((account) => !account.disabled && !account.unavailable);

	// 第 1 层——正在使用（用量账本、窗口内、宽松模型匹配）。
	if (usage !== null && usage !== undefined && usage.activeNames.size > 0) {
		const act = usable(accounts)
			.filter((account) => usage.activeNames.has(account.name))
			.sort((x, y) => (usage.lastByAccount.get(y.name) ?? 0) - (usage.lastByAccount.get(x.name) ?? 0));
		const rest = usable(accounts).filter((account) => !usage.activeNames.has(account.name));
		return { active: act, others: accountsFallback(rest, modelId, providerHint) };
	}

	let family = modelFamily(modelId);
	if (family === '') family = providerFamilyFromId(providerHint);
	const listed = accounts.filter((account) => Array.isArray(account.modelList) && account.modelList.length > 0);
	const exact = usable(listed).filter((account) => account.modelList.some((id) => modelListMatches(id, modelId)));
	if (exact.length > 0) return { active: [], others: exact };
	const unlisted = accounts.filter((account) => !(Array.isArray(account.modelList) && account.modelList.length > 0));

	if (family === '') return { active: [], others: usable(unlisted) };
	return { active: [], others: familyMatches(usable(unlisted), modelId, family) };
}

/** 有活跃账号就聚合活跃账号，否则聚合注册表/厂商候选。 */
function accountsForModel(accounts, modelId, providerHint = '', usage = null) {
	const split = accountsForModelDetailed(accounts, modelId, providerHint, usage);
	return split.active.length > 0 ? split.active : split.others;
}

/** 约束当前模型的窗口行：账号级窗口 + 匹配的模型行。 */
function relevantWindows(account, modelId) {
	const rows = Array.isArray(account.windows) ? account.windows : [];
	const lower = text(modelId).toLowerCase();
	const series = seriesKey(lower);
	return rows.filter((w) => {
		if (modelId === '') return true;
		if (w.modelId === null) return w.prefixes === undefined || w.prefixes.some((prefix) => lower.startsWith(text(prefix).toLowerCase()));
		if (Array.isArray(w.modelIds) && w.modelIds.some((id) => text(id).toLowerCase() === lower || seriesKey(text(id).toLowerCase()) === series)) return true;
		const rowModel = text(w.modelId).toLowerCase();
		return rowModel === lower || seriesKey(rowModel) === series;
	});
}

function modelRowsForAccount(account, modelId) {
	const rows = relevantWindows(account, modelId);
	const specific = modelSpecificWindows(account, modelId);
	return specific.length > 0 ? specific : rows;
}

/** 按额度组归类并排序；组标签是英文规范名/上游原文，本地化留给前端。 */
function groupedRows(account, modelId = '') {
	const rows = modelRowsForAccount(account, modelId);
	const groups = new Map();
	for (const row of rows) {
		const fallback = row.modelId === null ? { id: '__account', label: '', description: '' } : antigravityGroupForModel(row.modelId, row.label);
		const groupId = row.groupId || fallback.id;
		let group = groups.get(groupId);
		if (group === undefined) {
			group = { id: groupId, label: row.groupLabel || fallback.label, description: row.groupDescription || fallback.description, rows: [] };
			groups.set(groupId, group);
		}
		group.rows.push(row);
	}
	for (const group of groups.values()) {
		group.rows.sort((left, right) => windowSortRank(left) - windowSortRank(right) || left.label.localeCompare(right.label));
	}
	// Antigravity 在一个 payload 里同时给 Gemini 和 Claude/GPT 组；兜底路径追加 Gemini 时保持它排前面。
	const groupRank = (group) => {
		const probe = `${group.id} ${group.label}`.toLowerCase();
		if (probe.includes('gemini')) return 0;
		if (probe.includes('claude') || probe.includes('gpt')) return 1;
		return 2;
	};
	return [...groups.values()].sort((left, right) => groupRank(left) - groupRank(right));
}

/** 一个实例在给定模型下的级别。 */
function levelFor(state, modelId, providerHint = '', usage = null, lowPct = LOW_PCT) {
	if (state === undefined || state === null) return { level: 'pending', remaining: null };
	if (state.state === 'nokey') return { level: 'nokey', remaining: null };
	if (state.state === 'error') return { level: 'error', remaining: null };
	const matchingAccounts = accountsForModel(state.accounts, modelId, providerHint, usage);
	const rows = [];
	let enabledMatches = 0;
	for (const account of matchingAccounts) {
		if (account.disabled || account.unavailable) continue;
		enabledMatches += 1;
		for (const w of modelRowsForAccount(account, modelId)) rows.push(w);
	}
	// 所有匹配账号都被禁用/不可用且没有其它信号：灰色是诚实的圆环——绿色会承诺并不存在的额度。
	if (rows.length === 0) return { level: enabledMatches > 0 ? 'ok' : 'pending', remaining: null };
	const quotaRows = rows.filter((row) => row.remainingPercent !== null);
	if (quotaRows.length === 0) return { level: 'pending', remaining: null };
	// 圆环只代表一个窗口。优先厂商暴露的最短/最紧迫窗口，再退到每周/每月。
	// 多账号仍在该窗口内保守聚合。
	const preferredRank = Math.min(...quotaRows.map(windowSortRank));
	const selectedRows = quotaRows.filter((row) => windowSortRank(row) === preferredRank);
	let min = 100;
	let exhausted = false;
	for (const row of selectedRows) {
		if (row.remainingPercent < min) min = row.remainingPercent;
		if (row.exhausted || row.remainingPercent <= 0) exhausted = true;
	}
	if (exhausted) return { level: 'exhausted', remaining: min };
	if (min < lowPct) return { level: 'low', remaining: min };
	return { level: 'ok', remaining: min };
}

/**
 * 跨实例聚合出悬浮球状态。保守：取所有有数据实例的最小剩余；
 * 只有全部已配密钥的实例都出错才显示 error，否则以有数据者为准。
 */
function overallLevel(instanceStates, lowPct = LOW_PCT) {
	const list = Array.isArray(instanceStates) ? instanceStates : [];
	if (list.length === 0) return { level: 'none', remaining: null, accounts: 0, attention: 0 };
	let min = null;
	let anyData = false;
	let errors = 0;
	let keyed = 0;
	let accounts = 0;
	let attention = 0;
	for (const item of list) {
		if (!item || !item.quota) continue;
		if (item.quota.state === 'ok') {
			keyed += 1;
			accounts += Array.isArray(item.quota.accounts) ? item.quota.accounts.length : 0;
		} else if (item.quota.state === 'error') {
			keyed += 1;
			errors += 1;
			continue;
		} else continue;
		const level = item.level ?? levelFor(item.quota, '', '', null, lowPct);
		if (level.level === 'error') errors += 1;
		if (level.remaining !== null) {
			anyData = true;
			if (min === null || level.remaining < min) min = level.remaining;
			if (level.level === 'exhausted' || level.level === 'low') attention += 1;
		}
	}
	if (keyed > 0 && errors === keyed) return { level: 'error', remaining: null, accounts, attention };
	if (!anyData) return { level: keyed > 0 ? 'pending' : 'nokey', remaining: null, accounts, attention };
	if (min <= 0) return { level: 'exhausted', remaining: min, accounts, attention };
	if (min < lowPct) return { level: 'low', remaining: min, accounts, attention };
	return { level: 'ok', remaining: min, accounts, attention };
}

module.exports = {
	LOW_PCT,
	modelSpecificWindows,
	providerMatchesFamily,
	familyMatches,
	accountsFallback,
	accountsForModelDetailed,
	accountsForModel,
	relevantWindows,
	modelRowsForAccount,
	groupedRows,
	levelFor,
	overallLevel,
};

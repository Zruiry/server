/**
 * 统一歌曲匹配器（替换 UnblockNeteaseMusic 的 src/provider/select.js）
 *
 * 背景：
 * 上游 select 仅按「前 5 条里时长 ±5s 的第一条，选不到就取 list[0]」挑选候选，
 * 不校验歌手、不校验版本，导致 QQ / 酷狗 / bodian / joox / bilibili / 酷我 / 咪咕
 * 都会出现「歌曲对不上、歌手上不上、DJ/ Live 版对不上」的误匹配。
 *
 * 匹配规则（严格模式，默认）：
 * 1. 歌名：候选主标题（去掉括号后归一化）与目标歌名/别名的主标题一致，或全名一致；
 * 2. 版本：从歌名/括号/咪咕 tags 抽取版本标签（live、dj、伴奏、翻唱、短片段、变速、
 *    以及括号内未归类的「xx版」如「男版」「宿命版」），目标与候选的标签集合必须一致
 *    ——播放 Live 只匹配 Live，原版不会匹配到 DJ/Live/伴奏等；
 * 3. 歌手：任一方有歌手信息时，候选必须至少有一名歌手与目标歌手互相包含，
 *    有歌手信息却完全不匹配（同名不同歌手/翻唱）直接剔除；
 * 4. 时长：有双方的时长时，相差 >10s 认为不是同一版本（严格模式剔除，宽松模式保留）；
 * 5. 专辑：专辑名一致/包含、歌名全名一致作为加分项。
 *
 * 宽松模式（info.loose，仅在所有音源严格匹配失败后由 match 兜底触发）：
 * 只放宽时长限制（>10s 不再剔除），仍要求「歌名 + 版本 + 歌手」匹配，
 * 避免用 DJ/Live/伴奏等其他版本顶替原版（如原版在酷我只有 type=1 提示音时，
 * 不能被同歌手的 DJ 版代替），兜底不到就不替换、保留原响应。
 *
 * 跨歌手兜底（info.allowCrossArtist，仅在严格+宽松全部失败后由 match 最后一轮触发）：
 * 网易云存在条目歌手与音源库不一致（如合集标错歌手/翻唱），该歌手在音源库查不到时，
 * 仅接受「歌名全名一致 + 版本一致 + 双方时长差 ≤2s」的不同歌手候选（无时长信息不接受），
 * 否则同名不同歌手的翻唱仍会被剔除。
 *
 * 出口：默认导出 select(list, info) 取最佳候选（无合格候选返回 undefined）；
 * 附加 select.rank(list, info) 返回按得分排序的候选数组（酷我逐个 track 用）与 ENABLE_FLAC。
 */
'use strict';

// 归一化名称：仅保留字母/数字/汉字，忽略空格与标点
const normalizeName = (name) =>
	(name || '').toString().toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');

// 取主标题：去掉括号内的说明（如「(电视剧《…》插曲)」「(DJ 阿乐版)」）
const baseName = (name) =>
	normalizeName((name || '').toString().replace(/[（(].*?[）)]/g, ' '));

// 版本修饰词分类：命中任一分类即视为对应版本（原曲名自带同样的词时两边一致，不受影响）
const VERSION_PATTERNS = [
	['live', /\blive\b|现场|演唱会|巡回|音乐会|unplugged|不插电/],
	['dj', /(^|[^a-z])dj([^a-z]|$)|remix|混音|舞曲|慢摇|电音|串烧|mashup/],
	['instrumental', /伴奏|纯音乐|instrumental|karaoke|消音/],
	['cover', /翻唱|cover|翻自|改编/],
	['short', /片段|剪辑|铃声|试听|高潮版|副歌版|15秒|30秒/],
	['speed', /加速|降速|变速|倍速|0\.8x|0\.9x|1\.1x|1\.2x|1\.5x/],
];

// 抽取版本标签：tags 为命中分类版本词（来自歌名/专辑名/咪咕 tags），
// extra 为歌名括号内未归类的「xx版」（如「男版」「宿命版」），仅从歌名提取
const extractVersion = (nameText, extraText) => {
	const content = ((nameText || '') + ' ' + (extraText || ''))
		.toString()
		.toLowerCase();
	const tags = new Set();
	for (const [tag, pattern] of VERSION_PATTERNS) {
		if (pattern.test(content)) tags.add(tag);
	}
	const extra = new Set();
	const nameContent = (nameText || '').toString().toLowerCase();
	const brackets = (nameContent.match(/[（(][^）)]*[）)]/g) || []).join(' ');
	const words = brackets.match(/[\u4e00-\u9fa5]{1,6}版/g) || [];
	for (const word of words) {
		if (!VERSION_PATTERNS.some(([, pattern]) => pattern.test(word))) {
			extra.add(word);
		}
	}
	return { tags, extra };
};

// 版本的额外文本：咪咕 tags（Live版/录音室版/翻唱…）+ 专辑名（如「…世界巡回演唱会」= live，
// QQ 等源直播版歌名不带 (Live)，只体现在专辑名）；仅参与分类版本词判定
const versionText = (song) =>
	[
		Array.isArray(song.tags) ? song.tags.join(' ') : song.tags || '',
		song.album && song.album.name,
	]
		.filter(Boolean)
		.join(' ');

// 版本是否一致（严格与宽松模式都校验；仅比较已分类版本词；双方都没有分类版本词时
// 才比较「xx版」差异，这样「DJ版」与「DJ阿乐版」之间不互相排斥，
// 「原版」与「男版」「吉他版」仍会区分）
const isVersionMatched = (song, info) => {
	const target = extractVersion(info.name, info.album && info.album.name);
	const candidate = extractVersion(song.name, versionText(song));
	if (target.tags.size !== candidate.tags.size) return false;
	for (const tag of target.tags) {
		if (!candidate.tags.has(tag)) return false;
	}
	if (target.tags.size === 0 && candidate.tags.size === 0) {
		if (target.extra.size !== candidate.extra.size) return false;
		for (const word of target.extra) {
			if (!candidate.extra.has(word)) return false;
		}
	}
	return true;
};

// 歌名是否匹配（支持网易云别名 alias；候选与目标主标题一致或全名一致）
const isNameMatched = (song, info) => {
	const songFull = normalizeName(song.name);
	if (!songFull) return false;
	const songBase = baseName(song.name);
	const names = [info.name]
		.concat(Array.isArray(info.alias) ? info.alias : [])
		.filter(Boolean);
	for (const name of names) {
		const nameFull = normalizeName(name);
		if (!nameFull) continue;
		if (nameFull === songFull) return true;
		const nameBase = baseName(name);
		if (nameBase && songBase && nameBase === songBase) return true;
	}
	return false;
};

// 归一化歌手名（兼容 artists 为数组、单个对象或缺失）
const normalizeArtists = (artists) => {
	const list = Array.isArray(artists) ? artists : artists ? [artists] : [];
	return list.map((artist) => normalizeName(artist && artist.name)).filter(Boolean);
};

// 歌手匹配：2=目标歌手全部匹配，1=部分匹配，0=完全不匹配，-1=任一方无歌手信息
const matchArtist = (song, info) => {
	const targets = normalizeArtists(info.artists);
	const names = normalizeArtists(song.artists);
	if (targets.length === 0 || names.length === 0) return -1;
	const matched = targets.filter((target) =>
		names.some((name) => name.includes(target) || target.includes(name))
	);
	if (matched.length === targets.length) return 2;
	return matched.length > 0 ? 1 : 0;
};

// 时长匹配：2=≤2s，1=≤5s，0=≤10s，-2=差异过大，-1=无时长信息
const matchDuration = (song, info) => {
	if (!song.duration || !info.duration) return -1;
	const diff = Math.abs(song.duration - info.duration);
	if (diff <= 2e3) return 2;
	if (diff <= 5e3) return 1;
	if (diff <= 1e4) return 0;
	return -2;
};

// 专辑匹配（加分项）：2=一致，1=互相包含
const matchAlbum = (song, info) => {
	const target = normalizeName(info.album && info.album.name);
	const name = normalizeName(song.album && song.album.name);
	if (!target || !name) return 0;
	if (target === name) return 2;
	if (target.length > 1 && name.length > 1 && (target.includes(name) || name.includes(target)))
		return 1;
	return 0;
};

// 候选打分：不匹配返回 null；得分越高越可信
const scoreSong = (song, info) => {
	if (!isNameMatched(song, info)) return null;
	if (!isVersionMatched(song, info)) return null;
	const artist = matchArtist(song, info);
	if (artist === 0) {
		// 跨歌手兜底（info.allowCrossArtist）：仅接受歌名全名一致且双方时长差 ≤2s 的候选，
		// 无时长信息的候选（如咪咕）不接受，避免用同名翻唱顶替原曲
		if (
			!info.allowCrossArtist ||
			normalizeName(song.name) !== normalizeName(info.name) ||
			matchDuration(song, info) !== 2
		) {
			return null;
		}
	}
	const duration = matchDuration(song, info);
	if (duration === -2 && !info.loose) return null;
	const album = matchAlbum(song, info);

	let score = 100;
	if (artist > 0) score += artist * 15;
	if (duration > 0) score += duration * 5;
	score += album * 5;
	if (normalizeName(song.name) === normalizeName(info.name)) score += 5;
	return score;
};

// 返回按得分降序排列的合格候选（同分保持搜索结果原顺序）
const rank = (list, info) => {
	if (!Array.isArray(list) || list.length === 0) return [];
	const result = [];
	for (let i = 0; i < list.length; i++) {
		const score = scoreSong(list[i], info);
		if (score !== null) result.push({ song: list[i], index: i, score });
	}
	result.sort((a, b) => b.score - a.score || a.index - b.index);
	return result.map((item) => item.song);
};

const select = (list, info) => rank(list, info)[0];

select.rank = rank;
select.ENABLE_FLAC = (process.env.ENABLE_FLAC || '').toLowerCase() === 'true';

module.exports = select;

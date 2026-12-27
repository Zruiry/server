const insure = require('./insure');
const select = require('./select');
const request = require('../request');
const { getManagedCacheStorage } = require('../cache');

const headers = {
	origin: 'https://h5.nf.migu.cn',
	referer: 'https://h5.nf.migu.cn/',
	ua: 'Android_migu',
	version: '6.8.8',
	aversionid: process.env.MIGU_COOKIE || '',
	channel: '014021I',
	subchannel: '014021I',
};

const format = (song) => {
	const album = (song.albums || [])[0] || {};
	return {
		id: song.id,
		name: song.name,
		album: { id: album.id, name: album.name },
		artists: (song.singers || []).map(({ id, name }) => ({ id, name })),
		// 咪咕搜索结果带版本标签（Live版/录音室版/翻唱…），供 select 判定版本
		tags: song.tags || [],
	};
};

const search = (info) => {
	const url =
		'https://c.musicapp.migu.cn/v1.0/content/search_all.do?' +
		new URLSearchParams({
			text: info.keyword,
			pageNo: 1,
			pageSize: 20,
			isCopyright: 1,
			sort: 1,
			searchSwitch: JSON.stringify({
				song: 1,
				album: 0,
				singer: 0,
				tagSong: 1,
				mvSong: 0,
				bestShow: 1,
			}),
		});

	return request('GET', url, headers)
		.then((response) => response.json())
		.then((jsonBody) => {
			const list = (((jsonBody || {}).songResultData || {}).result || [])
				.filter((song) => song && song.id)
				.map(format);
			if (list.length === 0) return Promise.reject();
			return list;
		});
};

const single = (id, format) => {
	const url =
		'https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.4?' +
		'netType=01&resourceType=E&songId=' +
		encodeURIComponent(id.toString()) +
		'&toneFlag=' +
		format;

	return request('GET', url, {
		channel: '014000D',
		token: '',
		aversionid: headers.aversionid,
	})
		.then((response) => response.json())
		.then((jsonBody) => {
			const { audioFormatType, url: playUrl } = jsonBody.data || {};
			return audioFormatType === format && playUrl
				? playUrl
				: Promise.reject();
		});
};

const track = (id) =>
	Promise.all(
		['ZQ24', 'SQ', 'HQ', 'PQ']
			.slice(select.ENABLE_FLAC ? 0 : 2)
			.map((format) => single(id, format).catch(() => null))
	)
		.then((result) => result.find((url) => url) || Promise.reject())
		.catch(() => insure().migu.track(id));

const cs = getManagedCacheStorage('provider/migu');

// 候选筛选与排序统一交给 select.rank（歌名 + 版本 + 歌手 + 专辑打分，详见 unblock-patch/select.js）；
// 咪咕搜索结果无时长字段，无合格候选时返回 reject，交给后面的音源匹配
const check = (info) =>
	cs.cache(info, () => search(info))
		.then((list) => {
			const matched = select.rank(list, info)[0];
			return matched ? matched.id : Promise.reject();
		})
		.then(track);

module.exports = { check, track };

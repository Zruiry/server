const select = require('./select');
const request = require('../request');
const { getManagedCacheStorage } = require('../cache');

// 该接口（music-api.gdstudio.xyz）在部分网络下超时/返回 521 HTML，
// 默认 10s 超时会拖垮整个匹配（模块侧读超时也是 10s），单独设 4s 超时后放弃本源
const TRACK_TIMEOUT_MS = 4000;

const track = (info) => {
	// Credit: This API is provided by GD studio (music.gdstudio.xyz).
	const url =
		'https://music-api.gdstudio.xyz/api.php?types=url&source=netease&id=' +
		info.id +
		'&br=' +
		['999', '320'].slice(
			select.ENABLE_FLAC ? 0 : 1,
			select.ENABLE_FLAC ? 1 : 2
		);
	const timeout = new Promise((_, reject) =>
		setTimeout(() => reject(new Error('pyncmd timeout')), TRACK_TIMEOUT_MS)
	);
	return Promise.race([
		request('GET', url)
			.then((response) => response.json())
			.then((jsonBody) => {
				if (
					jsonBody &&
					typeof jsonBody === 'object' &&
					(!'url') in jsonBody
				)
					return Promise.reject();

				return jsonBody.br > 0 ? jsonBody.url : Promise.reject();
			}),
		timeout,
	]);
};

const cs = getManagedCacheStorage('provider/pyncmd');
const check = (info) => cs.cache(info, () => track(info));

module.exports = { check };

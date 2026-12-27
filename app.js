#!/usr/bin/env node

// DOLBY_IPV6_FIRST_PATCH: 设备端 Node 无 happy-eyeballs，让 dns.lookup 优先返回 IPv6
(function () {
	var dns = require('dns');
	var orig = dns.lookup;
	dns.lookup = function (host, options, callback) {
		if (typeof options === 'function') {
			callback = options;
			options = {};
		}
		var opts = typeof options === 'number' ? { family: options } : Object.assign({}, options);
		orig.call(dns, host, Object.assign({}, opts, { all: true }), function (err, list) {
			if (err) return callback(err);
			var sorted = list.slice().sort(function (a, b) {
				return (b.family === 6 ? 1 : 0) - (a.family === 6 ? 1 : 0);
			});
			if (opts.all) return callback(null, sorted);
			return callback(null, sorted[0].address, sorted[0].family);
		});
	};
})();
require('./src/bootstrap')('app');

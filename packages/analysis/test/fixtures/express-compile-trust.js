/**
 * Frozen excerpt of Express `lib/utils.js` compileTrust (lines 194–214).
 * Provenance: github.com/expressjs/express — local checkout sibling
 * `/Users/yasse.rmembreno/dev/express` as of CoreLive semantic hardening.
 * Do not invent proxyaddr return types from this fixture alone.
 */
exports.compileTrust = function(val) {
  if (typeof val === 'function') return val;

  if (val === true) {
    // Support plain true/false
    return function(){ return true };
  }

  if (typeof val === 'number') {
    // Support trusting hop count
    return function(a, i){ return i < val };
  }

  if (typeof val === 'string') {
    // Support comma-separated values
    val = val.split(',')
      .map(function (v) { return v.trim() })
  }

  return proxyaddr.compile(val || []);
}

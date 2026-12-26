// A Pages pattern: "*" matches anything (slashes included), ":name" one segment.
function patternRegExp(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      source += '.*';
    } else if (ch === ':' && /[A-Za-z]/.test(pattern[i + 1] || '')) {
      let j = i + 1;
      while (j < pattern.length && /\w/.test(pattern[j])) j += 1;
      source += '[^/]+';
      i = j - 1;
    } else {
      source += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

function matchPattern(pattern, pathname) {
  return patternRegExp(pattern).test(pathname);
}

module.exports = { matchPattern };

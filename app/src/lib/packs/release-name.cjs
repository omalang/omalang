"use strict";

/**
 * A release version is one path segment shared by the runtime and build tools.
 * @param {unknown} value
 * @returns {value is string}
 */
function isReleaseVersion(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
}

module.exports = { isReleaseVersion };

'use strict';

const path = require('node:path');

/**
 * True when `candidate` is `root` itself or inside it. Both paths should
 * already be absolute and, for symlink safety, realpath-resolved by the
 * caller — a lexical check alone lets a symlink inside the workspace
 * point outside it.
 */
function isInside(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  // Drive roots (D:\) and filesystem root already end with a separator.
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  return resolved === resolvedRoot || resolved.startsWith(prefix);
}

module.exports = { isInside };

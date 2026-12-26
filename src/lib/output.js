'use strict';

/**
 * Output accumulator with a hard in-memory cap applied as data arrives,
 * not after the process ends. A command printing gigabytes must not grow
 * the main process without bound; excess output is discarded and the
 * truncation is reported in the final text.
 */
function createCappedOutput(limit = 512_000) {
  let text = '';
  let truncated = false;
  let total = 0;
  return {
    push(chunk) {
      const value = String(chunk);
      total += value.length;
      if (text.length >= limit) {
        truncated = true;
        return;
      }
      const room = limit - text.length;
      if (value.length > room) truncated = true;
      text += value.slice(0, room);
    },
    get truncated() { return truncated; },
    get total() { return total; },
    toString() {
      return truncated ? `${text}\n…output truncated at ${limit} chars (${total} received)…` : text;
    },
  };
}

module.exports = { createCappedOutput };

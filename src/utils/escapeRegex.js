// Turns user search text into plain text, so characters like . * ( )
// are matched literally instead of acting as search patterns.
module.exports = function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

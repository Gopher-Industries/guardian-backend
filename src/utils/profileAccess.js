const User = require('../models/User');
const { getRequesterScope } = require('../middleware/requireOrgMember');
const { userListFields } = require('./userFields');

// True only if every value is plain text (or was not sent). A query string
// like email[$regex]=^a arrives as an object, which MongoDB would treat as
// a search pattern instead of an exact match, letting someone guess values
// one letter at a time.
function isPlainText(...values) {
  return values.every((value) => value === undefined || typeof value === 'string');
}

// Decides what a single profile lookup may return.
// - Your own profile: unchanged (everything except the password hash).
// - Someone else's: only if they have the expected role and are in your
//   organisation. Admins get staff details, others get name, ID and role.
// Returns null if the caller may not see this profile. Callers reply 404
// in every such case, so emails and IDs cannot be probed.
// True if the value is a 24-character database ID. Mongoose's own check also
// accepts some 12-character strings, so a strict pattern is used instead.
function isValidId(value) {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

async function resolveProfileAccess(req, query, expectedRole) {
  if (!isPlainText(...Object.values(query))) return null;

  const target = await User.findOne(query).select('_id role').populate('role', 'name').lean();
  if (!target) return null;

  if (String(target._id) === String(req.user._id)) {
    return { userId: target._id, fields: '-password_hash -__v', details: true, orgIds: null };
  }

  if (String(target.role?.name || '').toLowerCase() !== expectedRole) return null;

  const scope = await getRequesterScope(req.user._id);
  if (!scope) return null;

  const inSameOrg = scope.staffIds.some((id) => String(id) === String(target._id));
  if (!inSameOrg) return null;

  return { userId: target._id, fields: userListFields(scope.isAdmin), details: scope.isAdmin, orgIds: scope.orgIds };
}

module.exports = { resolveProfileAccess, isPlainText, isValidId };

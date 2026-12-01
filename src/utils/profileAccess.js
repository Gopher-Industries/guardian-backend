const User = require('../models/User');
const { getRequesterScope } = require('../middleware/requireOrgMember');
const { userListFields } = require('./userFields');

// Decides what a single profile lookup may return.
// - Your own profile: unchanged (everything except the password hash).
// - Someone else's: only if they have the expected role and are in your
//   organisation. Admins get staff details, others get name, ID and role.
// Returns null if the caller may not see this profile. Callers reply 404
// in every such case, so emails and IDs cannot be probed.
async function resolveProfileAccess(req, query, expectedRole) {
  const target = await User.findOne(query).select('_id role').populate('role', 'name').lean();
  if (!target) return null;

  if (String(target._id) === String(req.user._id)) {
    return { userId: target._id, fields: '-password_hash -__v', details: true };
  }

  if (String(target.role?.name || '').toLowerCase() !== expectedRole) return null;

  const scope = await getRequesterScope(req.user._id);
  if (!scope) return null;

  const inSameOrg = scope.staffIds.some((id) => String(id) === String(target._id));
  if (!inSameOrg) return null;

  return { userId: target._id, fields: userListFields(scope.isAdmin), details: scope.isAdmin };
}

module.exports = { resolveProfileAccess };

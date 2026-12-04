const User = require('../models/User');
const Organization = require('../models/Organization');
const { getUserOrganizationIds } = require('../services/orgMembershipService');

// Works out a user's role and organisations from their own account in the
// database (never from the request), using the shared membership rules.
// Returns null if they do not belong to any organisation.
async function getRequesterScope(userId) {
  const orgIds = await getUserOrganizationIds(userId);
  if (orgIds.length === 0) return null;

  const user = await User.findById(userId).select('role').populate('role', 'name').lean();
  if (!user) return null;

  // Everyone on the staff list of any of the caller's organisations,
  // without duplicates.
  const orgs = await Organization.find({ _id: { $in: orgIds } }).select('staff').lean();
  const staffIds = [...new Set(orgs.flatMap((org) => (org.staff || []).map(String)))];

  const roleName = String(user.role?.name || '').toLowerCase();
  return {
    orgIds,
    staffIds,
    roleName,
    isAdmin: roleName === 'admin',
  };
}

// Middleware: blocks callers who do not belong to an organisation and saves
// their scope on req.scope. Run after verifyToken.
async function requireOrgMember(req, res, next) {
  try {
    const scope = await getRequesterScope(req.user._id);
    if (!scope) {
      return res.status(403).json({ message: 'You must belong to an organisation to view staff.' });
    }
    req.scope = scope;
    return next();
  } catch (err) {
    return res.status(500).json({ message: 'Failed to check organisation', details: err.message });
  }
}

module.exports = requireOrgMember;
module.exports.getRequesterScope = getRequesterScope;

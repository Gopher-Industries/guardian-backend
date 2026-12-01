const User = require('../models/User');
const Organization = require('../models/Organization');

// Works out a user's role and organisation from their own account in the
// database (never from the request). Returns null if they do not belong
// to an organisation.
async function getRequesterScope(userId) {
  const user = await User.findById(userId).select('role').populate('role', 'name').lean();
  if (!user) return null;

  // Staff are listed in org.staff; an admin may also be the org creator.
  const org = await Organization.findOne({
    $or: [{ staff: user._id }, { createdBy: user._id }],
  }).select('_id staff').lean();
  if (!org) return null;

  const roleName = String(user.role?.name || '').toLowerCase();
  return {
    orgId: org._id,
    staffIds: org.staff || [],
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

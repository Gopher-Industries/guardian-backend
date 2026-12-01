const User = require('../models/User');
const Organization = require('../models/Organization');

// Works out the caller's role and organisation from their own account in
// the database (never from the request), and blocks callers who do not
// belong to an organisation. Run after verifyToken.
async function requireOrgMember(req, res, next) {
  try {
    const user = await User.findById(req.user._id).select('role').populate('role', 'name').lean();
    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }

    // Staff are listed in org.staff; an admin may also be the org creator.
    const org = await Organization.findOne({
      $or: [{ staff: user._id }, { createdBy: user._id }],
    }).select('_id staff').lean();

    if (!org) {
      return res.status(403).json({ message: 'You must belong to an organisation to view staff.' });
    }

    const roleName = String(user.role?.name || '').toLowerCase();
    req.scope = {
      orgId: org._id,
      staffIds: org.staff || [],
      roleName,
      isAdmin: roleName === 'admin',
    };
    return next();
  } catch (err) {
    return res.status(500).json({ message: 'Failed to check organisation', details: err.message });
  }
}

module.exports = requireOrgMember;

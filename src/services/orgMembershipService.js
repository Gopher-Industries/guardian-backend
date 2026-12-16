const User = require('../models/User');
const Organization = require('../models/Organization');

// Shared organisation membership rules, so staff lists, profile lookups and
// patient access all agree on who belongs to which organisation.
// Same rules as getUserOrganizationIds in the patient access work (PR #148):
// - Admins belong to the organisations they created.
// - Doctors belong to organisations whose staff list includes them, or the
//   organisation on their own account.
// - Nurses and caretakers: the same as doctors, but only once approved.
// - Disabled organisations (active: false) never count.
// Returns a list of organisation ID strings (empty if none).
async function getUserOrganizationIds(userId) {
  const user = await User.findById(userId)
    .populate('role', 'name')
    .select('organization approvalStatus role')
    .lean();

  if (!user) {
    return [];
  }

  const roleName = user.role?.name?.toLowerCase();

  const organizationConditions = [
    { createdBy: userId }
  ];

  const requiresApproval = ['nurse', 'caretaker'].includes(roleName);
  const isApprovedMember =
    !requiresApproval || user.approvalStatus === 'approved';

  if (isApprovedMember && ['nurse', 'caretaker', 'doctor'].includes(roleName)) {
    organizationConditions.push({ staff: userId });
    // Only match on the account's organisation when it is actually set.
    if (user.organization) {
      organizationConditions.push({ _id: user.organization });
    }
  }

  const organizations = await Organization.find({
    active: { $ne: false },
    $or: organizationConditions
  })
    .select('_id')
    .lean();

  return organizations.map((organization) =>
    organization._id.toString()
  );
}

module.exports = { getUserOrganizationIds };

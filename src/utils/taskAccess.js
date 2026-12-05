const Organization = require('../models/Organization');
const Patient = require('../models/Patient');
const User = require('../models/User');

const isObjectId = value =>
  typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

const sameId = (a, b) =>
  a != null && b != null && String(a) === String(b);

function linkedTo(org, userId) {
  return sameId(org.createdBy, userId) ||
    (org.staff || []).some(id => sameId(id, userId));
}

async function getTaskOrganizationScope(req) {
  const user = await User.findById(req.user._id)
    .select('_id role organization')
    .populate('role', 'name')
    .lean();

  if (!user) {
    return {
      ok: false,
      status: 401,
      message: 'Authenticated user not found'
    };
  }

  const requested = req.query?.orgId;

  if (requested !== undefined && !isObjectId(requested)) {
    return {
      ok: false,
      status: 400,
      message: 'Invalid orgId format'
    };
  }

  const organizations = await Organization.find({
    active: { $ne: false },
    $or: [
      { _id: user.organization || null },
      { createdBy: user._id },
      { staff: user._id }
    ]
  }).select('_id createdBy staff').lean();

  const selected = requested === undefined
    ? organizations
    : organizations.filter(org =>
        sameId(org._id, requested.toLowerCase()));

  if (!selected.length) {
    return {
      ok: false,
      status: 403,
      message: 'No authorised organisation'
    };
  }

  const orgIds = selected.map(org => org._id);

  const linkedIds = selected.flatMap(org => [
    org.createdBy,
    ...(org.staff || [])
  ]).filter(Boolean);

  const staff = await User.find({
    $or: [
      { organization: { $in: orgIds } },
      { _id: { $in: linkedIds } }
    ]
  }).select('_id organization').lean();

  // Patientless tasks require an unambiguous
  // organisation through the assignment.
  const fallbackIds = staff
    .filter(member => !member.organization)
    .map(member => member._id);

  const fallbackOrgs = fallbackIds.length
    ? await Organization.find({
        $or: [
          { createdBy: { $in: fallbackIds } },
          { staff: { $in: fallbackIds } }
        ]
      }).select('_id createdBy staff').lean()
    : [];

  const patientIds = [];
  const staffIds = new Set();
  const clauses = [];

  for (const org of selected) {
    const patients = await Patient.find({
      organization: org._id,
      isDeleted: { $ne: true }
    }).distinct('_id');

    const members = staff.filter(member =>
      sameId(member.organization, org._id) ||
      linkedTo(org, member._id));

    const memberIds = members.map(member => member._id);

    const assignmentOwners = members.filter(member => {
      if (member.organization) {
        return sameId(member.organization, org._id);
      }

      const matches = fallbackOrgs.filter(candidate =>
        linkedTo(candidate, member._id));

      return matches.length === 1 &&
        sameId(matches[0]._id, org._id);
    }).map(member => member._id);

    patientIds.push(...patients);
    memberIds.forEach(id => staffIds.add(String(id)));

    const optionalMembers = [null, ...memberIds];

    clauses.push({
      $and: [
        {
          $or: [
            { patient: { $in: patients } },
            {
              patient: null,
              $or: [
                { assignee: { $in: assignmentOwners } },
                {
                  assignee: null,
                  nurse_id: { $in: assignmentOwners }
                },
                {
                  assignee: null,
                  nurse_id: null,
                  caretaker: { $in: assignmentOwners }
                }
              ]
            }
          ]
        },
        { assignee: { $in: optionalMembers } },
        { nurse_id: { $in: optionalMembers } },
        { caretaker: { $in: optionalMembers } },
        { setBy: { $in: optionalMembers } },
        {
          relatedStaff: {
            $not: {
              $elemMatch: { $nin: memberIds }
            }
          }
        }
      ]
    });
  }

  return {
    ok: true,
    filter: { $or: clauses },
    organizationIds: orgIds,
    patientIds,
    staffIds: [...staffIds],
    roleName: String(user.role?.name || '').toLowerCase()
  };
}

module.exports = {
  getTaskOrganizationScope,
  isObjectId,
  sameId
};

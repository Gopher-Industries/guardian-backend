const Organization = require('../models/Organization');
const Patient = require('../models/Patient');
const User = require('../models/User');
const Task = require('../models/Task');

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
  const organizationScopes = [];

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

    organizationScopes.push({
      id: org._id,
      patientIds: patients,
      staffIds: memberIds,
      assignmentOwners
    });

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
    organizationScopes,
    patientIds,
    staffIds: [...staffIds],
    roleName: String(user.role?.name || '').toLowerCase()
  };
}

function denied(status, message) {
  return { ok: false, status, message };
}

async function getTaskWriteScope(req, allowedRoles) {
  const scope = await getTaskOrganizationScope(req);
  if (!scope.ok) return scope;
  if (!allowedRoles.includes(scope.roleName)) {
    return denied(403, 'You do not have permission to change tasks');
  }
  return scope;
}

// Validate client-supplied IDs before sending them to a database query.
function validateTaskWriteIds(body, fields) {
  for (const field of fields) {
    const value = body[field];
    if (value !== undefined && value !== null && value !== '' && !isObjectId(value)) {
      return denied(400, 'Invalid ' + field + ' format');
    }
  }
  return { ok: true };
}

const containsId = (ids, value) =>
  value != null && ids.some(id => String(id) === String(value).toLowerCase());

// A patient determines the organisation; otherwise the primary assignee
// (including the legacy fallback) must have an unambiguous organisation.
// All linked users must belong to that SAME organisation, not the union
// of the caller's organisations.
function validateTaskWriteLinks(scope, task, { organizationId, extraStaff = [] } = {}) {
  const assignee = task.assignee || task.nurse_id || task.caretaker;
  if (!assignee) return denied(400, 'A task must have one assignee');

  const linkedStaff = [
    assignee, task.nurse_id, task.caretaker, task.setBy,
    ...(task.relatedStaff || []), ...extraStaff
  ].filter(value => value !== null && value !== undefined && value !== '');

  const matches = scope.organizationScopes.filter(org =>
    (!organizationId || sameId(org.id, organizationId)) &&
    (task.patient ? containsId(org.patientIds, task.patient)
      : containsId(org.assignmentOwners, assignee)) &&
    linkedStaff.every(id => containsId(org.staffIds, id))
  );

  if (matches.length !== 1) {
    return denied(403, 'Task and linked records must belong to the same authorised organisation');
  }
  return { ok: true, organizationId: matches[0].id };
}

// Load the stored task only through the B1 filter. Use its original
// organisation and link snapshot for the mutation, so a concurrent
// reassignment cannot turn a previously authorised update into a foreign write.
async function getTaskForWrite(req, taskId, allowedRoles) {
  if (!isObjectId(taskId)) return denied(400, 'Invalid taskId format');
  const scope = await getTaskWriteScope(req, allowedRoles);
  if (!scope.ok) return scope;

  const task = await Task.findOne({ $and: [{ _id: taskId }, scope.filter] })
    .select('+caretaker +nurse_id').lean();
  if (!task) return denied(404, 'Task not found');

  const access = validateTaskWriteLinks(scope, task);
  if (!access.ok) return denied(404, 'Task not found');

  const snapshot = {};
  for (const key of ['patient', 'assignee', 'nurse_id', 'caretaker', 'setBy', 'relatedStaff', 'updated_at']) {
    snapshot[key] = task[key] ?? null;
  }
  const filter = { $and: [{ _id: task._id }, scope.filter, snapshot] };
  return { ok: true, scope, task, filter, organizationId: access.organizationId };
}

module.exports = {
  getTaskOrganizationScope,
  getTaskWriteScope,
  validateTaskWriteIds,
  validateTaskWriteLinks,
  getTaskForWrite,
  isObjectId,
  sameId
};

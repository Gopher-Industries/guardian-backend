const Patient = require('../models/Patient');

// Some admin lists return each staff member's assignedPatients as plain IDs.
// This removes any patient ID that is not in the given organisations, so an
// admin never sees IDs of patients from an organisation they do not manage
// (for example, when a nurse works in two organisations).
// The response keeps the same shape: assignedPatients is still a list of IDs.
async function keepPatientIdsInOrgs(users, orgIds) {
  const allIds = users.flatMap((user) => user.assignedPatients || []);
  if (allIds.length === 0) return users;

  const allowed = await Patient.find({
    _id: { $in: allIds },
    organization: { $in: orgIds || [] },
  }).distinct('_id');
  const allowedSet = new Set(allowed.map(String));

  for (const user of users) {
    if (Array.isArray(user.assignedPatients)) {
      user.assignedPatients = user.assignedPatients.filter((id) => allowedSet.has(String(id)));
    }
  }
  return users;
}

module.exports = { keepPatientIdsInOrgs };

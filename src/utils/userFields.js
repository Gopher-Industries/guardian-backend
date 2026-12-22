// Allow-lists of User fields that list and search endpoints may return.
// Anything not named here (password hash, payroll and bank details,
// login counters, approval history) stays hidden, including any new
// field added to the User model later.

// Non-admins: only what is needed to show and pick a person.
const USER_PUBLIC_FIELDS = '_id fullname role';

// Admins, for staff in their own organisation: contact and staff details.
const USER_ADMIN_LIST_FIELDS = '_id fullname email phone role organization approvalStatus assignedPatients created_at updated_at';

// Admins, for people waiting for approval. They are not members yet, so
// phone numbers and assigned patients are left out.
const USER_PENDING_LIST_FIELDS = '_id fullname email role organization approvalStatus created_at updated_at';

// Picks the right list for the caller.
function userListFields(isAdmin) {
  return isAdmin ? USER_ADMIN_LIST_FIELDS : USER_PUBLIC_FIELDS;
}

// Populate options for a staff member's assigned patients.
// With orgIds, only patients in those organisations are included, so an
// admin never sees patients from an organisation they do not manage
// (for example, when a nurse works in two organisations).
// Without orgIds (a user viewing their own profile), all are included.
function assignedPatientsInScope(select, orgIds) {
  const options = { path: 'assignedPatients', select };
  if (orgIds) options.match = { organization: { $in: orgIds } };
  return options;
}

module.exports = {
  USER_PUBLIC_FIELDS,
  USER_ADMIN_LIST_FIELDS,
  USER_PENDING_LIST_FIELDS,
  userListFields,
  assignedPatientsInScope,
};

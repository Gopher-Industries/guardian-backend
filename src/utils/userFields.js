// Allow-lists of User fields that list and search endpoints may return.
// Anything not named here (password hash, payroll and bank details,
// login counters, approval history) stays hidden, including any new
// field added to the User model later.

// Non-admins: only what is needed to show and pick a person.
const USER_PUBLIC_FIELDS = '_id fullname role';

// Admins, for staff in their own organisation: contact and staff details.
const USER_ADMIN_LIST_FIELDS = '_id fullname email phone role organization approvalStatus assignedPatients created_at updated_at';

// Picks the right list for the caller.
function userListFields(isAdmin) {
  return isAdmin ? USER_ADMIN_LIST_FIELDS : USER_PUBLIC_FIELDS;
}

module.exports = {
  USER_PUBLIC_FIELDS,
  USER_ADMIN_LIST_FIELDS,
  userListFields,
};

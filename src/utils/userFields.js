// Allow-lists of User fields that list and search endpoints may return.
// Anything not named here (password hash, payroll and bank details,
// login counters, approval history) stays hidden, including any new
// field added to the User model later.

// Staff directory views: nurse list, caretaker list.
const USER_DIRECTORY_FIELDS = '_id fullname email role organization assignedPatients created_at updated_at';

// Admin staff management views: also needs contact number and approval status.
const USER_ADMIN_LIST_FIELDS = '_id fullname email phone role organization approvalStatus created_at updated_at';

module.exports = {
  USER_DIRECTORY_FIELDS,
  USER_ADMIN_LIST_FIELDS
};

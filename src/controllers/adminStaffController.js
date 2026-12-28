'use strict';

const mongoose = require('mongoose'); 
const User = require('../models/User');
const Role = require('../models/Role');
const { ensureUserWithRole } = require('../services/userService');
const { findAdminOrg, listAdminOrgIds, addUserToOrgStaff, removeUserFromOrgStaff } = require('../services/orgService');
const { USER_ADMIN_LIST_FIELDS, USER_PENDING_LIST_FIELDS } = require('../utils/userFields');
const { keepPatientIdsInOrgs } = require('../utils/patientScope');

/**
 * @swagger
 * tags:
 *   - name: AdminStaff
 *     description: Administrative endpoints for managing organization staff and approval workflows
 */

/* ---------------------------------------------------------------------- */
/**
 * @swagger
 * /api/v1/admin/staff:
 *   get:
 *     summary: List staff members for the admin's organization
 *     description: Returns a paginated list of staff members linked to the selected organization, with optional filtering by role and search keyword.
 *     tags: [AdminStaff]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: orgId
 *         required: false
 *         description: Optional organization ID when the admin manages multiple organizations
 *         schema:
 *           type: string
 *       - in: query
 *         name: role
 *         required: false
 *         description: Filter staff by role
 *         schema:
 *           type: string
 *           enum: [nurse, doctor]
 *       - in: query
 *         name: q
 *         required: false
 *         description: Search by full name or email address (case-insensitive)
 *         schema:
 *           type: string
 *       - in: query
 *         name: page
 *         required: false
 *         description: Page number
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *       - in: query
 *         name: limit
 *         required: false
 *         description: Number of records per page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 10
 *     responses:
 *       200:
 *         description: Staff list returned successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required:
 *                 - staff
 *                 - pagination
 *               properties:
 *                 staff:
 *                   type: array
 *                   items:
 *                     type: object
 *                     required:
 *                       - _id
 *                       - fullname
 *                       - email
 *                     properties:
 *                       _id:
 *                         type: string
 *                         example: "66ef5c2a9f3a1d0012ab34cd"
 *                       fullname:
 *                         type: string
 *                         example: "Ava Patel"
 *                       email:
 *                         type: string
 *                         example: "ava@example.com"
 *                       role:
 *                         type: object
 *                         properties:
 *                           _id:
 *                             type: string
 *                             example: "66ef5c2a9f3a1d0012ab34aa"
 *                           name:
 *                             type: string
 *                             example: "nurse"
 *                       organization:
 *                         type: object
 *                         properties:
 *                           _id:
 *                             type: string
 *                             example: "66ef5c2a9f3a1d0012ab34bb"
 *                           name:
 *                             type: string
 *                             example: "Guardian Health Org"
 *                 pagination:
 *                   type: object
 *                   required:
 *                     - total
 *                     - page
 *                     - pages
 *                     - limit
 *                   properties:
 *                     total:
 *                       type: integer
 *                       example: 42
 *                     page:
 *                       type: integer
 *                       example: 1
 *                     pages:
 *                       type: integer
 *                       example: 5
 *                     limit:
 *                       type: integer
 *                       example: 10
 *       404:
 *         description: Organization not found for the authenticated admin
 *       500:
 *         description: Internal server error while retrieving staff
 */
exports.listStaff = async (req, res) => {
  try {
    const { orgId, role, q, page = 1, limit = 10 } = req.query;
    const org = await findAdminOrg(req.user._id, orgId);
    if (!org) return res.status(404).json({ message: 'Organization not found for admin' });

    const p = parseInt(page, 10);
    const l = Math.min(100, parseInt(limit, 10));

    const baseFilter = { _id: { $in: org.staff } };

    if (q) {
      baseFilter.$or = [
        { fullname: new RegExp(q, 'i') },
        { email: new RegExp(q, 'i') }
      ];
    }

    let roleFilter = {};
    if (role) {
      const roleDoc = await Role.findOne({ name: role.toLowerCase() }).lean();
      if (roleDoc) roleFilter.role = roleDoc._id;
      else {
        return res.status(200).json({
          staff: [],
          pagination: { total: 0, page: p, pages: 0, limit: l }
        });
      }
    }

    const filter = { ...baseFilter, ...roleFilter };

    const [staff, total] = await Promise.all([
      User.find(filter)
        .select(USER_ADMIN_LIST_FIELDS)
        .populate('role', 'name')
        .populate('organization', 'name')
        .sort({ fullname: 1 })
        .skip((p - 1) * l)
        .limit(l)
        .lean(),
      User.countDocuments(filter)
    ]);
    // This list is for one organisation (and the roster page counts each
    // staff member's patients from it), so only keep that organisation's patients.
    await keepPatientIdsInOrgs(staff, [org._id]);

    res.status(200).json({
      staff,
      pagination: { total, page: p, pages: Math.ceil(total / l), limit: l }
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: 'Error listing staff', details: err.message });
  }
};

/* ---------------------------------------------------------------------- */

 
exports.addStaff = async (req, res) => {
  try {
    const { orgId } = req.query;
    const { userId } = req.body;

    const org = await findAdminOrg(req.user._id, orgId);
    if (!org) return res.status(404).json({ message: 'Organization not found for admin' });

    // Only nurse or doctor accounts can be added through this endpoint
    const nurse = await ensureUserWithRole(userId, 'nurse');
    const doctor = nurse ? null : await ensureUserWithRole(userId, 'doctor');
    const user = nurse || doctor;

    if (!user) {
      return res.status(400).json({ message: 'User must have role nurse or doctor' });
    }

    const updatedOrg = await addUserToOrgStaff(org._id, user._id);

    res.status(200).json({ message: 'Staff member added', organization: updatedOrg });
  } catch (err) {
    res.status(500).json({ message: 'Error adding staff', details: err.message });
  }
};

/* ---------------------------------------------------------------------- */
/**
 * @swagger
 * /api/v1/admin/staff/{id}/deactivate:
 *   put:
 *     summary: Remove a nurse or doctor from organization staff
 *     description: Removes the selected nurse or doctor from the organization's active staff list.
 *     tags: [AdminStaff]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: orgId
 *         required: false
 *         description: Optional organization ID when the admin manages multiple organizations
 *         schema:
 *           type: string
 *       - in: path
 *         name: id
 *         required: true
 *         description: User ID of the nurse or doctor
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Staff member removed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required:
 *                 - message
 *                 - organization
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Staff member removed"
 *                 organization:
 *                   type: object
 *                   properties:
 *                     _id:
 *                       type: string
 *                       example: "66ef5c2a9f3a1d0012ab34bb"
 *                     name:
 *                       type: string
 *                       example: "Guardian Health Org"
 *                     active:
 *                       type: boolean
 *                       example: true
 *                     staff:
 *                       type: array
 *                       items:
 *                         type: string
 *       404:
 *         description: Organization or user not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required:
 *                 - message
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "User not found"
 *       500:
 *         description: Internal server error while removing staff
 */
exports.deactivateStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const { orgId } = req.query;

    const org = await findAdminOrg(req.user._id, orgId);
    if (!org) return res.status(404).json({ message: 'Organization not found for admin' });

    const user = await User.findById(id).populate('role');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const updatedOrg = await removeUserFromOrgStaff(org._id, user._id, user.organization);

    res.status(200).json({ message: 'Staff member removed', organization: updatedOrg });
  } catch (err) {
    res.status(500).json({ message: 'Error removing staff', details: err.message });
  }
};

/* ---------------------------------------------------------------------- */

// People who need an admin's approval before they count as members.
const APPROVAL_ROLES = ['nurse', 'caretaker'];
const MAX_REASON_LENGTH = 500;

async function findApprovalRoleIds() {
  const roles = await Role.find({ name: { $in: APPROVAL_ROLES } }).select('_id').lean();
  return roles.map((role) => role._id);
}

// Whole number from the query string, kept between min and max.
function toWholeNumber(value, fallback, min, max) {
  const number = Number.parseInt(value, 10);
  if (Number.isNaN(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

// Nurses and caretakers waiting for approval in the admin's organisations.
exports.listPendingStaff = async (req, res) => {
  try {
    const { orgId } = req.query;
    if (orgId && !mongoose.isObjectIdOrHexString(orgId)) {
      return res.status(400).json({ message: 'Invalid organization ID' });
    }

    const orgIds = await listAdminOrgIds(req.user._id, orgId);
    if (orgIds.length === 0) {
      return res.status(404).json({ message: 'Organization not found for admin' });
    }

    const page = toWholeNumber(req.query.page, 1, 1, 100000);
    const limit = toWholeNumber(req.query.limit, 100, 1, 100);
    const filter = {
      organization: { $in: orgIds },
      role: { $in: await findApprovalRoleIds() },
      approvalStatus: 'pending'
    };

    const [staff, total] = await Promise.all([
      User.find(filter)
        .select(USER_PENDING_LIST_FIELDS)
        .populate('role', 'name')
        .populate('organization', 'name')
        .sort({ created_at: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter)
    ]);

    return res.status(200).json({
      staff,
      pagination: { total, page, pages: Math.ceil(total / limit), limit }
    });
  } catch (error) {
    console.error('Error listing pending staff:', error);
    return res.status(500).json({ message: 'Error listing pending staff' });
  }
};

/* ---------------------------------------------------------------------- */

// Rejects a pending request. Runs after verifyApprovalScope, which checks that
// the person is in one of the admin's organisations. Approving uses
// userController.approveUser, so there is only one approval path.
exports.updatePendingStaffStatus = async (req, res) => {
  const scope = req.approvalScope;
  if (!scope) {
    return res.status(403).json({ error: 'Approval scope is required' });
  }

  const { action, reason } = req.body || {};
  if (action !== 'reject') {
    return res.status(400).json({ error: 'action must be "reject"' });
  }

  const rejectionReason = typeof reason === 'string' ? reason.trim() : '';
  if (!rejectionReason) {
    return res.status(400).json({ error: 'A reason is required to reject a request' });
  }
  if (rejectionReason.length > MAX_REASON_LENGTH) {
    return res.status(400).json({
      error: `The reason must be ${MAX_REASON_LENGTH} characters or fewer`
    });
  }

  try {
    const now = new Date();
    // The checks are part of the update, so a request that was approved or
    // moved to another organisation in the meantime is left alone.
    const user = await User.findOneAndUpdate(
      {
        _id: scope.targetId,
        organization: scope.organizationId,
        role: { $in: await findApprovalRoleIds() },
        approvalStatus: 'pending'
      },
      {
        $set: {
          approvalStatus: 'rejected',
          rejectedBy: scope.approverId,
          rejectedAt: now,
          rejectionReason,
          updated_at: now
        }
      },
      { new: true, runValidators: true }
    ).select('fullname email approvalStatus rejectedBy rejectedAt rejectionReason');

    if (!user) {
      const target = await User.findOne({
        _id: scope.targetId,
        organization: scope.organizationId
      })
        .select('role')
        .populate('role', 'name')
        .lean();

      if (!target) {
        return res.status(404).json({ error: 'User not found in approval scope' });
      }
      if (!APPROVAL_ROLES.includes(target.role?.name?.toLowerCase())) {
        return res.status(400).json({ error: 'Only nurse or caretaker requests can be rejected' });
      }
      return res.status(400).json({ error: 'User is not pending' });
    }

    return res.status(200).json({
      message: 'Request rejected',
      user: {
        id: user._id,
        fullname: user.fullname,
        email: user.email,
        approvalStatus: user.approvalStatus,
        rejectedBy: user.rejectedBy,
        rejectedAt: user.rejectedAt,
        rejectionReason: user.rejectionReason
      }
    });
  } catch (error) {
    console.error('Error rejecting staff request:', error);
    return res.status(500).json({ error: 'Failed to reject the request' });
  }
};

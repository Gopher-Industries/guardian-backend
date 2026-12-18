const mongoose = require('mongoose');
const User = require('../models/User');
const { userListFields } = require('../utils/userFields');
const { keepPatientIdsInOrgs } = require('../utils/patientScope');
const escapeRegex = require('../utils/escapeRegex');
const Role = require('../models/Role');
const Patient = require('../models/Patient');
const Doctor = require('../models/Doctor');
const Prescription = require('../models/Prescription');
const PatientLog = require('../models/PatientLog');
const Task = require('../models/Task');
const Organization = require('../models/Organization');

const {
  assertSameOrg,
  isUserInOrg,
} = require('../services/orgService');

const asInt = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

// Age from date of birth (Patient.age is a virtual, which .lean() skips)
const calcAge = (dob) => {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - d.getFullYear();
  const m = today.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
  return age;
};

// Cache Role IDs for speed
const roleCache = {};
async function getRoleIdByName(name) {
  if (roleCache[name]) return roleCache[name];
  const role = await Role.findOne({ name }).select('_id').lean();
  if (!role) throw new Error(`Role "${name}" not found`);
  roleCache[name] = role._id.toString();
  return roleCache[name];
}

/**
 * @swagger
 * /api/v1/doctors:
 *   get:
 *     summary: Get all doctors
 *     description: Fetch a paginated list of users with role "doctor".
 *     tags: [Doctor]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by fullname or email (case-insensitive)
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 1
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           default: 20
 *         description: Results per page
 *     responses:
 *       200:
 *         description: List of doctors
 *       500:
 *         description: Server error
 */
exports.listDoctors = async (req, res) => {
  try {
    const doctorRoleId = await getRoleIdByName('doctor');
    const search = (req.query.search || '').trim();
    const page = asInt(req.query.page, 1);
    const limit = asInt(req.query.limit, 20);
    const skip = (page - 1) * limit;

    const q = { role: doctorRoleId, _id: { $in: req.scope.staffIds } };
    if (search) {
      q.$or = [
        { fullname: { $regex: escapeRegex(search), $options: 'i' } },
        ...(req.scope.isAdmin ? [{ email: { $regex: escapeRegex(search), $options: 'i' } }] : [])
      ];
    }

    const [items, total] = await Promise.all([
      User.find(q)
        .select(userListFields(req.scope.isAdmin)).populate('role', 'name')
        .sort({ fullname: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(q)
    ]);
    if (req.scope.isAdmin) await keepPatientIdsInOrgs(items, req.scope.orgIds);

    res.status(200).json({
      doctors: items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) }
    });
  } catch (err) {
    res.status(500).json({ error: 'Error fetching doctors', details: err.message });
  }
};


exports.assignDoctorToPatient = async (req, res) => {
  try {
    const { patientId } = req.params;
    const { doctorId } = req.body;

    if (!mongoose.Types.ObjectId.isValid(patientId)) {
      return res.status(400).json({ error: 'Invalid patientId' });
    }

    const patient = await Patient.findById(patientId);
    if (!patient) return res.status(404).json({ error: 'Patient not found' });

    const prevDoctorId = patient.assignedDoctor ? patient.assignedDoctor.toString() : null;

    let newDoctorId = null;
    if (doctorId !== null && doctorId !== undefined && doctorId !== '') {
      if (!mongoose.Types.ObjectId.isValid(doctorId)) {
        return res.status(400).json({ error: 'Invalid doctorId' });
      }
      const doctorRoleId = await getRoleIdByName('doctor');
      const doctor = await User.findOne({ _id: doctorId, role: doctorRoleId })
        .select('_id organization')
        .lean();

      if (!doctor) {
        return res.status(404).json({ error: 'Doctor not found or user is not a doctor' });
      }

      // Organisation-owned patients can only be assigned to doctors in that organisation.
      if (patient.organization) {
        const org = await Organization.findById(patient.organization)
          .select('_id active staff')
          .lean();

        if (
          !org ||
          !org.active ||
          (!assertSameOrg(org, doctor) && !isUserInOrg(doctor, org))
        ) {
          return res.status(400).json({
            error: 'Doctor must belong to the patient organisation'
          });
        }
      } else {
        // Independent patients can only be assigned to independent doctors.
        const doctorOrgMembership = await Organization.exists({
          staff: doctor._id
        });

        if (doctor.organization || doctorOrgMembership) {
          return res.status(400).json({
            error: 'Independent patients can only be assigned to independent doctors'
          });
        }
      }

      newDoctorId = doctorId;
    }

    // Update patient
    patient.assignedDoctor = newDoctorId || null;
    await patient.save();

    // OPTIONAL: keep User.assignedPatients mirrored on doctor User
    if (prevDoctorId && (!newDoctorId || prevDoctorId !== newDoctorId)) {
      await User.updateOne(
        { _id: prevDoctorId },
        { $pull: { assignedPatients: patient._id } }
      );
    }
    if (newDoctorId) {
      await User.updateOne(
        { _id: newDoctorId },
        { $addToSet: { assignedPatients: patient._id } }
      );
    }

    res.status(200).json({
      message: newDoctorId ? 'Doctor assigned' : 'Doctor unassigned',
      patientId: patient._id,
      doctorId: patient.assignedDoctor
    });
  } catch (err) {
    res.status(500).json({ error: 'Error assigning doctor', details: err.message });
  }
};


exports.getProfile = async (req, res) => {
  try {
    const doctorId = req.user._id;

    const user = await User.findById(doctorId)
      .select('-password_hash -__v')
      .populate('role', 'name')
      .populate('organization', 'name')
      .populate('assignedPatients', 'fullname gender dateOfBirth')
      .lean();

    if (!user) {
      return res.status(404).json({ error: 'Doctor not found' });
    }

    user.assignedPatients = (user.assignedPatients || []).map((p) => ({
      ...p,
      age: calcAge(p.dateOfBirth),
    }));

    const profile = await Doctor.findOne({ user: doctorId }).select('-__v -user').lean();

    res.status(200).json({ ...user, profile: profile || {} });
  } catch (error) {
    res.status(500).json({ error: 'Error fetching doctor profile', details: error.message });
  }
};

/**
 * @swagger
 * /api/v1/doctors/profile:
 *   put:
 *     summary: Update the logged-in doctor's profile
 *     description: >-
 *       Updates profile information for the currently authenticated doctor. The doctor is
 *       identified from the JWT — no `doctorId` is required in the body. Fields are written
 *       to two collections: `fullname` and `email` are updated on the **User** record;
 *       `specialization` and `licenseNumber` are upserted into the **Doctor** collection.
 *       The Doctor record is created automatically on the first update. Only fields included
 *       in the request body are changed; omitted fields are left as-is. Requires a valid JWT
 *       issued to a user with the **doctor** role.
 *     tags: [Doctor]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fullname:
 *                 type: string
 *                 description: Updated display name. Written to the User record.
 *                 example: "Dr. Seed"
 *               email:
 *                 type: string
 *                 description: Updated email address. Written to the User record. Must be unique.
 *                 example: "dr.seed@guardian.com"
 *               specialization:
 *                 type: string
 *                 description: Medical specialty (e.g. Geriatrics, Cardiology). Stored in the Doctor record.
 *                 example: "Geriatrics"
 *               licenseNumber:
 *                 type: string
 *                 description: >-
 *                   Medical registration number. Accepted as a free-form string for now.
 *                   TODO: implement proper format and authority validation
 *                   (e.g. verify against PRC/PMA registry or enforce a country-specific pattern).
 *                 example: "MED-2024-001"
 *           examples:
 *             full update:
 *               summary: Update all fields
 *               value:
 *                 fullname: "Dr. Seed"
 *                 email: "dr.seed@guardian.com"
 *                 specialization: "Geriatrics"
 *                 licenseNumber: "MED-2024-001"
 *             partial update:
 *               summary: Update doctor-specific fields only
 *               value:
 *                 specialization: "General Practice"
 *                 licenseNumber: "MED-2024-042"
 *     responses:
 *       200:
 *         description: Doctor profile updated successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: "Doctor profile updated successfully"
 *                 profile:
 *                   type: object
 *                   description: The updated Doctor record.
 *                   properties:
 *                     specialization:
 *                       type: string
 *                       nullable: true
 *                       example: "Geriatrics"
 *                     licenseNumber:
 *                       type: string
 *                       nullable: true
 *                       description: >-
 *                         Medical registration number. Accepted as a free-form string for now.
 *                         TODO: implement proper format and authority validation
 *                         (e.g. verify against PRC/PMA registry or enforce a country-specific pattern).
 *                       example: "MED-2024-001"
 *                     createdAt:
 *                       type: string
 *                       format: date-time
 *                     updatedAt:
 *                       type: string
 *                       format: date-time
 *       404:
 *         description: The authenticated user's doctor record was not found.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Doctor not found"
 *       409:
 *         description: The provided email is already in use by another account.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Email already in use"
 *       500:
 *         description: Unexpected server error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                 details:
 *                   type: string
 */
exports.updateProfile = async (req, res) => {
  try {
    const doctorId = req.user._id;
    const { fullname, email, specialization, licenseNumber } = req.body;

    const user = await User.findById(doctorId).select('_id').lean();
    if (!user) {
      return res.status(404).json({ error: 'Doctor not found' });
    }

    const userUpdates = {};
    if (fullname !== undefined && typeof fullname !== 'string') {
      return res.status(400).json({ error: 'fullname must be a string' });
    }
    if (email !== undefined && typeof email !== 'string') {
      return res.status(400).json({ error: 'email must be a string' });
    }

    if (fullname && fullname.trim()) userUpdates.fullname = fullname.trim();
    if (email && email.trim()) {
      const normalized = email.toLowerCase().trim();
      const conflict = await User.findOne({ email: normalized, _id: { $ne: doctorId } }).select('_id').lean();
      if (conflict) {
        return res.status(409).json({ error: 'Email already in use' });
      }
      userUpdates.email = normalized;
    }

    if (Object.keys(userUpdates).length) {
      await User.findByIdAndUpdate(doctorId, { $set: userUpdates }, { runValidators: true, context: 'query' });
    }

    // Whitelist doctor-specific fields — never allow `user` or other schema fields to be overwritten
    const doctorFields = {};
    if (specialization !== undefined) doctorFields.specialization = specialization;
    // TODO: validate licenseNumber format and verify against official registry before saving
    if (licenseNumber !== undefined) doctorFields.licenseNumber = licenseNumber;

    const profile = await Doctor.findOneAndUpdate(
      { user: doctorId },
      { $set: doctorFields },
      { new: true, upsert: true, runValidators: true, select: '-__v -user' }
    ).lean();

    res.status(200).json({
      message: 'Doctor profile updated successfully',
      profile,
    });
  } catch (error) {
    res.status(500).json({ error: 'Error updating profile', details: error.message });
  }
};

/**
 * @swagger
 * /api/v1/doctors/dashboard-summary:
 *   get:
 *     summary: Get the logged-in doctor's dashboard summary
 *     description: >-
 *       Returns a real-time snapshot of activity scoped to the authenticated doctor.
 *       Includes total and active patient counts, a full prescription status breakdown,
 *       a task breakdown (total, completed, pending, and overdue tasks across all assigned
 *       patients), and a count of care activity (patient logs) recorded against their
 *       patients in the last 7 days. Requires a valid JWT issued to a user with the
 *       **doctor** role.
 *     tags: [Doctor]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Dashboard summary fetched successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalPatients:
 *                   type: integer
 *                   description: Total patients assigned to this doctor.
 *                   example: 12
 *                 totalActivePatients:
 *                   type: integer
 *                   description: Patients assigned to this doctor who have not been deleted.
 *                   example: 10
 *                 prescriptions:
 *                   type: object
 *                   description: Breakdown of prescriptions written by this doctor.
 *                   properties:
 *                     total:
 *                       type: integer
 *                       example: 30
 *                     active:
 *                       type: integer
 *                       example: 18
 *                     completed:
 *                       type: integer
 *                       example: 9
 *                     discontinued:
 *                       type: integer
 *                       example: 3
 *                 tasks:
 *                   type: object
 *                   description: Breakdown of tasks across this doctor's assigned patients.
 *                   properties:
 *                     total:
 *                       type: integer
 *                       example: 25
 *                     completed:
 *                       type: integer
 *                       example: 14
 *                     inProgress:
 *                       type: integer
 *                       description: Tasks currently marked as in progress.
 *                       example: 3
 *                     pending:
 *                       type: integer
 *                       description: Tasks not yet started (total − completed − inProgress).
 *                       example: 5
 *                     overdue:
 *                       type: integer
 *                       description: Incomplete tasks whose due date has already passed.
 *                       example: 3
 *                 recentLogsCount:
 *                   type: integer
 *                   description: Patient log entries recorded against this doctor's patients in the last 7 days.
 *                   example: 5
 *       500:
 *         description: Unexpected server error.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                 details:
 *                   type: string
 */
exports.getDashboardSummary = async (req, res) => {
  try {
    const doctorId = req.user._id;
    const now = new Date();
    const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

    // Resolve patient IDs for this doctor — needed for task and log queries
    const patientIds = await Patient.find({ assignedDoctor: doctorId }).distinct('_id');

    const [
      totalPatients,
      totalActivePatients,
      totalPrescriptions,
      activePrescriptions,
      completedPrescriptions,
      discontinuedPrescriptions,
      totalTasks,
      completedTasks,
      inProgressTasks,
      overdueTasks,
      recentLogsCount,
    ] = await Promise.all([
      Patient.countDocuments({ assignedDoctor: doctorId }),
      Patient.countDocuments({ assignedDoctor: doctorId, isDeleted: false }),
      Prescription.countDocuments({ prescriber: doctorId }),
      Prescription.countDocuments({ prescriber: doctorId, status: 'active' }),
      Prescription.countDocuments({ prescriber: doctorId, status: 'completed' }),
      Prescription.countDocuments({ prescriber: doctorId, status: 'discontinued' }),
      Task.countDocuments({ patient: { $in: patientIds } }),
      Task.countDocuments({ patient: { $in: patientIds }, status: 'completed' }),
      Task.countDocuments({ patient: { $in: patientIds }, status: 'in progress' }),
      Task.countDocuments({ patient: { $in: patientIds }, status: { $ne: 'completed' }, dueDate: { $lt: now } }),
      PatientLog.countDocuments({ patient: { $in: patientIds }, createdAt: { $gte: sevenDaysAgo } }),
    ]);

    res.status(200).json({
      totalPatients,
      totalActivePatients,
      prescriptions: {
        total: totalPrescriptions,
        active: activePrescriptions,
        completed: completedPrescriptions,
        discontinued: discontinuedPrescriptions,
      },
      tasks: {
        total: totalTasks,
        completed: completedTasks,
        inProgress: inProgressTasks,
        pending: totalTasks - completedTasks - inProgressTasks,
        overdue: overdueTasks,
      },
      recentLogsCount,
    });
  } catch (error) {
    res.status(500).json({ error: 'Error fetching dashboard summary', details: error.message });
  }
};


exports.listPatientsByDoctor = async (req, res) => {
    try {
      const { doctorId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(doctorId)) {
        return res.status(400).json({ error: 'Invalid doctorId' });
      }
  
      // Role IDs (also used to verify the target user is a doctor)
      const doctorRoleId = await getRoleIdByName('doctor');
  
      // Ensure target exists and is a doctor from the same organization
      const doctor = await User.findOne({ _id: doctorId, role: doctorRoleId })
        .select('_id fullname organization')
        .lean();
      if (!doctor) return res.status(404).json({ error: 'Doctor not found' });

      // Resolve the doctor's active organisation memberships.
      const orgConditions = [{ staff: doctor._id }];

      if (doctor.organization) {
        orgConditions.push({ _id: doctor.organization });
      }

      const organisations = await Organization.find({
        active: true,
        $or: orgConditions,
      })
        .select('_id')
        .lean();

      const organisationIds = organisations.map((org) => org._id);

      // Start with patients assigned to this doctor within the doctor's active organisation scope.
      const doctorPatientFilter = {
        assignedDoctor: doctorId,
        organization: organisationIds.length
          ? { $in: organisationIds }
          : null,
      };

      // Restrict results to patients the signed-in caller can access.
      // An empty or missing authorised list must fail closed.
      const authorisedPatientIds = Array.isArray(req.authorisedPatientIds)
        ? req.authorisedPatientIds
        : [];

      const patientFilter = {
        $and: [
          doctorPatientFilter,
          { _id: { $in: authorisedPatientIds } }
        ]
      };
  
      // Since route-level verifyRole(['admin','caretaker','doctor']) already ran,
      // we only need to enforce the "doctor can only view self" rule here.
      const u = req.user || {};
      const roleRaw = u.role;
  
      // Normalize role to detect if requester is a doctor
      const roleId =
        (typeof roleRaw === 'string' && mongoose.Types.ObjectId.isValid(roleRaw))
          ? roleRaw
          : (roleRaw && roleRaw._id ? String(roleRaw._id) : null);
  
      const roleName =
        (typeof roleRaw === 'string' && !mongoose.Types.ObjectId.isValid(roleRaw))
          ? roleRaw.toLowerCase()
          : (roleRaw && roleRaw.name ? String(roleRaw.name).toLowerCase() : null);
  
      const isDoctorRequester =
          req.userRole === 'doctor' ||
          roleId === doctorRoleId ||
          roleName === 'doctor';
  
      // If requester is a doctor, they must be asking for THEIR OWN patients
      const requesterId = String(u._id || u.id || '');
      if (isDoctorRequester && requesterId !== String(doctorId)) {
        return res.status(403).json({ error: 'Doctors can only view their own patients' });
      }
  
      // Pagination
      const page = asInt(req.query.page, 1);
      const limit = asInt(req.query.limit, 20);
      const skip = (page - 1) * limit;
  
      // Query patients assigned to this doctor
      const [items, total] = await Promise.all([
        Patient.find(patientFilter)
          .select('_id fullname dateOfBirth gender caretaker assignedNurses assignedDoctor created_at updated_at')
          .sort({ fullname: 1 })
          .skip(skip)
          .limit(limit)
          .populate('caretaker', 'fullname email')
          .populate('assignedNurses', 'fullname email')
          .lean(),
        Patient.countDocuments(patientFilter)
      ]);
  
      return res.status(200).json({
        doctor: { _id: doctor._id, fullname: doctor.fullname },
        patients: items.map((p) => ({ ...p, age: calcAge(p.dateOfBirth) })),
        pagination: { page, limit, total, pages: Math.ceil(total / limit) }
      });
    } catch (err) {
      return res.status(500).json({ error: 'Error fetching doctor patients', details: err.message });
    }
  };
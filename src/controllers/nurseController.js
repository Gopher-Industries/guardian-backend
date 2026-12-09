const User = require('../models/User');
const Role = require('../models/Role');
const Patient = require('../models/Patient'); // only for population types
const Task = require('../models/Task'); // only for dashboard summary
const PatientLog = require('../models/PatientLog'); // only for population types
const { userListFields, assignedPatientsInScope } = require('../utils/userFields');
const escapeRegex = require('../utils/escapeRegex');
const { resolveProfileAccess, isPlainText, isValidId } = require('../utils/profileAccess');

function taskAssigneeQuery(userId) {
  return {
    $or: [
      { assignee: userId },
      { caretaker: userId },
      { nurse_id: userId }
    ]
  };
}


exports.getProfile = async (req, res) => {
  try {
    const { nurseId, email } = req.query;
    if (!isPlainText(nurseId, email)) return res.status(400).json({ error: 'nurseId and email must be plain text' });
    if (nurseId && !isValidId(nurseId)) return res.status(400).json({ error: 'nurseId must be a valid ID' });

    const query = nurseId ? { _id: nurseId } : email ? { email } : null;
    if (!query) return res.status(400).json({ error: 'Please provide either nurseId or email' });

    // Own profile, or a nurse in the caller's organisation (fields by role).
    const access = await resolveProfileAccess(req, query, 'nurse');
    if (!access) return res.status(404).json({ error: 'Nurse not found' });

    let profileQuery = User.findById(access.userId).select(access.fields).populate('role', 'name');
    if (access.details) {
      profileQuery = profileQuery
        .populate('organization', 'name')
        .populate(assignedPatientsInScope('fullname gender dateOfBirth', access.orgIds));
    }
    const nurse = await profileQuery.lean();

    res.status(200).json(nurse);
  } catch (error) {
    res.status(500).json({ error: 'Error fetching nurse profile', details: error.message });
  }
};


/**
 * @swagger
 * /api/v1/nurse/all:
 *   get:
 *     summary: Get all nurses
 *     description: Fetch a paginated list of all nurses (role = nurse).
 *     tags: [Nurse]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Search by fullname or email
 *       - in: query
 *         name: page
 *         schema: { type: integer }
 *         description: Page number (default 1)
 *       - in: query
 *         name: limit
 *         schema: { type: integer }
 *         description: Results per page (default 10)
 *     responses:
 *       200:
 *         description: List of nurses
 */
exports.getAllNurses = async (req, res) => {
  try {
    const { q, page = 1, limit = 10 } = req.query;

    // look up the "nurse" role id
    const nurseRole = await Role.findOne({ name: 'nurse' });
    if (!nurseRole) return res.status(500).json({ error: 'Nurse role not seeded' });

    const textFilter = q
      ? (req.scope.isAdmin ? { $or: [{ fullname: new RegExp(escapeRegex(q), 'i') }, { email: new RegExp(escapeRegex(q), 'i') }] } : { fullname: new RegExp(escapeRegex(q), 'i') })
      : {};

    const filter = { role: nurseRole._id, _id: { $in: req.scope.staffIds }, ...textFilter };

    const [nurses, total] = await Promise.all([
      User.find(filter)
        .select(userListFields(req.scope.isAdmin))
        .populate('role', 'name')
        .populate(req.scope.isAdmin ? assignedPatientsInScope('fullname gender dateOfBirth', req.scope.orgIds) : [])
        .sort({ fullname: 1 })
        .skip((parseInt(page) - 1) * parseInt(limit))
        .limit(parseInt(limit))
        .lean(),
      User.countDocuments(filter),
    ]);

    res.status(200).json({
      nurses,
      pagination: {
        total,
        page: parseInt(page),
        pages: Math.ceil(total / parseInt(limit)),
        limit: parseInt(limit),
      },
    });
  } catch (error) {
    res.status(500).json({ error: 'Error fetching nurses', details: error.message });
  }
};



exports.getAssignedPatientsForNurse = async (req, res) => {
  try {
    const nurse = await User.findById(req.user._id)
      .select('-password_hash -__v')
      .populate({
        path: 'assignedPatients',
        select: 'fullname dateOfBirth gender caretaker assignedNurses created_at updated_at',
        populate: [
          { path: 'caretaker', select: 'fullname email' },
          { path: 'assignedNurses', select: 'fullname email' }
        ]
      });

    if (!nurse) return res.status(404).json({ error: 'Nurse not found' });

    const patients = (nurse.assignedPatients || []).map(p => p.toObject());

    res.status(200).json({ nurse: { id: nurse._id, fullname: nurse.fullname }, patients });
  } catch (err) {
    res.status(500).json({ error: 'Error fetching assigned patients', details: err.message });
  }
};

// Dashboard summary for nurse's own dashboard
/**
 * @swagger
 * /api/v1/nurse/dashboard-summary:
 *   get:
 *     summary: Get nurse dashboard summary
 *     description: >-
 *       Returns a real-time snapshot of activity scoped to the authenticated nurse.
 *       Includes patient counts, a full task breakdown (total, completed, in-progress,
 *       pending, and overdue), task completion rate, and a count of patient logs
 *       created by this nurse in the last 7 days. Requires a valid JWT with the
 *       **nurse** role.
 *     tags: [Nurse]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Nurse dashboard summary fetched successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalPatients:
 *                   type: integer
 *                   description: Total patients assigned to this nurse (including deleted).
 *                   example: 5
 *                 totalActivePatients:
 *                   type: integer
 *                   description: Active (non-deleted) patients assigned to this nurse.
 *                   example: 4
 *                 totalTasks:
 *                   type: integer
 *                   description: Total tasks assigned to this nurse across all patients.
 *                   example: 10
 *                 completedTasks:
 *                   type: integer
 *                   description: Tasks this nurse has marked as completed.
 *                   example: 4
 *                 inProgressTasks:
 *                   type: integer
 *                   description: Tasks currently marked as in progress.
 *                   example: 2
 *                 pendingTasks:
 *                   type: integer
 *                   description: Tasks not yet started (totalTasks − completed − inProgress).
 *                   example: 4
 *                 overdueTasks:
 *                   type: integer
 *                   description: Incomplete tasks whose due date has already passed.
 *                   example: 2
 *                 taskCompletionRate:
 *                   type: integer
 *                   description: Percentage of tasks completed (0–100).
 *                   example: 40
 *                 recentLogsCount:
 *                   type: integer
 *                   description: Patient log entries created by this nurse in the last 7 days.
 *                   example: 3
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
    const nurseId = req.user._id;
    const now = new Date();
    const sevenDaysAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

    const [
      totalPatients,
      totalActivePatients,
      totalTasks,
      completedTasks,
      inProgressTasks,
      overdueTasks,
      recentLogsCount,
    ] = await Promise.all([
      Patient.countDocuments({ assignedNurses: nurseId }),
      Patient.countDocuments({ assignedNurses: nurseId, isDeleted: false }),
      Task.countDocuments(taskAssigneeQuery(nurseId)),
      Task.countDocuments({ ...taskAssigneeQuery(nurseId), status: 'completed' }),
      Task.countDocuments({ ...taskAssigneeQuery(nurseId), status: 'in progress' }),
      Task.countDocuments({ ...taskAssigneeQuery(nurseId), status: { $ne: 'completed' }, dueDate: { $lt: now } }),
      PatientLog.countDocuments({ createdBy: nurseId, createdAt: { $gte: sevenDaysAgo } }),
    ]);

    res.status(200).json({
      totalPatients,
      totalActivePatients,
      totalTasks,
      completedTasks,
      inProgressTasks,
      pendingTasks: totalTasks - completedTasks - inProgressTasks,
      overdueTasks,
      taskCompletionRate: totalTasks ? Math.round((completedTasks / totalTasks) * 100) : 0,
      recentLogsCount,
    });
  } catch (error) {
    res.status(500).json({ error: 'Error fetching dashboard summary', details: error.message });
  }
};

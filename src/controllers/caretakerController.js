const User = require('../models/User');
const Task = require('../models/Task');
const Role = require('../models/Role');
const DailyReport = require('../models/DailyReport');
const Patient = require('../models/Patient');
const PatientLog = require('../models/PatientLog');
const notifyRules = require('../services/notifyRules');
const { queueTaskAssignedEmail } = require('../services/taskEmailService');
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

/**
 * @swagger
 * /api/v1/caretaker/profile:
 *   get:
 *     summary: View caretaker profile by ID or email
 *     tags: [Caretaker]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: caretakerId
 *         schema:
 *           type: string
 *         description: The ID of the caretaker
 *       - in: query
 *         name: email
 *         schema:
 *           type: string
 *         description: The email of the caretaker
 *     responses:
 *       200:
 *         description: Caretaker profile fetched successfully
 *       404:
 *         description: Caretaker not found
 *       500:
 *         description: Error fetching caretaker profile
 */
exports.getProfile = async (req, res) => {
  try {
    const { caretakerId, email } = req.query;
    if (!isPlainText(caretakerId, email)) {
      return res.status(400).json({ error: "caretakerId and email must be plain text" });
    }
    if (caretakerId && !isValidId(caretakerId)) {
      return res.status(400).json({ error: "caretakerId must be a valid ID" });
    }

    const query = caretakerId ? { _id: caretakerId } : email ? { email } : null;
    if (!query) {
      return res
        .status(400)
        .json({ error: "Please provide either caretakerId or email" });
    }

    // Own profile, or a caretaker in the caller's organisation (fields by role).
    const access = await resolveProfileAccess(req, query, "caretaker");
    if (!access) {
      return res.status(404).json({ error: "Caretaker not found" });
    }

    let profileQuery = User.findById(access.userId).select(access.fields).populate("role", "name");
    if (access.details) {
      profileQuery = profileQuery
        .populate("organization", "name")
        .populate(assignedPatientsInScope("fullname age gender", access.orgIds));
    }
    const caretaker = await profileQuery.lean();

    res.status(200).json(caretaker);
  } catch (error) {
    res.status(500).json({
      error: "Error fetching caretaker profile",
      details: error.message,
    });
  }
};


// Personal details a caretaker can change on their own profile. Anything
// else (role, email, password, organisation, approval status, assigned
// patients, payroll details) has its own flow and is refused here.
const CARETAKER_EDITABLE_FIELDS = [
  "fullname",
  "firstName",
  "surname",
  "title",
  "phone",
  "primaryContactNumber",
  "dateOfBirth",
];

/**
 * @swagger
 * /api/v1/caretaker/profile:
 *   put:
 *     summary: Update the logged-in caretaker's own profile
 *     description: >-
 *       Only the caretaker's own profile can be updated, and only the fields
 *       listed below. Any other field is refused with 400.
 *     tags: [Caretaker]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               caretakerId:
 *                 type: string
 *                 description: Optional. If sent, it must be the caller's own ID.
 *               fullname: { type: string }
 *               firstName: { type: string }
 *               surname: { type: string }
 *               title: { type: string }
 *               phone: { type: string }
 *               primaryContactNumber: { type: string }
 *               dateOfBirth: { type: string, format: date }
 *     responses:
 *       200:
 *         description: Caretaker profile updated successfully
 *       400:
 *         description: A field can't be changed here, or a value is invalid
 *       403:
 *         description: Not a caretaker, or caretakerId is someone else's
 *       404:
 *         description: Caretaker not found
 */
exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user._id;
    const { caretakerId, ...fields } = req.body || {};

    // Older clients may still send caretakerId. It is only accepted when it
    // is the caller's own ID, so nobody can update another user's account.
    if (caretakerId !== undefined && String(caretakerId) !== String(userId)) {
      return res.status(403).json({ error: "You can only update your own profile" });
    }

    const notAllowed = Object.keys(fields).filter(
      (key) => !CARETAKER_EDITABLE_FIELDS.includes(key)
    );
    if (notAllowed.length) {
      return res.status(400).json({
        error: "These fields can't be changed here",
        fields: notAllowed,
      });
    }

    const updates = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key === "dateOfBirth") {
        const date = typeof value === "string" ? new Date(value) : null;
        if (!date || Number.isNaN(date.getTime())) {
          return res.status(400).json({ error: "dateOfBirth must be a valid date" });
        }
        updates.dateOfBirth = date;
      } else if (typeof value !== "string") {
        return res.status(400).json({ error: `${key} must be text` });
      } else {
        updates[key] = value.trim();
      }
    }

    if (updates.fullname === "") {
      return res.status(400).json({ error: "fullname can't be empty" });
    }
    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: "No profile fields to update" });
    }
    updates.updated_at = new Date();

    const updatedCaretaker = await User.findByIdAndUpdate(
      userId,
      { $set: updates },
      { new: true, runValidators: true, context: "query" }
    )
      .select("-password_hash -__v")
      .populate("role", "name")
      .populate("assignedPatients", "fullname age gender")
      .lean();

    if (!updatedCaretaker) {
      return res.status(404).json({ error: "Caretaker not found" });
    }

    res.status(200).json({
      message: "Caretaker profile updated successfully",
      profile: updatedCaretaker,
    });
  } catch (error) {
    console.error("Error updating caretaker profile:", error);
    res.status(500).json({ error: "Error updating profile" });
  }
};


exports.getTasks = async (req, res) => {
  try {
    const {
      filter,
      dueDate,
      status,
      sort,
      page = "1",
      limit = "20",
    } = req.query;

    const caretakerId = req.query.caretakerId || req.user?._id;
    if (!caretakerId) {
      return res.status(400).json({ error: "Missing caretaker context" });
    }

    const query = taskAssigneeQuery(caretakerId);

    if (filter === 'urgent') {
      query.priority = 'high';
    }

    if (dueDate) {
      const dt = new Date(dueDate);
      if (Number.isNaN(dt.getTime())) {
        return res
          .status(400)
          .json({ error: "Invalid dueDate. Use YYYY-MM-DD." });
      }
      const endOfDay = new Date(dt);
      endOfDay.setHours(23, 59, 59, 999);
      query.dueDate = { $lte: endOfDay };
    }

    if (status) {
      const allowed = ["pending", "in progress", "completed"];
      if (!allowed.includes(status)) {
        return res.status(400).json({ error: "Invalid status value" });
      }
      query.status = status;
    }

    let sortSpec = { dueDate: 1 };
    if (sort) {
      const direction = sort.startsWith('-') ? -1 : 1;
      const field = sort.replace(/^-/, '');
      if (!['dueDate', 'created_at'].includes(field)) {
        return res.status(400).json({ error: 'Invalid sort field' });
      }

      sortSpec = { [field]: direction };
    }

    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const skip = (pageNum - 1) * limitNum;

    const [items, total] = await Promise.all([
      Task.find(query)
        .sort(sortSpec)
        .skip(skip)
        .limit(limitNum)
        .populate("patient", "fullname gender")
        .lean(),
      Task.countDocuments(query),
    ]);

    return res.status(200).json({
      page: pageNum,
      limit: limitNum,
      total,
      items,
    });
  } catch (error) {
    return res.status(500).json({
      error: "Error fetching tasks",
      details: error.message,
    });
  }
};

/**
 * @swagger
 * /api/v1/caretaker/tasks:
 *   post:
 *     summary: Create a task for a patient assigned to the logged-in caretaker
 *     tags: [Caretaker]
 *     security:
 *       - bearerAuth: []
 *     description: >
 *       Allows a caretaker to create a task only for their own assigned patient.
 *       The caretaker field is automatically taken from the logged-in user's token.
 *       Any caretakerId sent in the request body is ignored and cannot override the logged-in caretaker.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - description
 *               - patientId
 *               - dueDate
 *             properties:
 *               description:
 *                 type: string
 *                 example: "Help patient with morning medication"
 *                 description: Task description
 *               patientId:
 *                 type: string
 *                 example: "65f1a2b3c4d5e6f789012345"
 *                 description: ID of the patient. Patient must be assigned to the logged-in caretaker.
 *               dueDate:
 *                 type: string
 *                 format: date
 *                 example: "2026-04-01"
 *                 description: Due date for the task
 *               nurseId:
 *                 type: string
 *                 example: "65f1a2b3c4d5e6f789012346"
 *                 description: Optional nurse assigned to the task
 *               priority:
 *                 type: string
 *                 enum: [low, medium, high]
 *                 default: medium
 *                 example: "medium"
 *                 description: Task priority
 *               caretakerId:
 *                 type: string
 *                 description: Ignored. Caretaker is always assigned from the logged-in token.
 *     responses:
 *       201:
 *         description: Task created successfully
 *       400:
 *         description: Missing required fields
 *       403:
 *         description: Patient is not assigned to the logged-in caretaker
 *       500:
 *         description: Error creating task
 */
exports.createTask = async (req, res) => {
  try {
    const { description, patientId, dueDate, nurseId, priority } = req.body;

    if (!description || !patientId || !dueDate) {
      return res.status(400).json({
        message: "description, patientId, and dueDate are required",
      });
    }

    const caretakerId = req.user?._id || req.user?.id;
    if (!caretakerId) {
      return res.status(400).json({
        message: "Missing caretaker context from token",
      });
    }

    const patient = await Patient.findOne({
      _id: patientId,
      caretaker: caretakerId,
    });

    if (!patient) {
      return res.status(403).json({
        message:
          "Forbidden. You can only create tasks for patients assigned to you.",
      });
    }

    const newTask = new Task({
      description,
      patient: patientId,
      dueDate,
      caretaker: caretakerId,
      nurse_id: nurseId,
      priority: priority || "medium",
    });

    await newTask.save();

    Promise.resolve(
      notifyRules.taskCreated({
        taskId: newTask._id,
        patientId,
        caretaker: newTask.caretaker,
        nurse: newTask.nurse_id,
        dueDate: newTask.dueDate,
        actorId: req.user?._id,
      })
    ).catch(() => {});

    await queueTaskAssignedEmail(newTask, { assignedById: req.user?._id });

    return res.status(201).json({
      message: "Task created successfully",
      task: newTask,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Error creating task",
      details: error.message,
    });
  }
};

/**
 * @swagger
 * /api/v1/caretaker:
 *   get:
 *     summary: Get all caretakers
 *     tags: [Caretaker]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: email
 *         schema: { type: string }
 *       - in: query
 *         name: sort
 *         schema: { type: string, default: "-created_at" }
 *     responses:
 *       200:
 *         description: Paged list of caretakers
 *       500:
 *         description: Server error
 */
exports.getAllCaretakers = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(
      Math.max(parseInt(req.query.limit, 10) || 20, 1),
      100
    );
    const skip = (page - 1) * limit;

    const { search, email } = req.query;
    const sort = ["fullname", "-fullname", "created_at", "-created_at"].includes(req.query.sort) ? req.query.sort : "-created_at";

    const role = await Role.findOne({ name: "caretaker" });
    if (!role) {
      return res.status(500).json({
        message: "Caretaker role not found in DB",
      });
    }

    const filter = { role: role._id, _id: { $in: req.scope.staffIds } };

    if (search) {
      filter.fullname = { $regex: escapeRegex(search), $options: "i" };
    }

    if (email && req.scope.isAdmin) {
      filter.email = { $regex: escapeRegex(email), $options: "i" };
    }

    const [total, caretakers] = await Promise.all([
  User.countDocuments(filter),
  User.find(filter)
    .select(userListFields(req.scope.isAdmin))
    .populate("role", "name")
    .populate(req.scope.isAdmin ? assignedPatientsInScope("fullname gender dateOfBirth", req.scope.orgIds) : [])
    .sort(sort)
    .skip(skip)
    .limit(limit)
    .lean(),
]);
    return res.status(200).json({
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data: caretakers,
    });
  } catch (err) {
    return res.status(500).json({
      message: "Error fetching caretakers",
      details: err.message,
    });
  }
};


exports.getReportsByPatient = async (req, res) => {
  try {
    const { patientId } = req.params;

    if (!patientId) {
      return res.status(400).json({ error: "patientId is required" });
    }

    const reports = await DailyReport.find({ patient: patientId })
      .populate("patient", "fullname gender")
      .populate("caretaker", "fullname email")
      .sort({ createdAt: -1 });

    res.status(200).json(reports);
    } catch (error) {
    res.status(500).json({
      error: "Error fetching reports",
      details: error.message,
    });
  }
};
/**
 * @swagger
 * /api/v1/caretaker/dashboard-summary:
 *   get:
 *     summary: Get caretaker dashboard summary
 *     description: >-
 *       Returns a real-time snapshot of activity scoped to the authenticated caretaker.
 *       Includes patient counts, a full task breakdown (total, completed, in-progress,
 *       pending, and overdue), task completion rate, and a count of patient logs
 *       created by this caretaker in the last 7 days. Requires a valid JWT with the
 *       **caretaker** role.
 *     tags: [Caretaker]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Caretaker dashboard summary fetched successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalPatients:
 *                   type: integer
 *                   description: Total patients under this caretaker (including deleted).
 *                   example: 3
 *                 totalActivePatients:
 *                   type: integer
 *                   description: Active (non-deleted) patients under this caretaker.
 *                   example: 3
 *                 totalTasks:
 *                   type: integer
 *                   description: Total tasks assigned to this caretaker across all patients.
 *                   example: 11
 *                 completedTasks:
 *                   type: integer
 *                   description: Tasks this caretaker has marked as completed.
 *                   example: 3
 *                 inProgressTasks:
 *                   type: integer
 *                   description: Tasks currently marked as in progress.
 *                   example: 2
 *                 pendingTasks:
 *                   type: integer
 *                   description: Tasks not yet started (totalTasks − completed − inProgress).
 *                   example: 6
 *                 overdueTasks:
 *                   type: integer
 *                   description: Incomplete tasks whose due date has already passed.
 *                   example: 4
 *                 taskCompletionRate:
 *                   type: integer
 *                   description: Percentage of tasks completed (0–100).
 *                   example: 27
 *                 recentLogsCount:
 *                   type: integer
 *                   description: Patient log entries created by this caretaker in the last 7 days.
 *                   example: 2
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
    const caretakerId = req.user._id;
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
      Patient.countDocuments({ caretaker: caretakerId }),
      Patient.countDocuments({ caretaker: caretakerId, isDeleted: false }),
      Task.countDocuments(taskAssigneeQuery(caretakerId)),
      Task.countDocuments({ ...taskAssigneeQuery(caretakerId), status: 'completed' }),
      Task.countDocuments({ ...taskAssigneeQuery(caretakerId), status: 'in progress' }),
      Task.countDocuments({ ...taskAssigneeQuery(caretakerId), status: { $ne: 'completed' }, dueDate: { $lt: now } }),
      PatientLog.countDocuments({ createdBy: caretakerId, createdAt: { $gte: sevenDaysAgo } }),
    ]);

    res.status(200).json({
      totalPatients,
      totalActivePatients,
      totalTasks,
      completedTasks,
      inProgressTasks,
      pendingTasks: totalTasks - completedTasks - inProgressTasks,
      overdueTasks,
      taskCompletionRate: totalTasks
        ? Math.round((completedTasks / totalTasks) * 100)
        : 0,
      recentLogsCount,
    });
  } catch (error) {
    res.status(500).json({
      error: "Error fetching dashboard summary",
      details: error.message,
    });
  }
};

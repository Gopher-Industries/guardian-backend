const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/verifyToken');
const verifyRole = require('../middleware/verifyRole');
const paymentController = require('../controllers/paymentController');

/**
 * @swagger
 * /api/v1/payment:
 *   post:
 *     summary: Record a full payment against a billing record
 *     description: Records a payment and updates the associated billing record
 *       to paid. Only authorised admins can record payments.
 *     tags: [Payment]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - billingId
 *               - amount
 *             properties:
 *               billingId:
 *                 type: string
 *                 description: ObjectId of the billing record
 *                 example: "6745a123456789abcdef1234"
 *               amount:
 *                 type: number
 *                 minimum: 0.01
 *                 multipleOf: 0.01
 *                 description: Full payment amount
 *                 example: 150.00
 *     responses:
 *       201:
 *         description: Payment recorded successfully
 *       400:
 *         description: Invalid billing ID, payment amount or token
 *       401:
 *         description: Missing or expired authentication token
 *       403:
 *         description: Insufficient permissions
 *       404:
 *         description: Billing record not found
 *       409:
 *         description: Billing record has already been paid
 *       500:
 *         description: Internal server error
 */
router.post('/', verifyToken,verifyRole(['admin']),paymentController.recordPayment);

/**
 * @swagger
 * /api/v1/payment:
 *   get:
 *     summary: Retrieve all payment records
 *     description: Returns payments ordered by recording date,
 *       newest first. Currently for local development testing only.
 *     tags: [Payment]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Payment records retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   _id:
 *                     type: string
 *                   billing:
 *                     type: string
 *                   patient:
 *                     type: string
 *                   amount:
 *                     type: number
 *                   recorded_at:
 *                     type: string
 *                     format: date-time
 *                   recorded_by:
 *                     type: string
 *       400:
 *         description: Invalid authentication token
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Insufficient permissions
 *       500:
 *         description: Internal server error
 */
router.get('/', verifyToken, verifyRole(['admin']), paymentController.getAllPayments);

module.exports = router;
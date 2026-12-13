const express = require('express');
const router = express.Router();
const { protect, authorize, requireVerifiedEmail } = require('../middleware/authMiddleware');
const validateObjectId = require('../middleware/validateObjectId');
const {
  submitDispute,
  getAllDisputes,
  resolveDispute,
  confirmReturn,
} = require('../controllers/disputeController');

// Submit dispute (authenticated user/claimant)
router.post('/', protect, requireVerifiedEmail, submitDispute);

// Admin only routes
router.get('/', protect, authorize('admin'), getAllDisputes);
router.patch('/:id/resolve', protect, authorize('admin'), validateObjectId, resolveDispute);
router.patch('/:id/recover', protect, authorize('admin'), validateObjectId, confirmReturn);

module.exports = router;

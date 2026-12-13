const express = require('express');
const router = express.Router();
const { protectAdmin } = require('../middleware/adminMiddleware');
const validateObjectId = require('../middleware/validateObjectId');
const {
  loginAdmin,
  getOverview,
  getClaims,
  getAdminAwaitingPickupClaims,
  getAllItems,
  getActivity,
  closeDispute,
  getAuditLogs,
} = require('../controllers/adminController');
const { handoverItem } = require('../controllers/itemController');

// Public admin route
router.post('/login', loginAdmin);

// Protected admin routes
router.get('/overview', protectAdmin, getOverview);
router.get('/claims', protectAdmin, getClaims);
router.get('/claims/awaiting-pickup', protectAdmin, getAdminAwaitingPickupClaims);
router.get('/items', protectAdmin, getAllItems);
router.patch('/items/:id/handover', protectAdmin, validateObjectId, handoverItem);
router.patch('/items/:id/close-dispute', protectAdmin, validateObjectId, closeDispute);
router.get('/activity', protectAdmin, getActivity);
router.get('/audit-logs', protectAdmin, getAuditLogs);

module.exports = router;

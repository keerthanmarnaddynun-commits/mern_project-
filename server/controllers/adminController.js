const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Item = require('../models/Item');
const Claim = require('../models/Claim');
const Activity = require('../models/Activity');
const Dispute = require('../models/Dispute');
const AuditLog = require('../models/AuditLog');
const auditLogger = require('../utils/auditLogger');
const { matchOppositePendingSameCategory } = require('../utils/itemSimilarity');
const { extractKeyword } = require('../utils/titleKeyword');
const { issueCsrfToken } = require('../middleware/csrf');
const { signToken } = require('../utils/jwt');

// POST /api/admin/login
const loginAdmin = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const inputEmail = String(email).trim().toLowerCase();
    const inputPassword = String(password).trim();

    // 1. Query MongoDB users collection for user with role: 'admin'
    const adminUser = await User.findOne({ email: inputEmail, role: 'admin' }).select('+password +tokenVersion');

    let isValid = false;
    let verifiedEmail = inputEmail;

    if (adminUser && adminUser.password) {
      isValid = await bcrypt.compare(inputPassword, adminUser.password);
      verifiedEmail = adminUser.email;
    }

    // 2. Fallback to environment variables if configured
    if (!isValid) {
      const envAdminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
      const envAdminPassword = String(process.env.ADMIN_PASSWORD || '').trim();

      if (envAdminEmail && inputEmail === envAdminEmail && inputPassword === envAdminPassword) {
        isValid = true;
        verifiedEmail = envAdminEmail;
      }
    }

    if (!isValid) {
      auditLogger.log({
        req,
        actorRole: 'anonymous',
        action: 'ADMIN_LOGIN_FAILED',
        category: 'ADMIN',
        severity: 'CRITICAL',
        outcome: 'FAILURE',
        statusCode: 401,
        metadata: { attemptedEmail: inputEmail },
      });
      return res.status(401).json({ message: 'Invalid admin credentials' });
    }

    const token = signToken(
      adminUser || {
        id: '000000000000000000000000',
        email: verifiedEmail,
        role: 'admin',
        tokenVersion: 0,
      },
      { expiresIn: '1d' }
    );

    res.cookie('token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });

    const csrfToken = issueCsrfToken(res);

    auditLogger.log({
      req,
      actorId: adminUser ? adminUser._id : '000000000000000000000000',
      actorRole: 'admin',
      action: 'ADMIN_LOGIN',
      category: 'ADMIN',
      severity: 'CRITICAL',
      outcome: 'SUCCESS',
      statusCode: 200,
      targetType: 'Admin',
      metadata: { email: verifiedEmail },
    });

    return res.status(200).json({
      token,
      csrfToken,
      admin: {
        email: verifiedEmail,
        role: 'admin',
        name: adminUser?.name || 'System Admin',
      },
      isAdmin: true,
    });
  } catch (error) {
    console.error('loginAdmin error:', error);
    return res.status(500).json({ message: 'Server error during admin login' });
  }
};

// GET /api/admin/overview
const getOverview = async (req, res) => {
  try {
    const totalUsers = await User.countDocuments();
    const totalItems = await Item.countDocuments();
    const lostItems = await Item.countDocuments({ type: 'lost' });
    const foundItems = await Item.countDocuments({ type: 'found' });
    const pendingItems = await Item.countDocuments({ status: 'pending' });
    const resolvedItems = await Item.countDocuments({ is_resolved: true });
    
    const totalClaims = await Claim.countDocuments();
    const pendingClaims = await Claim.countDocuments({ status: 'pending' });
    const approvedClaims = await Claim.countDocuments({ status: 'approved' });
    const rejectedClaims = await Claim.countDocuments({ status: 'rejected' });

    res.json({
      totalUsers,
      totalItems,
      lostItems,
      foundItems,
      pendingItems,
      resolvedItems,
      totalClaims,
      pendingClaims,
      approvedClaims,
      rejectedClaims
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching overview' });
  }
};

// GET /api/admin/claims
const getClaims = async (req, res) => {
  try {
    const claims = await Claim.find({ status: 'pending' })
      .populate('claimant', 'name email')
      .populate({
        path: 'itemId', // Found item
        populate: { path: 'postedBy', select: 'name email' }
      })
      .populate({
        path: 'lostItemId', // Lost item
        populate: { path: 'postedBy', select: 'name email' }
      })
      .limit(100)
      .lean();

    // Sort by type (automatic first), then confidence, then oldest first
    claims.sort((a, b) => {
      let aRank = 0;
      let bRank = 0;
      let aDate = new Date(a.createdAt).getTime();
      let bDate = new Date(b.createdAt).getTime();

      const aType = a.claimType || 'automatic';
      const bType = b.claimType || 'automatic';

      if (aType !== bType) {
        return aType === 'automatic' ? -1 : 1;
      }

      // If confidence not stored, calculate dynamically
      if (a.itemId && a.lostItemId) {
        const m = matchOppositePendingSameCategory(a.itemId, a.lostItemId);
        if (m) aRank = m.rank;
      }
      if (b.itemId && b.lostItemId) {
        const m = matchOppositePendingSameCategory(b.itemId, b.lostItemId);
        if (m) bRank = m.rank;
      }

      if (aRank !== bRank) return bRank - aRank; // Higher rank first
      return aDate - bDate; // Oldest first
    });

    const formattedClaims = claims.map(c => ({
      _id: c._id,
      status: c.status,
      createdAt: c.createdAt,
      claimType: c.claimType || 'automatic',
      manualReasonType: c.manualReasonType || null,
      manualReasonText: c.manualReasonText || null,
      foundItem: c.itemId || null,
      lostItem: c.lostItemId || null,
      claimant: c.claimant || null,
      foundReporter: c.itemId ? c.itemId.postedBy : null,
      lostReporter: c.lostItemId ? c.lostItemId.postedBy : null,
    }));

    res.json(formattedClaims);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching claims' });
  }
};

// GET /api/admin/items
const getAllItems = async (req, res) => {
  try {
    const items = await Item.find()
      .sort({ createdAt: -1 })
      .populate('postedBy', 'name email')
      .limit(100)
      .lean();

    const itemIds = items.map((i) => i._id);
    const approvedClaims = await Claim.find({
      itemId: { $in: itemIds },
      status: 'approved',
    })
      .populate('claimant', 'name email')
      .lean();

    const claimMap = {};
    approvedClaims.forEach((c) => {
      claimMap[c.itemId.toString()] = c.claimant;
    });

    const itemsWithClaimant = items.map((item) => ({
      ...item,
      claimant: claimMap[item._id.toString()] || null,
    }));

    res.json(itemsWithClaimant);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching all items' });
  }
};

// PATCH /api/admin/items/:id/close-dispute
const closeDispute = async (req, res) => {
  try {
    if (!req.admin) {
      return res.status(403).json({ message: 'Access denied: Admin only' });
    }

    const item = await Item.findById(req.params.id).populate('postedBy', 'name email');
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    if (item.custodyStatus === 'recall_pending' || item.custodyStatus === 'ready_for_pickup') {
      return res.status(409).json({
        message: 'Cannot close dispute while item is awaiting recall or pickup.',
      });
    }

    item.isDisputed = false;
    // Set handoverDate to epoch zero to immediately age out of public feed
    item.handoverDate = new Date(0);
    await item.save();

    await Dispute.updateMany(
      { itemId: item._id, status: 'pending' },
      { $set: { status: 'rejected' } }
    );

    // Create an Activity log entry stating the admin resolved/closed the dispute
    try {
      await Activity.create({
        type: 'dispute_closed',
        message: `Admin resolved and closed dispute for item "${item.title}". Handover aged out and item locked.`,
        actorName: 'Admin',
        actorEmail: req.admin.email,
        itemId: item._id,
        itemTitle: item.title,
      });
    } catch (logErr) {
      console.error('Activity log error (close dispute):', logErr);
    }

    auditLogger.log({
      req,
      action: 'ADMIN_CLOSE_DISPUTE_OVERRIDE',
      category: 'ADMIN',
      severity: 'CRITICAL',
      outcome: 'SUCCESS',
      statusCode: 200,
      targetType: 'Item',
      targetId: item._id,
      metadata: { itemId: item._id, title: item.title },
    });

    res.json({
      message: 'Dispute closed and item locked successfully',
      item,
    });
  } catch (error) {
    console.error('Error closing dispute:', error);
    res.status(500).json({ message: 'Server error closing dispute' });
  }
};

// GET /api/admin/activity
const getActivity = async (req, res) => {
  try {
    const requestedLimit = parseInt(req.query.limit) || 50;
    const limit = Math.min(Math.max(requestedLimit, 1), 100);
    const activities = await Activity.find()
      .sort({ createdAt: -1 })
      .limit(limit);
    res.json(activities);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching activity logs' });
  }
};

// GET /api/admin/audit-logs
const getAuditLogs = async (req, res) => {
  try {
    const {
      startDate,
      endDate,
      action,
      category,
      severity,
      actorId,
      page = 1,
      limit = 20,
    } = req.query || {};

    const filter = {};

    if (action && typeof action === 'string' && action.trim()) {
      filter.action = action.trim();
    }

    const ALLOWED_CATEGORIES = ['AUTH', 'AUTHZ', 'ITEM', 'CLAIM', 'DISPUTE', 'ADMIN', 'SECURITY', 'UPLOAD'];
    if (category && typeof category === 'string' && ALLOWED_CATEGORIES.includes(category.toUpperCase().trim())) {
      filter.category = category.toUpperCase().trim();
    }

    const ALLOWED_SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'];
    if (severity && typeof severity === 'string' && ALLOWED_SEVERITIES.includes(severity.toUpperCase().trim())) {
      filter.severity = severity.toUpperCase().trim();
    }

    if (actorId && typeof actorId === 'string' && actorId.trim()) {
      filter.actorId = actorId.trim();
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        const parsedStart = new Date(startDate);
        if (!isNaN(parsedStart.getTime())) {
          filter.createdAt.$gte = parsedStart;
        }
      }
      if (endDate) {
        const parsedEnd = new Date(endDate);
        if (!isNaN(parsedEnd.getTime())) {
          filter.createdAt.$lte = parsedEnd;
        }
      }
      if (Object.keys(filter.createdAt).length === 0) {
        delete filter.createdAt;
      }
    }

    const MAX_PAGE_SIZE = 100;
    const requestedLimit = parseInt(limit, 10) || 20;
    const pageSize = Math.min(Math.max(requestedLimit, 1), MAX_PAGE_SIZE);

    const requestedPage = parseInt(page, 10) || 1;
    const currentPage = Math.max(requestedPage, 1);
    const skip = (currentPage - 1) * pageSize;

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    return res.status(200).json({
      logs,
      total,
      page: currentPage,
      limit: pageSize,
      totalPages: Math.ceil(total / pageSize),
    });
  } catch (error) {
    console.error('getAuditLogs error:', error);
    return res.status(500).json({ message: 'Server error retrieving audit logs' });
  }
};

const getAdminAwaitingPickupClaims = async (req, res) => {
  try {
    const claims = await Claim.find({ status: 'approved' })
      .populate('claimant', 'name email')
      .populate({
        path: 'itemId',
        select: '_id title description category type location date_occurred image_url status createdAt postedBy custodyStatus is_resolved isDisputed custodyLocation custodyDepartment',
        populate: { path: 'postedBy', select: 'name email' },
      })
      .populate({
        path: 'lostItemId',
        select: '_id title description category type location date_occurred image_url status createdAt postedBy custodyStatus is_resolved isDisputed',
        populate: { path: 'postedBy', select: 'name email' },
      })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();

    const awaitingClaims = claims.filter(
      (claim) => claim.itemId && claim.itemId.custodyStatus === 'awaiting_pickup'
    );

    return res.status(200).json(awaitingClaims);
  } catch (error) {
    console.error('getAdminAwaitingPickupClaims error:', error);
    return res.status(500).json({ message: 'Server error fetching awaiting pickup claims' });
  }
};

// GET /api/admin/disputes/:id/compare
const getDisputeCompare = async (req, res) => {
  try {
    const dispute = await Dispute.findById(req.params.id)
      .populate('itemId', 'title category custodyDepartment custodyLocation handoverDate custodyStatus')
      .populate('challengerId', 'name')
      .populate('currentOwnerId', 'name')
      .lean();

    if (!dispute) {
      return res.status(404).json({ message: 'Dispute not found' });
    }

    const item = dispute.itemId;
    if (!item) {
      return res.status(404).json({ message: 'Associated item not found' });
    }

    const pickLostReport = (doc) => {
      if (!doc) return null;
      return {
        _id: doc._id,
        title: doc.title || null,
        description: doc.description || null,
        category: doc.category || null,
        location: doc.location || null,
        date_occurred: doc.date_occurred || null,
        image_url: doc.image_url || null,
      };
    };

    const ownerClaim = await Claim.findOne({
      itemId: item._id,
      status: 'approved',
    })
      .select('lostItemId claimType manualReasonType manualReasonText verificationMethod verificationNotes createdAt')
      .populate('lostItemId', 'title description category location date_occurred image_url')
      .lean();

    const challengerUserId = dispute.challengerId?._id || null;
    let disputerClaim = null;
    if (challengerUserId) {
      disputerClaim = await Claim.findOne({
        itemId: item._id,
        claimant: challengerUserId,
      })
        .select('lostItemId')
        .populate('lostItemId', 'title description category location date_occurred image_url')
        .lean();
    }

    let disputerLostReport = disputerClaim?.lostItemId || null;
    if (!disputerLostReport && challengerUserId && item.category) {
      disputerLostReport = await Item.findOne({
        postedBy: challengerUserId,
        type: 'lost',
        category: item.category,
      })
        .select('title description category location date_occurred image_url')
        .sort({ createdAt: -1 })
        .lean();
    }

    return res.status(200).json({
      disputeId: dispute._id,
      status: dispute.status,
      foundItem: {
        _id: item._id,
        title: item.title || null,
        category: item.category || null,
        custodyLocation: item.custodyDepartment || item.custodyLocation || null,
        handoverDate: item.handoverDate || null,
      },
      currentOwner: {
        name: dispute.currentOwnerId?.name || 'Unknown',
        lostReport: pickLostReport(ownerClaim?.lostItemId),
        claim: ownerClaim
          ? {
              claimType: ownerClaim.claimType || null,
              manualReasonType: ownerClaim.manualReasonType || null,
              manualReasonText: ownerClaim.manualReasonText || null,
              verificationMethod: ownerClaim.verificationMethod || null,
              verificationNotes: ownerClaim.verificationNotes || null,
              claimedAt: ownerClaim.createdAt || null,
            }
          : null,
        handedOverAt: item.handoverDate || null,
      },
      disputer: {
        name: dispute.challengerId?.name || 'Unknown',
        lostReport: pickLostReport(disputerLostReport),
        reason: dispute.reason || null,
        proofUrl: dispute.proofUrl || null,
        raisedAt: dispute.createdAt || null,
      },
    });
  } catch (error) {
    console.error('getDisputeCompare error:', error);
    return res.status(500).json({ message: 'Server error loading dispute comparison' });
  }
};

module.exports = {
  loginAdmin,
  getOverview,
  getClaims,
  getAdminAwaitingPickupClaims,
  getAllItems,
  getActivity,
  closeDispute,
  getAuditLogs,
  getDisputeCompare,
};


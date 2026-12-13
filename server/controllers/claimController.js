const mongoose = require('mongoose');
const Claim = require('../models/Claim');
const Item = require('../models/Item');
const Activity = require('../models/Activity');
const Dispute = require('../models/Dispute');
const Notification = require('../models/Notification');
const auditLogger = require('../utils/auditLogger');
const {
  pickBestMatchingLostForFound,
  getEligibleUserLostFilter,
} = require('../utils/itemSimilarity');
const { extractKeyword } = require('../utils/titleKeyword');
const { isWithinDisputeWindow, computeCanDispute } = require('./disputeController');

const PUBLIC_ITEM_FIELDS =
  '_id title description category type location date_occurred image_url status createdAt postedBy custodyStatus is_resolved isDisputed';
const PUBLIC_USER_FIELDS = 'name';
const STAFF_USER_FIELDS = 'name email';

const NO_MATCHING_LOST_MSG = 'Report a matching lost item before claiming this item.';

const REASON = {
  NOT_FOUND: 'Item not found.',
  NOT_FOUND_TYPE: 'Claims apply only to found items.',
  RESOLVED: 'This listing is resolved; claims are closed.',
  OWNER: 'You cannot claim your own listing.',
  NO_MATCH: NO_MATCHING_LOST_MSG,
  ALREADY: 'Claim already submitted',
  AWAITING_PICKUP: 'This item is already approved for another student.',
};

const createClaim = async (req, res) => {
  try {
    const { itemId } = req.params;

    if (!itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid item id' });
    }

    const item = await Item.findById(itemId);
    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    if (item.custodyStatus === 'awaiting_pickup') {
      return res.status(409).json({ message: 'This item is already approved for another student.' });
    }

    if (item.custodyStatus !== 'department_received') {
      return res.status(400).json({ message: 'Cannot claim an item before it is physically received by the department.' });
    }

    if (item.type !== 'found') {
      return res.status(400).json({ message: 'Only found items can be claimed' });
    }

    if (item.status === 'resolved' || item.is_resolved === true) {
      return res.status(400).json({ message: 'Cannot claim a resolved item' });
    }

    if (item.postedBy.toString() === req.user._id.toString()) {
      return res.status(403).json({ message: 'You cannot claim your own item' });
    }

    const existing = await Claim.findOne({
      itemId: item._id,
      claimant: req.user._id,
    });
    if (existing) {
      return res.status(409).json({ message: 'You have already submitted a claim for this item' });
    }

    const userLostItems = await Item.find(getEligibleUserLostFilter(req.user._id)).lean();

    const best = pickBestMatchingLostForFound(item, userLostItems, req.user._id);
    if (!best) {
      return res.status(403).json({ message: NO_MATCHING_LOST_MSG });
    }

    const claim = await Claim.create({
      itemId: item._id,
      lostItemId: best.lost._id,
      claimant: req.user._id,
      status: 'pending',
      department: item.custodyDepartment || item.custodyLocation || null,
    });

    try {
      await Activity.create({
        type: 'claim_submitted',
        message: `User submitted a claim for "${item.title}" using "${best.lost.title}"`,
        actorName: req.user.name,
        actorEmail: req.user.email,
        itemTitle: item.title,
        relatedItemTitle: best.lost.title,
        claimId: claim._id,
        itemId: item._id,
        userId: req.user._id,
        metadata: {
          category: item.category,
          itemType: item.type,
          keyword: extractKeyword(item.title)
        }
      });
    } catch (logErr) {
      console.error('Activity log error:', logErr);
    }

    auditLogger.log({
      req,
      actorId: req.user._id,
      action: 'CLAIM_SUBMITTED',
      category: 'CLAIM',
      severity: 'INFO',
      outcome: 'SUCCESS',
      statusCode: 201,
      targetType: 'Claim',
      targetId: claim._id,
      metadata: { itemId: item._id, claimType: 'auto_match' },
    });

    return res.status(201).json(claim);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'You have already submitted a claim for this item' });
    }
    console.error('createClaim:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

const getClaimStatus = async (req, res) => {
  try {
    const { itemId } = req.params;

    if (!itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid item id' });
    }

    const base = {
      hasClaimed: false,
      claimStatus: null,
      claimId: null,
      lostItemId: null,
      canClaim: false,
      canResubmit: false,
      rejectionReason: null,
      itemCustodyStatus: null,
      reason: null,
    };

    const item = await Item.findById(itemId).lean();
    if (!item) {
      return res.status(200).json({ ...base, reason: REASON.NOT_FOUND });
    }

    base.itemCustodyStatus = item.custodyStatus || null;

    const claim = await Claim.findOne({ itemId: item._id, claimant: req.user._id }).lean();
    if (claim) {
      const canResubmit =
        claim.status === 'rejected' &&
        (claim.retryCount || 0) < 1 &&
        !claim.isPermanentlyRejected &&
        item.custodyStatus !== 'returned' &&
        item.custodyStatus !== 'awaiting_pickup';

      let rejectionReason = claim.reason || claim.reasonText || null;
      if (!rejectionReason) {
        const rejAct = await Activity.findOne({ claimId: claim._id, type: 'claim_rejected' })
          .sort({ createdAt: -1 })
          .lean();
        if (rejAct?.metadata?.reason) {
          rejectionReason = rejAct.metadata.reason;
        }
      }

      const responsePayload = {
        hasClaimed: true,
        claimStatus: claim.status,
        claimId: String(claim._id),
        lostItemId: claim.lostItemId ? String(claim.lostItemId) : null,
        canClaim: false,
        canResubmit,
        rejectionReason,
        itemCustodyStatus: item.custodyStatus || null,
        reason: REASON.ALREADY,
      };

      if (claim.status === 'approved' && item.custodyStatus === 'awaiting_pickup') {
        responsePayload.collectFrom = item.custodyDepartment || item.custodyLocation || null;
      }

      return res.status(200).json(responsePayload);
    }

    if (item.type !== 'found') {
      return res.status(200).json({ ...base, reason: REASON.NOT_FOUND_TYPE });
    }

    if (item.status === 'resolved' || item.is_resolved === true) {
      return res.status(200).json({ ...base, reason: REASON.RESOLVED });
    }

    if (item.custodyStatus === 'awaiting_pickup') {
      return res.status(200).json({ ...base, reason: REASON.AWAITING_PICKUP });
    }

    if (item.postedBy.toString() === req.user._id.toString()) {
      return res.status(200).json({ ...base, reason: REASON.OWNER });
    }

    const userLostItems = await Item.find(getEligibleUserLostFilter(req.user._id)).lean();
    const best = pickBestMatchingLostForFound(item, userLostItems, req.user._id);
    if (!best) {
      return res.status(200).json({ ...base, reason: REASON.NO_MATCH });
    }

    return res.status(200).json({
      hasClaimed: false,
      claimStatus: null,
      claimId: null,
      canClaim: true,
      reason: null,
    });
  } catch (error) {
    console.error('getClaimStatus:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

const createManualClaim = async (req, res) => {
  try {
    const { itemId } = req.params;
    const { lostItemId, reasonType, reasonText } = req.body;

    if (!itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ message: 'Invalid found item id' });
    }
    if (!lostItemId || !mongoose.Types.ObjectId.isValid(lostItemId)) {
      return res.status(400).json({ message: 'Invalid lost item id' });
    }
    if (!reasonType) {
      return res.status(400).json({ message: 'Reason type is required' });
    }
    if (reasonText && (typeof reasonText !== 'string' || reasonText.trim().length > 1000)) {
      return res.status(400).json({ message: 'Reason text cannot exceed 1000 characters' });
    }

    const item = await Item.findById(itemId);
    if (!item) {
      return res.status(404).json({ message: 'Found item not found' });
    }
    if (item.custodyStatus === 'awaiting_pickup') {
      return res.status(409).json({ message: 'This item is already approved for another student.' });
    }
    if (item.custodyStatus !== 'department_received') {
      return res.status(400).json({ message: 'Cannot claim an item before it is physically received by the department.' });
    }
    if (item.type !== 'found') {
      return res.status(400).json({ message: 'Only found items can be claimed' });
    }
    if (item.status === 'resolved' || item.is_resolved === true) {
      return res.status(400).json({ message: 'Cannot claim a resolved item' });
    }
    if (item.postedBy.toString() === req.user._id.toString()) {
      return res.status(403).json({ message: 'You cannot claim your own item' });
    }

    const lostItem = await Item.findById(lostItemId);
    if (!lostItem) {
      return res.status(404).json({ message: 'Lost item not found' });
    }
    if (lostItem.type !== 'lost') {
      return res.status(400).json({ message: 'Selected item must be a lost item' });
    }
    if (lostItem.status === 'resolved' || lostItem.is_resolved === true) {
      return res.status(400).json({ message: 'Cannot use a resolved lost item for a claim' });
    }
    if (lostItem.postedBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'You must own the lost item to use it' });
    }

    // Check for duplicate manual claim for the exact same found item
    const existing = await Claim.findOne({
      itemId: item._id,
      claimant: req.user._id,
    });
    if (existing) {
      return res.status(409).json({ message: 'You have already submitted a claim for this item' });
    }

    const claim = await Claim.create({
      itemId: item._id,
      lostItemId: lostItem._id,
      claimant: req.user._id,
      status: 'pending',
      claimType: 'manual_review',
      manualReasonType: reasonType,
      manualReasonText: reasonText || '',
      department: item.custodyDepartment || item.custodyLocation || null,
    });

    try {
      await Activity.create({
        type: 'manual_review_requested',
        message: `User requested manual review for "${item.title}" using "${lostItem.title}"`,
        actorName: req.user.name,
        actorEmail: req.user.email,
        itemTitle: item.title,
        relatedItemTitle: lostItem.title,
        claimId: claim._id,
        itemId: item._id,
        userId: req.user._id,
        metadata: {
          category: item.category,
          itemType: item.type,
          keyword: extractKeyword(item.title)
        }
      });
    } catch (logErr) {
      console.error('Activity log error:', logErr);
    }

    auditLogger.log({
      req,
      actorId: req.user._id,
      action: 'CLAIM_SUBMITTED',
      category: 'CLAIM',
      severity: 'INFO',
      outcome: 'SUCCESS',
      statusCode: 201,
      targetType: 'Claim',
      targetId: claim._id,
      metadata: { itemId: item._id, claimType: 'manual_review', reasonType },
    });

    return res.status(201).json({ message: 'Manual review requested successfully', claim });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'You have already submitted a claim for this item' });
    }
    console.error('createManualClaim:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

const getReceivedClaims = async (req, res) => {
  try {
    const userFoundItems = await Item.find({
      type: 'found',
      postedBy: req.user._id,
    }).select('_id');

    const foundItemIds = userFoundItems.map(item => item._id);

    const receivedClaims = await Claim.find({ itemId: { $in: foundItemIds } })
      .populate('itemId', PUBLIC_ITEM_FIELDS)
      .populate('lostItemId', PUBLIC_ITEM_FIELDS)
      .populate('claimant', STAFF_USER_FIELDS)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    // Sort pending claims first
    receivedClaims.sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (a.status !== 'pending' && b.status === 'pending') return 1;
      return 0;
    });

    res.status(200).json(receivedClaims);
  } catch (error) {
    console.error('getReceivedClaims error:', error);
    res.status(500).json({ message: 'Server error fetching received claims' });
  }
};

const getMyClaims = async (req, res) => {
  try {
    const claims = await Claim.find({ claimant: req.user._id })
      .populate('itemId', `${PUBLIC_ITEM_FIELDS} custodyLocation custodyDepartment`)
      .populate('lostItemId', PUBLIC_ITEM_FIELDS)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const sanitizedClaims = claims.map((c) => {
      const isApprovedPickup =
        c.status === 'approved' && c.itemId?.custodyStatus === 'awaiting_pickup';
      const collectFrom = isApprovedPickup
        ? c.itemId.custodyDepartment || c.itemId.custodyLocation || null
        : undefined;
      if (c.itemId && typeof c.itemId === 'object') {
        const { custodyLocation: _loc, custodyDepartment: _dept, ...publicItem } = c.itemId;
        return {
          ...c,
          itemId: publicItem,
          ...(collectFrom !== undefined ? { collectFrom } : {}),
        };
      }
      return c;
    });

    res.status(200).json(sanitizedClaims);
  } catch (error) {
    console.error('getMyClaims error:', error);
    res.status(500).json({ message: 'Server error fetching your claims' });
  }
};

const getDepartmentClaims = async (req, res) => {
  try {
    if (!req.user || req.user.role !== 'faculty') {
      return res.status(403).json({ message: 'Access denied. Faculty role required.' });
    }

    const claims = await Claim.find({ status: 'pending', department: req.user.department })
      .populate('claimant', STAFF_USER_FIELDS)
      .populate({
        path: 'itemId',
        select: PUBLIC_ITEM_FIELDS,
        populate: { path: 'postedBy', select: STAFF_USER_FIELDS },
      })
      .populate({
        path: 'lostItemId',
        select: PUBLIC_ITEM_FIELDS,
        populate: { path: 'postedBy', select: STAFF_USER_FIELDS },
      })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();

    const validClaims = claims.filter(
      (claim) => claim.itemId && claim.itemId.custodyStatus === 'department_received'
    );

    return res.status(200).json(validClaims);
  } catch (error) {
    console.error('getDepartmentClaims error:', error);
    return res.status(500).json({ message: 'Server error fetching department claims' });
  }
};

const approveClaim = async (req, res) => {
  if (!req.user || req.user.role !== 'faculty') {
    return res.status(403).json({ message: 'Access denied. Faculty role required.' });
  }

  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ message: 'Invalid claim ID' });
  }

  const { verificationMethod, verificationNotes } = req.body || {};
  if (
    !verificationMethod ||
    !verificationNotes ||
    !verificationMethod.toString().trim() ||
    !verificationNotes.toString().trim()
  ) {
    return res.status(400).json({
      message: 'Verification method and verification notes are required to approve claim.',
    });
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const claim = await Claim.findById(id)
      .populate('claimant', STAFF_USER_FIELDS)
      .populate('itemId')
      .populate('lostItemId')
      .session(session);

    if (!claim) {
      await session.abortTransaction();
      return res.status(404).json({ message: 'Claim not found' });
    }

    const facultyDept = typeof req.user.department === 'string' ? req.user.department : '';
    if (!facultyDept.trim() || claim.department !== facultyDept) {
      await session.abortTransaction();
      return res.status(403).json({ message: 'Not authorized to decide claims for this department.' });
    }

    if (!claim.itemId) {
      await session.abortTransaction();
      return res.status(400).json({ message: 'Associated item for this claim could not be found' });
    }

    const isReadyForPickup = claim.itemId.custodyStatus === 'ready_for_pickup';

    if (!isReadyForPickup && claim.status !== 'pending') {
      await session.abortTransaction();
      return res.status(400).json({ message: `Claim is already ${claim.status}` });
    }

    // Handle ready_for_pickup handover following resolved dispute
    if (isReadyForPickup) {
      // 1. Query Dispute collection for the resolved dispute linked to this itemId
      const dispute = await Dispute.findOne({
        itemId: claim.itemId._id,
        status: { $in: ['resolved', 'ready_for_pickup'] },
      }).sort({ updatedAt: -1 }).session(session);

      if (!dispute || !dispute.challengerId) {
        await session.abortTransaction();
        return res.status(409).json({
          message: 'A resolved dispute is required to approve this handover.',
        });
      }

      const claimUserId = (claim.claimant?._id || claim.claimant)?.toString();
      const disputeChallengerId = (dispute.challengerId?._id || dispute.challengerId)?.toString();
      if (!claimUserId || claimUserId !== disputeChallengerId) {
        await session.abortTransaction();
        return res.status(409).json({
          message: 'Only the dispute challenger can receive this item.',
        });
      }

      const originalOwnerId = dispute.currentOwnerId;

      // 2. Find original incorrect claim and update status to 'revoked'
      let incorrectClaim = null;
      if (originalOwnerId) {
        incorrectClaim = await Claim.findOne({
          itemId: claim.itemId._id,
          claimant: originalOwnerId,
        }).session(session);
      }
      if (!incorrectClaim) {
        incorrectClaim = await Claim.findOne({
          itemId: claim.itemId._id,
          _id: { $ne: claim._id },
          status: 'approved',
        }).session(session);
      }

      if (incorrectClaim) {
        incorrectClaim.status = 'revoked';
        incorrectClaim.reason = 'Claim revoked following dispute resolution and handover to rightful owner.';
        await incorrectClaim.save({ session });
      }

      // 3. Find/approve challenger's claim
      claim.status = 'approved';
      claim.verificationMethod = verificationMethod.toString().trim();
      claim.verificationNotes = verificationNotes.toString().trim();
      await claim.save({ session });

      // 4. Update Item
      claim.itemId.status = 'resolved';
      claim.itemId.is_resolved = true;
      claim.itemId.custodyStatus = 'returned';
      claim.itemId.handoverDate = new Date();
      claim.itemId.handoverNotes = verificationNotes.toString().trim();
      await claim.itemId.save({ session });

      if (claim.lostItemId) {
        await Item.findByIdAndUpdate(claim.lostItemId._id || claim.lostItemId, {
          status: 'resolved',
          is_resolved: true,
        }, { session });
      }

      // 5. Log Activity (type: 'handover_completed')
      await Activity.create([
        {
          type: 'handover_completed',
          message: `Department (${req.user.department || req.user.role || 'Staff'}) handed over recovered item "${claim.itemId.title}" to rightful owner ${claim.claimant?.name || 'claimant'}. Verification: ${claim.verificationMethod}.`,
          actorName: req.user.name,
          actorEmail: req.user.email,
          itemTitle: claim.itemId.title,
          relatedItemTitle: claim.lostItemId ? claim.lostItemId.title : null,
          claimId: claim._id,
          itemId: claim.itemId._id,
          userId: claim.claimant?._id || claim.claimant,
          metadata: {
            disputeId: dispute?._id || null,
            challengerId: claim.claimant?._id || claim.claimant,
            revokedClaimOwnerId: originalOwnerId || null,
            verificationMethod: claim.verificationMethod,
            verificationNotes: claim.verificationNotes,
            custodyStatus: 'returned',
          },
        }
      ], { session, ordered: true });

      await session.commitTransaction();

      return res.status(200).json({
        message: 'Claim approved and recovered item custody marked as returned successfully',
        approvedClaim: claim,
        revokedClaim: incorrectClaim,
      });
    }

    // Set the claim status to 'approved' and save audit verification fields
    claim.status = 'approved';
    claim.verificationMethod = verificationMethod.toString().trim();
    claim.verificationNotes = verificationNotes.toString().trim();
    await claim.save({ session });

    // Mark Found Item as awaiting_pickup (item is not returned until physical handover)
    await Item.findByIdAndUpdate(claim.itemId._id, {
      custodyStatus: 'awaiting_pickup',
    }, { session });

    // Reject all other pending claims for this exact itemId
    const otherClaims = await Claim.updateMany(
      { itemId: claim.itemId._id, _id: { $ne: claim._id }, status: 'pending' },
      {
        $set: {
          status: 'rejected',
          reason: 'Item was successfully claimed by another user.',
          isPermanentlyRejected: true,
        },
      },
      { session }
    );

    // Create Activity log entries (item_resolved is deferred until mark-handed-over)
    const activitiesToLog = [
      {
        type: 'claim_approved',
        message: `Faculty member (${req.user.name}) approved claim for "${claim.itemId.title}". Verification: ${claim.verificationMethod}.`,
        actorName: req.user.name,
        actorEmail: req.user.email,
        itemTitle: claim.itemId.title,
        relatedItemTitle: claim.lostItemId ? claim.lostItemId.title : null,
        claimId: claim._id,
        itemId: claim.itemId._id,
        userId: req.user._id,
        metadata: {
          verificationMethod: claim.verificationMethod,
          verificationNotes: claim.verificationNotes,
        },
      }
    ];

    if (otherClaims.modifiedCount > 0) {
      activitiesToLog.push({
        type: 'claim_auto_rejected',
        message: `${otherClaims.modifiedCount} other claim(s) for "${claim.itemId.title}" were automatically rejected following department handover.`,
        actorName: 'System',
        itemId: claim.itemId._id,
      });
    }

    await Activity.create(activitiesToLog, { session, ordered: true });

    await session.commitTransaction();

    auditLogger.log({
      req,
      actorId: req.user._id,
      action: 'CLAIM_APPROVED',
      category: 'CLAIM',
      severity: 'INFO',
      outcome: 'SUCCESS',
      statusCode: 200,
      targetType: 'Claim',
      targetId: claim._id,
      metadata: { itemId: claim.itemId?._id || claim.itemId, verificationMethod: claim.verificationMethod },
    });

    return res.status(200).json({
      message: 'Claim approved. The item is ready for collection.',
      approvedClaim: claim,
      autoRejectedCount: otherClaims.modifiedCount || 0,
    });
  } catch (error) {
    await session.abortTransaction();
    console.error('approveClaim error:', error);
    return res.status(500).json({ message: 'Server error approving claim' });
  } finally {
    session.endSession();
  }
};

const facultyApproveClaim = approveClaim;

const rejectClaim = async (req, res) => {
  try {
    if (!req.user || req.user.role !== 'faculty') {
      return res.status(403).json({ message: 'Access denied. Faculty role required.' });
    }

    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid claim ID' });
    }

    const claim = await Claim.findById(id)
      .populate('claimant', STAFF_USER_FIELDS)
      .populate('itemId', PUBLIC_ITEM_FIELDS);

    if (!claim) {
      return res.status(404).json({ message: 'Claim not found' });
    }

    const facultyDept = typeof req.user.department === 'string' ? req.user.department : '';
    if (!facultyDept.trim() || claim.department !== facultyDept) {
      return res.status(403).json({ message: 'Not authorized to decide claims for this department.' });
    }

    if (claim.status !== 'pending') {
      return res.status(400).json({ message: `Claim is already ${claim.status}` });
    }

    const { reason, preventResubmit } = req.body || {};

    claim.status = 'rejected';
    if (reason) {
      claim.set('reason', reason, { strict: false });
    }
    if (preventResubmit === true) {
      claim.isPermanentlyRejected = true;
    }
    await claim.save();

    if (claim.lostItemId) {
      await Item.findByIdAndUpdate(claim.lostItemId._id || claim.lostItemId, { isHidden: true });
    }

    try {
      await Activity.create({
        type: 'claim_rejected',
        message: `Faculty member (${req.user.name}) rejected claim for "${claim.itemId?.title || 'item'}" by ${claim.claimant?.name || 'claimant'}.${reason ? ` Reason: ${reason}` : ''}`,
        actorName: req.user.name,
        actorEmail: req.user.email,
        itemTitle: claim.itemId?.title || null,
        claimId: claim._id,
        itemId: claim.itemId?._id || null,
        userId: req.user._id,
        metadata: {
          reason: reason || null,
        },
      });
    } catch (logErr) {
      console.error('Activity log error (reject claim):', logErr);
    }

    auditLogger.log({
      req,
      actorId: req.user._id,
      action: 'CLAIM_REJECTED',
      category: 'CLAIM',
      severity: 'INFO',
      outcome: 'SUCCESS',
      statusCode: 200,
      targetType: 'Claim',
      targetId: claim._id,
      metadata: { itemId: claim.itemId?._id || claim.itemId, reason },
    });

    return res.status(200).json({
      message: 'Claim rejected successfully',
      rejectedClaim: claim,
    });
  } catch (error) {
    console.error('rejectClaim error:', error);
    return res.status(500).json({ message: 'Server error rejecting claim' });
  }
};

const getRecentlyReturned = async (req, res) => {
  try {
    const now = Date.now();
    const claims = await Claim.find({
      status: 'approved',
    })
      .populate('itemId', `${PUBLIC_ITEM_FIELDS} handoverDate`)
      .populate('lostItemId', PUBLIC_ITEM_FIELDS)
      .populate('claimant', PUBLIC_USER_FIELDS)
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    const returnedClaims = claims
      .filter(
        (claim) =>
          claim.itemId &&
          claim.itemId.custodyStatus === 'returned' &&
          isWithinDisputeWindow(claim.itemId, now)
      )
      .sort(
        (a, b) =>
          new Date(b.itemId.handoverDate).getTime() -
          new Date(a.itemId.handoverDate).getTime()
      )
      .map((claim) => {
        const canDispute = computeCanDispute({
          item: claim.itemId,
          userId: req.user?._id,
          approvedClaimantId: claim.claimant?._id || claim.claimant,
          now,
        });
        const itemCopy = { ...claim.itemId };
        delete itemCopy.handoverDate;
        return {
          ...claim,
          itemId: itemCopy,
          canDispute,
        };
      });

    return res.status(200).json(returnedClaims);
  } catch (error) {
    console.error('getRecentlyReturned error:', error);
    return res.status(500).json({ message: 'Server error fetching recently returned claims' });
  }
};

const getAwaitingPickupClaims = async (req, res) => {
  try {
    if (!req.user || req.user.role !== 'faculty') {
      return res.status(403).json({ message: 'Access denied. Faculty role required.' });
    }
    const department = typeof req.user.department === 'string' ? req.user.department : '';
    if (!department.trim()) {
      return res.status(200).json([]);
    }

    const claims = await Claim.find({ status: 'approved', department })
      .populate('claimant', STAFF_USER_FIELDS)
      .populate({
        path: 'itemId',
        select: PUBLIC_ITEM_FIELDS,
        populate: { path: 'postedBy', select: STAFF_USER_FIELDS },
      })
      .populate({
        path: 'lostItemId',
        select: PUBLIC_ITEM_FIELDS,
        populate: { path: 'postedBy', select: STAFF_USER_FIELDS },
      })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();

    const awaitingClaims = claims.filter(
      (claim) => claim.itemId && claim.itemId.custodyStatus === 'awaiting_pickup'
    );

    return res.status(200).json(awaitingClaims);
  } catch (error) {
    console.error('getAwaitingPickupClaims error:', error);
    return res.status(500).json({ message: 'Server error fetching awaiting pickup claims' });
  }
};

const performMarkClaimHandedOver = async (res, {
  claimId,
  actorName,
  actorEmail,
  actorUserId = null,
  actorRole = null,
  requireDepartment = false,
  department = null,
}) => {
  if (!claimId || !mongoose.Types.ObjectId.isValid(claimId)) {
    return res.status(400).json({ message: 'Invalid claim ID' });
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const claim = await Claim.findById(claimId)
      .populate('claimant', STAFF_USER_FIELDS)
      .populate('itemId')
      .populate('lostItemId')
      .session(session);

    if (!claim) {
      await session.abortTransaction();
      return res.status(404).json({ message: 'Claim not found' });
    }

    if (claim.status !== 'approved') {
      await session.abortTransaction();
      return res.status(409).json({ message: 'Only an approved claim can be marked as handed over.' });
    }

    if (requireDepartment && (!department || claim.department !== department)) {
      await session.abortTransaction();
      return res.status(403).json({ message: 'Not authorized to hand over claims for this department.' });
    }

    if (!claim.itemId || claim.itemId.custodyStatus !== 'awaiting_pickup') {
      await session.abortTransaction();
      return res.status(409).json({ message: 'This item is not awaiting pickup.' });
    }

    const now = new Date();

    await Item.findByIdAndUpdate(
      claim.itemId._id,
      {
        status: 'resolved',
        is_resolved: true,
        custodyStatus: 'returned',
        handoverDate: now,
      },
      { session }
    );

    if (claim.lostItemId) {
      await Item.findByIdAndUpdate(
        claim.lostItemId._id || claim.lostItemId,
        {
          status: 'resolved',
          is_resolved: true,
        },
        { session }
      );
    }

    await Claim.findByIdAndUpdate(
      claim._id,
      { $set: { updatedAt: now } },
      { session }
    );

    await Activity.create(
      [
        {
          type: 'item_resolved',
          message: `${actorName === 'Admin' ? 'Admin' : `Department (${department || 'Faculty'})`} handed over item "${claim.itemId.title}" to ${claim.claimant?.name || 'claimant'}.${claim.verificationMethod ? ` Verification: ${claim.verificationMethod}.` : ''}${claim.verificationNotes ? ` Notes: "${claim.verificationNotes}".` : ''}`,
          actorName,
          actorEmail,
          itemTitle: claim.itemId.title,
          relatedItemTitle: claim.lostItemId ? claim.lostItemId.title : null,
          claimId: claim._id,
          itemId: claim.itemId._id,
          userId: actorUserId,
          metadata: {
            category: claim.itemId.category || null,
            keyword: extractKeyword(claim.itemId.title),
            department: department || claim.department || null,
            role: actorRole,
            verificationMethod: claim.verificationMethod || null,
            verificationNotes: claim.verificationNotes || null,
          },
        },
      ],
      { session, ordered: true }
    );

    await session.commitTransaction();

    return res.status(200).json({
      message: 'Item marked as handed over successfully.',
      claim,
    });
  } catch (error) {
    await session.abortTransaction();
    console.error('performMarkClaimHandedOver error:', error);
    return res.status(500).json({ message: 'Server error marking item as handed over' });
  } finally {
    session.endSession();
  }
};

const markClaimHandedOver = async (req, res) => {
  if (!req.user || req.user.role !== 'faculty') {
    return res.status(403).json({ message: 'Access denied. Faculty role required.' });
  }
  return performMarkClaimHandedOver(res, {
    claimId: req.params.id,
    actorName: req.user.name,
    actorEmail: req.user.email,
    actorUserId: req.user._id,
    actorRole: req.user.role,
    requireDepartment: true,
    department: req.user.department || null,
  });
};

const resubmitClaim = async (req, res) => {
  try {
    const { id } = req.params;
    const { lostItemId, reasonType, reasonText, manualReasonType, manualReasonText } = req.body || {};

    if (reasonText && (typeof reasonText !== 'string' || reasonText.trim().length > 1000)) {
      return res.status(400).json({ message: 'Reason text cannot exceed 1000 characters' });
    }
    if (manualReasonText && (typeof manualReasonText !== 'string' || manualReasonText.trim().length > 1000)) {
      return res.status(400).json({ message: 'Reason text cannot exceed 1000 characters' });
    }

    const claim = await Claim.findById(id).populate('itemId', PUBLIC_ITEM_FIELDS);
    if (!claim) {
      return res.status(404).json({ message: 'Claim not found' });
    }

    if (claim.claimant.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized to modify this record' });
    }

    if (claim.isPermanentlyRejected || (claim.retryCount || 0) >= 1) {
      return res.status(403).json({ message: 'Claim cannot be resubmitted.' });
    }

    if (claim.itemId?.custodyStatus === 'awaiting_pickup') {
      return res.status(409).json({ message: 'This item is already approved for another student.' });
    }

    if (claim.itemId?.custodyStatus === 'returned') {
      return res.status(400).json({ message: 'This item has already been returned to someone else.' });
    }

    if (req.user.role !== 'admin') {
      if (claim.status !== 'rejected') {
        return res.status(409).json({ message: 'Only a rejected claim can be resubmitted.' });
      }
      const targetLostItemId =
        lostItemId !== undefined && lostItemId !== null && lostItemId !== ''
          ? lostItemId
          : claim.lostItemId?._id || claim.lostItemId;
      if (!targetLostItemId || !mongoose.Types.ObjectId.isValid(targetLostItemId)) {
        return res.status(400).json({ message: 'Select one of your own open lost reports.' });
      }
      const lostItem = await Item.findById(targetLostItemId);
      if (
        !lostItem ||
        !lostItem.postedBy ||
        lostItem.postedBy.toString() !== claim.claimant.toString() ||
        lostItem.type !== 'lost' ||
        lostItem.status === 'resolved' ||
        lostItem.is_resolved === true
      ) {
        return res.status(400).json({ message: 'Select one of your own open lost reports.' });
      }
    }

    if (lostItemId && mongoose.Types.ObjectId.isValid(lostItemId)) {
      claim.lostItemId = lostItemId;
      await Item.findByIdAndUpdate(lostItemId, { isHidden: false });
    } else if (claim.lostItemId) {
      await Item.findByIdAndUpdate(claim.lostItemId._id || claim.lostItemId, { isHidden: false });
    }

    const selectedReasonType = reasonType || manualReasonType;
    if (selectedReasonType) {
      claim.manualReasonType = selectedReasonType;
    }
    const selectedReasonText = reasonText !== undefined ? reasonText : manualReasonText;
    if (selectedReasonText !== undefined) {
      claim.manualReasonText = selectedReasonText;
    }

    claim.retryCount = (claim.retryCount || 0) + 1;
    claim.status = 'pending';
    await claim.save();

    try {
      await Activity.create({
        type: 'claim_submitted',
        message: `User resubmitted their claim (Attempt 2 of 2)`,
        actorName: req.user.name,
        actorEmail: req.user.email,
        claimId: claim._id,
        itemId: claim.itemId,
        userId: req.user._id,
        metadata: {
          retryCount: claim.retryCount,
          reasonType: claim.manualReasonType,
        },
      });
    } catch (actErr) {
      console.error('Failed to log activity for resubmitClaim:', actErr);
    }

    return res.status(200).json({
      message: 'Claim resubmitted successfully',
      claim,
    });
  } catch (error) {
    console.error('resubmitClaim error:', error);
    return res.status(500).json({ message: 'Server error resubmitting claim' });
  }
};

const updateClaim = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid claim ID' });
    }

    const claim = await Claim.findById(id);
    if (!claim) {
      return res.status(404).json({ message: 'Claim not found' });
    }

    // Strict Ownership Check (BOLA Protection)
    if (claim.claimant.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized to modify this record' });
    }

    if (claim.status !== 'pending') {
      return res.status(400).json({ message: `Cannot modify a claim that is already ${claim.status}` });
    }

    const { manualReasonType, manualReasonText, reason } = req.body || {};
    if (manualReasonType !== undefined) claim.manualReasonType = manualReasonType;
    if (manualReasonText !== undefined) claim.manualReasonText = manualReasonText;
    if (reason !== undefined) claim.reason = reason;

    await claim.save();
    return res.status(200).json({ message: 'Claim updated successfully', claim });
  } catch (error) {
    console.error('updateClaim error:', error);
    return res.status(500).json({ message: 'Server error updating claim' });
  }
};

const deleteClaim = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid claim ID' });
    }

    const claim = await Claim.findById(id);
    if (!claim) {
      return res.status(404).json({ message: 'Claim not found' });
    }

    // Strict Ownership Check (BOLA Protection)
    if (claim.claimant.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized to modify this record' });
    }

    if (req.user.role !== 'admin') {
      if (claim.status !== 'pending' || (claim.retryCount || 0) > 0) {
        return res.status(409).json({ message: 'This claim can no longer be deleted.' });
      }
    }

    await claim.deleteOne();
    return res.status(200).json({ message: 'Claim deleted successfully' });
  } catch (error) {
    console.error('deleteClaim error:', error);
    return res.status(500).json({ message: 'Server error deleting claim' });
  }
};

const getAllClaims = async (req, res) => {
  try {
    const claims = await Claim.find()
      .populate('itemId', PUBLIC_ITEM_FIELDS)
      .populate('lostItemId', PUBLIC_ITEM_FIELDS)
      .populate('claimant', PUBLIC_USER_FIELDS)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return res.status(200).json(claims);
  } catch (error) {
    return res.status(500).json({ message: 'Server error fetching claims' });
  }
};

const getUserClaims = getMyClaims;

module.exports = {
  createClaim,
  getClaimStatus,
  createManualClaim,
  getReceivedClaims,
  getMyClaims,
  getDepartmentClaims,
  approveClaim,
  facultyApproveClaim,
  rejectClaim,
  getRecentlyReturned,
  getAwaitingPickupClaims,
  markClaimHandedOver,
  performMarkClaimHandedOver,
  resubmitClaim,
  updateClaim,
  deleteClaim,
  getAllClaims,
  getUserClaims,
};


"use strict";

function canBrowseExhibitions(db, userId) {
  return Boolean(userId && db.get(`SELECT 1 FROM ut_group_members m JOIN ut_groups g ON g.id=m.group_id
    WHERE m.user_id=? AND m.can_browse_exhibitions=1 AND g.deleted_at IS NULL`, [userId]));
}

// Preserve consent restrictions for historical organization-linked votes.
function canReadGroupActivity(db, groupId, participantId) {
  if (!groupId) return true;
  const org = db.get("SELECT organization_id FROM organization_groups WHERE group_id=?", [groupId]);
  if (!org) return true;
  if (!participantId) return false;
  return !!db.get(`SELECT 1 FROM organization_consents c JOIN organization_members m
    ON m.organization_id=c.organization_id AND m.user_id=c.participant_id AND m.active=1
    WHERE c.organization_id=? AND c.participant_id=? AND c.purpose='staff_review'
    AND c.scope='activity' AND c.revoked_at IS NULL`, [org.organization_id,participantId]);
}

module.exports = { canBrowseExhibitions, canReadGroupActivity };

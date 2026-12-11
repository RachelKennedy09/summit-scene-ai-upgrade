import express from "express";

import authMiddleware from "../middleware/auth.js";
import isAdmin from "../middleware/isAdmin.js";
import Event from "../models/Event.js";
import EventSource from "../models/EventSource.js";
import ImportCandidate from "../models/ImportCandidate.js";
import { findDuplicateEvent } from "../services/eventImporter/detectDuplicate.js";
import { runEventImport } from "../services/eventImporter/runEventImport.js";
import { importJobs } from "../services/eventImporter/importJobs.js";
import { buildSourceSnapshot } from "../services/eventImporter/sourceSync.js";
import { STARTER_EVENT_SOURCES } from "../services/eventImporter/starterSources.js";
import { getEventListingType } from "../../utils/eventCategory.js";

const router = express.Router();

function normalizeString(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function getBowValleyDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function pastListingDateQuery(today) {
  return { $or: [
    { endDate: { $lt: today } },
    { startDate: { $lt: today }, $or: [{ endDate: { $exists: false } }, { endDate: null }, { endDate: "" }] },
  ] };
}

function isDateRange(startDate, endDate) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(String(startDate || "")) &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(endDate || "")) &&
    endDate > startDate
  );
}

function normalizeRecurrence(value) {
  if (!value || typeof value !== "object") return undefined;

  const weekdays = Array.isArray(value.weekdays)
    ? value.weekdays.filter(Boolean)
    : [];
  const dates = Array.isArray(value.dates) ? value.dates.filter(Boolean) : [];

  return {
    frequency: normalizeString(value.frequency) || "daily",
    untilDate: normalizeString(value.untilDate),
    weekdays,
    dates,
  };
}

function candidateToEventPayload(candidate, overrides = {}, userId) {
  const merged = { ...candidate.toObject(), ...overrides };
  const venue = normalizeString(merged.venue);
  const address = normalizeString(merged.address);
  const sourceUrl = normalizeString(merged.sourceUrl);
  const ticketUrl = normalizeString(merged.ticketUrl);
  const startDate = normalizeString(merged.startDate);
  const endDate = normalizeString(merged.endDate);
  const hasDateRange = isDateRange(startDate, endDate);
  const mergedRecurrence = normalizeRecurrence(merged.recurrence);
  const isRecurring = merged.scheduleType === "recurring" || hasDateRange;

  return {
    title: normalizeString(merged.title),
    description: normalizeString(merged.description),
    town: normalizeString(merged.town),
    listingType: getEventListingType(merged),
    category: normalizeString(merged.category || "Other"),
    categories: Array.isArray(merged.categories) && merged.categories.length
      ? merged.categories
      : [normalizeString(merged.category || "Other")],
    date: startDate,
    time: normalizeString(merged.startTime),
    endTime: normalizeString(merged.endTime),
    scheduleType: isRecurring ? "recurring" : "single",
    isAllDay: false,
    recurrence: isRecurring
      ? mergedRecurrence
        ? {
            ...mergedRecurrence,
            untilDate: mergedRecurrence.untilDate || (hasDateRange ? endDate : undefined),
          }
        : {
          frequency: "daily",
          untilDate: endDate,
          weekdays: [],
          dates: [],
        }
      : undefined,
    locationName: venue,
    address,
    latitude: merged.latitude,
    longitude: merged.longitude,
    location: [venue, address].filter(Boolean).join(" - ") || undefined,
    imageUrl: normalizeString(merged.imageUrl),
    bookingUrl: ticketUrl || sourceUrl,
    bookingRequired: false,
    priceRange: normalizeString(merged.price),
    importedBySummitScene: true,
    sourceUrl,
    sourceName: normalizeString(merged.sourceName),
    sourceMissingSince: merged.sourceMissingSince,
    sourceMissingChecks: merged.sourceMissingChecks || 0,
    needsImportReview: Boolean(merged.needsReview),
    importReviewReason: normalizeString(merged.reviewReason),
    sourceSnapshot: merged.sourceSnapshot,
    sourceChangeDiff: merged.sourceChangeDiff,
    sourceLastChangedAt: merged.sourceLastChangedAt,
    lastSyncedAt: merged.lastSeenAt,
    createdBy: userId,
  };
}

function normalizeComparable(value) {
  if (value === undefined || value === null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value?.toObject === "function") return normalizeComparable(value.toObject());
  if (typeof value === "string") return value.trim().replace(/\s+/g, " ");
  if (Array.isArray(value)) return value.map(normalizeComparable);
  if (typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = normalizeComparable(value[key]);
      return result;
    }, {});
  }
  return value;
}

function normalizedComparable(value) {
  return JSON.stringify(normalizeComparable(value));
}

function keepPublishedManualEdits(payload, event, sourceSnapshot = {}, sourceChangeDiff = {}, hasAcceptedSnapshot = false) {
  const fieldMap = [
    ["title", "title"], ["description", "description"], ["town", "town"],
    ["listingType", "listingType"], ["category", "category"], ["categories", "categories"],
    ["venue", "locationName"], ["address", "address"], ["startDate", "date"],
    ["startTime", "time"], ["endTime", "endTime"], ["scheduleType", "scheduleType"],
    ["recurrence", "recurrence"], ["price", "priceRange"], ["ticketUrl", "bookingUrl"],
    ["imageUrl", "imageUrl"],
  ];
  let preservedVenue = false;
  let preservedAddress = false;
  for (const [sourceField, eventField] of fieldMap) {
    const liveValue = event[eventField];
    const baseline = !hasAcceptedSnapshot && Object.prototype.hasOwnProperty.call(sourceChangeDiff, sourceField)
      ? sourceChangeDiff[sourceField]?.previous
      : sourceSnapshot[sourceField];
    if (sourceField === "ticketUrl" && !baseline) baseline = sourceSnapshot.sourceUrl;
    if (normalizedComparable(liveValue) !== normalizedComparable(baseline)) {
      payload[eventField] = liveValue;
      if (sourceField === "venue") preservedVenue = true;
      if (sourceField === "address") preservedAddress = true;
    }
  }
  if (preservedVenue || preservedAddress) {
    payload.location = [payload.locationName, payload.address].filter(Boolean).join(" - ") || undefined;
  }
  return payload;
}

async function checkLiveDuplicate(payload, candidate) {
  const existing = await Event.find({ town: payload.town,
    $or: [{ date: payload.date }, { scheduleType: "recurring" }] })
    .select("title town date time locationName location bookingUrl sourceUrl scheduleType recurrence").limit(2000);
  const duplicate = findDuplicateEvent(payload, existing);
  if (duplicate) {
    candidate.status = "duplicate";
    candidate.needsReview = false;
    candidate.reviewReason = undefined;
    candidate.duplicateOf = duplicate.event._id;
    candidate.importNotes = `Already published: ${duplicate.reason}`;
    await candidate.save();
  }
  return duplicate;
}

function acceptReview(candidate, overrides = {}) {
  // Retain admin corrections without replacing the separate source baseline.
  for (const field of [...Object.keys(buildSourceSnapshot(overrides)), "latitude", "longitude", "imageUrl"]) {
    if (overrides[field] !== undefined) candidate[field] = overrides[field];
  }
  candidate.needsReview = false;
  candidate.reviewReason = undefined;
  candidate.sourceMissingSince = undefined;
  candidate.sourceMissingChecks = 0;
  candidate.sourceChangeDiff = {};
  candidate.acceptedSourceSnapshot = candidate.sourceSnapshot || {};
}

function candidateToDuplicateComparable(candidate) {
  return {
    _id: candidate._id,
    title: candidate.title,
    town: candidate.town,
    date: candidate.startDate,
    time: candidate.startTime,
    locationName: candidate.venue,
    location: candidate.venue,
    bookingUrl: candidate.ticketUrl,
    sourceUrl: candidate.sourceUrl,
    scheduleType: candidate.scheduleType,
    recurrence: candidate.recurrence,
  };
}

router.get("/candidates", authMiddleware, isAdmin, async (req, res) => {
  try {
    const status = normalizeString(req.query?.status) || "pending";
    const today = getBowValleyDate();
    const query =
      status === "expired"
        ? { $or: [
            { status: "expired" },
            { status: "pending", ...pastListingDateQuery(today) },
          ] }
        : status === "all"
        ? {}
        : status === "review" || status === "needs-review"
          ? { needsReview: true, status: { $in: ["pending", "approved", "error"] } }
          : status === "pending"
            ? { $or: [{ status: "pending" }, { needsReview: true, status: { $in: ["approved", "error"] } }] }
            : { status };
    const parsedSkip = Number.parseInt(req.query?.skip, 10);
    const skip = Number.isFinite(parsedSkip) ? Math.max(0, Math.min(parsedSkip, 100000)) : 0;
    const candidates = await ImportCandidate.find(query)
      .sort({ needsReview: -1, sourceLastChangedAt: -1, discoveredAt: -1, _id: -1 })
      .skip(skip)
      .limit(100)
      .populate("duplicateOf", "title town date locationName")
      .populate("approvedEvent", "title town date");

    return res.json(candidates);
  } catch (error) {
    console.error("Error loading import candidates:", error);
    return res.status(500).json({ message: "Could not load import candidates." });
  }
});

router.get("/candidates/:id", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidate = await ImportCandidate.findById(req.params.id)
      .populate("duplicateOf", "title town date locationName")
      .populate("approvedEvent", "title town date");
    if (!candidate) return res.status(404).json({ message: "Candidate not found." });
    return res.json(candidate);
  } catch (error) {
    console.error("Error loading import candidate:", error);
    return res.status(500).json({ message: "Could not load import candidate." });
  }
});

router.patch("/candidates/:id", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidate = await ImportCandidate.findById(req.params.id);
    if (!candidate) return res.status(404).json({ message: "Candidate not found." });
    if (candidate.status !== "pending") {
      return res.status(400).json({ message: "Only pending candidates can be edited." });
    }

    const allowedFields = [
      "title",
      "description",
      "town",
      "listingType",
      "category",
      "categories",
      "venue",
      "address",
      "latitude",
      "longitude",
      "startDate",
      "endDate",
      "startTime",
      "endTime",
      "scheduleType",
      "recurrence",
      "price",
      "ticketUrl",
      "imageUrl",
      "importNotes",
    ];

    for (const field of allowedFields) {
      if (req.body?.[field] !== undefined) {
        candidate[field] = req.body[field];
      }
    }

    await candidate.save();
    return res.json(candidate);
  } catch (error) {
    console.error("Error updating import candidate:", error);
    return res.status(400).json({
      message: error.message || "Could not update import candidate.",
    });
  }
});

router.post("/candidates/reject-selected", authMiddleware, isAdmin, async (req, res) => {
  const requestedIds = req.body?.candidateIds;
  if (!Array.isArray(requestedIds) || requestedIds.length === 0 || requestedIds.length > 100 ||
      requestedIds.some((id) => typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id))) {
    return res.status(400).json({ message: "Select between 1 and 100 valid imported events." });
  }
  const candidateIds = [...new Set(requestedIds.map((id) => id.toLowerCase()))];
  try {
    // Retain rejection history for the importer. Published events are excluded.
    await ImportCandidate.updateMany({ _id: { $in: candidateIds }, status: { $in: ["pending", "duplicate", "error"] } }, {
      $set: { status: "rejected", needsReview: false, reviewedAt: new Date(), reviewedBy: req.user.userId },
      $unset: { reviewReason: "" },
    });
    const rejected = await ImportCandidate.find({ _id: { $in: candidateIds }, status: "rejected" }).select("_id");
    const rejectedIds = rejected.map((candidate) => String(candidate._id));
    const rejectedSet = new Set(rejectedIds);
    return res.json({ rejectedIds, skippedIds: candidateIds.filter((id) => !rejectedSet.has(id)) });
  } catch (error) {
    console.error("Error rejecting selected import candidates:", error);
    return res.status(500).json({ message: "Could not reject selected events. Refresh the list and try again." });
  }
});

router.post("/candidates/:id/reject", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidate = await ImportCandidate.findById(req.params.id);
    if (!candidate) return res.status(404).json({ message: "Candidate not found." });

    candidate.status = "rejected";
    candidate.needsReview = false;
    candidate.reviewReason = undefined;
    candidate.reviewedAt = new Date();
    candidate.reviewedBy = req.user.userId;
    candidate.importNotes = normalizeString(req.body?.importNotes) || candidate.importNotes;
    await candidate.save();

    return res.json(candidate);
  } catch (error) {
    console.error("Error rejecting import candidate:", error);
    return res.status(500).json({ message: "Could not reject import candidate." });
  }
});

router.post("/candidates/:id/approve", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidate = await ImportCandidate.findById(req.params.id);
    if (!candidate) return res.status(404).json({ message: "Candidate not found." });

    if (candidate.status === "approved" && candidate.approvedEvent) {
      let updatePayload = candidateToEventPayload(
        candidate,
        req.body?.event || {},
        req.user.userId
      );
      let publishedEvent = await Event.findById(candidate.approvedEvent);
      if (!publishedEvent) {
        const possibleEvents = await Event.find({
          town: updatePayload.town,
          $or: [
            { date: updatePayload.date },
            { sourceUrl: updatePayload.sourceUrl },
            { bookingUrl: updatePayload.bookingUrl },
            { scheduleType: "recurring" },
          ],
        }).select("title town date time locationName location bookingUrl sourceUrl scheduleType recurrence").limit(500);
        const replacement = findDuplicateEvent(updatePayload, possibleEvents);
        if (replacement) {
          candidate.approvedEvent = replacement.event._id;
          await candidate.save();
          publishedEvent = await Event.findById(replacement.event._id);
        } else {
          updatePayload.needsImportReview = false;
          updatePayload.importReviewReason = undefined;
          updatePayload.sourceMissingSince = undefined;
          updatePayload.sourceMissingChecks = 0;
          updatePayload.sourceChangeDiff = {};
          const recreatedEvent = await Event.create(updatePayload);
          acceptReview(candidate, req.body?.event);
          candidate.approvedEvent = recreatedEvent._id;
          candidate.reviewedAt = new Date();
          candidate.reviewedBy = req.user.userId;
          await candidate.save();
          return res.status(201).json({ candidate, event: recreatedEvent, recreated: true });
        }
      }
      if (!publishedEvent) {
        return res.status(409).json({
          code: "PUBLISHED_EVENT_MISSING",
          message: "The linked event was removed and could not be safely restored. Refresh the importer and review possible duplicates.",
        });
      }
      updatePayload = keepPublishedManualEdits(
        updatePayload,
        publishedEvent,
        candidate.acceptedSourceSnapshot || candidate.sourceSnapshot || {},
        candidate.sourceChangeDiff || {},
        Boolean(candidate.acceptedSourceSnapshot)
      );
      delete updatePayload.createdBy;
      // These fields are cleared by $unset below. MongoDB rejects any path
      // present in both operators, even when the source payload is stale.
      delete updatePayload.sourceMissingSince;
      delete updatePayload.importReviewReason;
      updatePayload.sourceChangeDiff = {};

      const event = await Event.findByIdAndUpdate(
        candidate.approvedEvent,
        {
          $set: {
            ...updatePayload,
            needsImportReview: false,
            sourceMissingChecks: 0,
          },
          $unset: {
            sourceMissingSince: "",
            importReviewReason: "",
          },
        },
        { new: true, runValidators: true }
      );

      if (!event) return res.status(404).json({ message: "The published event no longer exists. Refresh the review list." });
      acceptReview(candidate, req.body?.event);
      candidate.reviewedAt = new Date();
      candidate.reviewedBy = req.user.userId;
      await candidate.save();

      return res.json({ candidate, event });
    }

    if (candidate.status !== "pending") {
      return res.status(400).json({ message: "Only pending candidates can be approved." });
    }

    const payload = candidateToEventPayload(candidate, req.body?.event || {}, req.user.userId);
    const duplicate = await checkLiveDuplicate(payload, candidate);
    if (duplicate) return res.status(409).json({ message: "This event is already published. The duplicate has been removed from the approval queue.", candidate, existingEventId: duplicate.event._id });
    payload.needsImportReview = false;
    payload.importReviewReason = undefined;
    payload.sourceMissingSince = undefined;
    payload.sourceMissingChecks = 0;
    payload.sourceChangeDiff = {};
    const event = await Event.create(payload);

    candidate.status = "approved";
    acceptReview(candidate, req.body?.event);
    candidate.reviewedAt = new Date();
    candidate.reviewedBy = req.user.userId;
    candidate.approvedEvent = event._id;
    await candidate.save();

    return res.status(201).json({ candidate, event });
  } catch (error) {
    console.error("Error approving import candidate:", error);
    const validationDetails = error?.name === "ValidationError"
      ? Object.values(error.errors || {}).map((item) => item.message).filter(Boolean).join(" ")
      : "";
    const duplicateDetails = error?.code === 11000
      ? "A matching imported listing already exists. Refresh the importer and check the existing event."
      : "";
    const failedCandidate = req.params.id
      ? await ImportCandidate.findById(req.params.id).select("status").lean().catch(() => null)
      : null;
    const isApplyUpdate = failedCandidate?.status === "approved";
    const message = validationDetails || duplicateDetails || error.message || "Unexpected database error.";
    return res.status(validationDetails || duplicateDetails ? 422 : 500).json({
      code: validationDetails ? "IMPORT_EVENT_VALIDATION_FAILED" : duplicateDetails ? "IMPORT_EVENT_ALREADY_EXISTS" : "IMPORT_ACTION_FAILED",
      message: isApplyUpdate
        ? `The importer could not finish saving this update. Refresh the importer before retrying. ${message}`
        : `The imported event could not be approved. ${message}`,
    });
  }
});

router.post("/candidates/approve-high-confidence", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidates = await ImportCandidate.find({
      status: "pending",
      needsReview: { $ne: true },
      confidenceScore: { $gte: 90 },
      duplicateOf: { $exists: false },
    }).limit(25);
    const approved = [];
    const errors = [];

    for (const candidate of candidates) {
      try {
        // Recheck legacy candidates too: their saved score may predate quality checks.
        if (!candidate.venue || !candidate.startTime) {
          candidate.needsReview = true;
          candidate.reviewReason = "Missing venue or start time. Check the source before approval.";
          await candidate.save();
          continue;
        }
        const payload = candidateToEventPayload(candidate, {}, req.user.userId);
        if (await checkLiveDuplicate(payload, candidate)) continue;
        const event = await Event.create(payload);
        candidate.status = "approved";
        acceptReview(candidate);
        candidate.reviewedAt = new Date();
        candidate.reviewedBy = req.user.userId;
        candidate.approvedEvent = event._id;
        await candidate.save();
        approved.push({ candidateId: candidate._id, eventId: event._id });
      } catch (error) {
        errors.push({ candidateId: candidate._id, message: error.message });
      }
    }

    return res.json({ approved, errors });
  } catch (error) {
    console.error("Error approving high-confidence candidates:", error);
    return res.status(500).json({ message: "Could not approve candidates." });
  }
});

router.post("/candidates/cleanup-stale", authMiddleware, isAdmin, async (req, res) => {
  try {
    const result = await ImportCandidate.updateMany({
      status: "pending",
      title: /^Date:/,
    }, {
      $set: {
        status: "rejected",
        needsReview: false,
        reviewedAt: new Date(),
        reviewedBy: req.user.userId,
        importNotes: "Archived as an unusable date-only importer result.",
      },
      $unset: { reviewReason: "" },
    });

    return res.json({
      message: "Stale date-title imports archived with their history retained.",
      archivedCount: result.modifiedCount || 0,
    });
  } catch (error) {
    console.error("Error cleaning stale import candidates:", error);
    return res.status(500).json({ message: "Could not clean stale import candidates." });
  }
});

router.post("/candidates/cleanup-duplicates", authMiddleware, isAdmin, async (req, res) => {
  try {
    const candidates = await ImportCandidate.find({ status: "pending" })
      .sort({ discoveredAt: -1 })
      .limit(500);

    const deletedCandidateIds = [];
    const markedDuplicateIds = [];

    for (const candidate of candidates) {
      const existingEvents = await Event.find({
        town: candidate.town,
        $or: [
          { date: candidate.startDate },
          { sourceUrl: candidate.sourceUrl },
          { bookingUrl: candidate.ticketUrl || candidate.sourceUrl },
          { scheduleType: "recurring" },
        ],
      })
        .select("title town date time locationName location bookingUrl sourceUrl scheduleType recurrence")
        .limit(500);

      const duplicate = findDuplicateEvent(
        candidateToDuplicateComparable(candidate),
        existingEvents
      );

      if (duplicate) {
        candidate.status = "duplicate";
        candidate.duplicateOf = duplicate.event?._id;
        candidate.reviewedAt = new Date();
        candidate.reviewedBy = req.user.userId;
        candidate.importNotes = `Removed from review queue: ${duplicate.reason}`;
        await candidate.save();
        markedDuplicateIds.push(candidate._id);
        continue;
      }

      const olderMatchingCandidate = await ImportCandidate.findOne({
        _id: { $ne: candidate._id },
        status: { $in: ["pending", "approved"] },
        town: candidate.town,
        title: candidate.title,
        startDate: candidate.startDate,
        startTime: candidate.startTime,
        $or: [{ discoveredAt: { $lt: candidate.discoveredAt } },
          { discoveredAt: candidate.discoveredAt, _id: { $lt: candidate._id } }],
      }).sort({ discoveredAt: 1 });

      if (olderMatchingCandidate) {
        candidate.status = "duplicate";
        candidate.reviewedAt = new Date();
        candidate.reviewedBy = req.user.userId;
        candidate.importNotes = "Removed from review queue: same title already exists in imports.";
        await candidate.save();
        markedDuplicateIds.push(candidate._id);
      }
    }

    return res.json({
      message: "Duplicate import candidates removed from the pending queue.",
      deletedCount: deletedCandidateIds.length,
      markedDuplicateCount: markedDuplicateIds.length,
    });
  } catch (error) {
    console.error("Error cleaning duplicate import candidates:", error);
    return res.status(500).json({ message: "Could not clean duplicate import candidates." });
  }
});

router.post("/candidates/archive-expired", authMiddleware, isAdmin, async (req, res) => {
  try {
    const today = getBowValleyDate();
    const result = await ImportCandidate.updateMany(
      { status: "pending", ...pastListingDateQuery(today) },
      { $set: {
        status: "expired",
        needsReview: false,
        reviewedAt: new Date(),
        reviewedBy: req.user.userId,
        importNotes: "Archived from the importer queue because this event has passed.",
      }, $unset: { reviewReason: "" } }
    );
    return res.json({ archivedCount: result.modifiedCount || 0 });
  } catch (error) {
    console.error("Error archiving expired import candidates:", error);
    return res.status(500).json({ message: "Could not archive expired import candidates." });
  }
});

router.get("/runs/current", authMiddleware, isAdmin, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    return res.json({ job: await importJobs.current() });
  } catch (error) {
    console.error("Could not read importer status", error);
    return res.status(503).json({ message: "Could not check importer progress. The import may still be running." });
  }
});

router.post("/runs", authMiddleware, isAdmin, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const sourceId = req.body?.sourceId;
    if (sourceId !== undefined) {
      if (!/^[a-f0-9]{24}$/i.test(String(sourceId))) {
        return res.status(400).json({ message: "Invalid source id." });
      }
      if (!await EventSource.exists({ _id: sourceId })) {
        return res.status(404).json({ message: "Source not found." });
      }
    }
    return res.status(202).json({ job: await importJobs.start(sourceId) });
  } catch (error) {
    console.error("Could not start background import", error);
    return res.status(503).json({ message: "Could not confirm the import started. Check importer progress before retrying." });
  }
});

// Retained for older installed admin clients. Updated clients use /runs.
router.post("/run", authMiddleware, isAdmin, async (req, res) => {
  try {
    const summary = await runEventImport();
    return res.json(summary);
  } catch (error) {
    console.error("Error running event import:", error);
    return res.status(500).json({ message: "Could not run event import." });
  }
});

router.get("/sources", authMiddleware, isAdmin, async (req, res) => {
  try {
    const sources = await EventSource.find({}).sort({ name: 1 });
    return res.json(sources);
  } catch (error) {
    console.error("Error loading event sources:", error);
    return res.status(500).json({ message: "Could not load event sources." });
  }
});

router.post("/sources", authMiddleware, isAdmin, async (req, res) => {
  try {
    const source = await EventSource.create(req.body || {});
    return res.status(201).json(source);
  } catch (error) {
    return res.status(400).json({ message: error.message || "Could not create source." });
  }
});

router.post("/sources/seed-starter", authMiddleware, isAdmin, async (req, res) => {
  try {
    const sources = [];
    for (const starterSource of STARTER_EVENT_SOURCES) {
      const source = await EventSource.findOneAndUpdate(
        { url: starterSource.url },
        { $set: starterSource },
        { upsert: true, new: true, runValidators: true }
      );
      sources.push(source);
    }

    return res.json({
      message: "Starter event sources are ready.",
      sources,
    });
  } catch (error) {
    console.error("Error seeding starter event sources:", error);
    return res.status(500).json({ message: "Could not seed starter event sources." });
  }
});

router.patch("/sources/:id", authMiddleware, isAdmin, async (req, res) => {
  try {
    const source = await EventSource.findByIdAndUpdate(req.params.id, req.body || {}, {
      new: true,
      runValidators: true,
    });
    if (!source) return res.status(404).json({ message: "Source not found." });
    return res.json(source);
  } catch (error) {
    return res.status(400).json({ message: error.message || "Could not update source." });
  }
});

router.delete("/sources/:id", authMiddleware, isAdmin, async (req, res) => {
  try {
    const source = await EventSource.findByIdAndDelete(req.params.id);
    if (!source) return res.status(404).json({ message: "Source not found." });

    return res.json({
      message: "Event source deleted.",
      sourceId: source._id,
      sourceName: source.name,
    });
  } catch (error) {
    return res.status(400).json({ message: error.message || "Could not delete source." });
  }
});

router.post("/sources/:id/retry", authMiddleware, isAdmin, async (req, res) => {
  try {
    const source = await EventSource.findById(req.params.id);
    if (!source) return res.status(404).json({ message: "Source not found." });
    const summary = await runEventImport({ maxSources: 1, sourceId: source._id });
    return res.json(summary);
  } catch (error) {
    return res.status(500).json({ message: "Could not retry source." });
  }
});

export default router;

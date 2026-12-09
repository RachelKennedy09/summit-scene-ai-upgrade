import mongoose from "mongoose";
import { EVENT_CATEGORY_VALUES } from "../../constants/eventCategories.js";
import { LISTING_TYPE_VALUES } from "../../constants/listingTypes.js";

const IMPORT_CANDIDATE_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "duplicate",
  "error",
  "expired",
];
const IMPORT_CANDIDATE_TOWNS = ["Banff", "Canmore", "Lake Louise"];
const IMPORT_CANDIDATE_SCHEDULE_TYPES = ["single", "recurring"];
const IMPORT_CANDIDATE_RECURRENCE_FREQUENCIES = [
  "daily",
  "weekly",
  "biweekly",
  "monthly",
  "selected_weekdays",
  "selected_dates",
];
const IMPORT_CANDIDATE_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const importCandidateRecurrenceSchema = new mongoose.Schema(
  {
    frequency: {
      type: String,
      enum: IMPORT_CANDIDATE_RECURRENCE_FREQUENCIES,
    },
    weekdays: {
      type: [String],
      enum: IMPORT_CANDIDATE_WEEKDAYS,
      default: undefined,
    },
    untilDate: {
      type: String,
      match: [/^\d{4}-\d{2}-\d{2}$/, "Date must be in format YYYY-MM-DD"],
    },
    dates: {
      type: [String],
      default: undefined,
      validate: {
        validator(values) {
          return (values || []).every((value) =>
            /^\d{4}-\d{2}-\d{2}$/.test(value)
          );
        },
        message: "Selected dates must be in format YYYY-MM-DD",
      },
    },
  },
  { _id: false }
);

const importCandidateSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, "Candidate title is required"],
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    town: {
      type: String,
      required: [true, "Town is required"],
      enum: IMPORT_CANDIDATE_TOWNS,
      trim: true,
    },
    listingType: {
      type: String,
      enum: LISTING_TYPE_VALUES,
      trim: true,
    },
    category: {
      type: String,
      enum: EVENT_CATEGORY_VALUES,
      default: "Other",
      trim: true,
    },
    categories: {
      type: [
        {
          type: String,
          enum: EVENT_CATEGORY_VALUES,
          trim: true,
        },
      ],
      default: undefined,
    },
    venue: {
      type: String,
      trim: true,
    },
    address: {
      type: String,
      trim: true,
    },
    latitude: {
      type: Number,
      min: -90,
      max: 90,
    },
    longitude: {
      type: Number,
      min: -180,
      max: 180,
    },
    startDate: {
      type: String,
      required: [true, "Start date is required"],
      match: [/^\d{4}-\d{2}-\d{2}$/, "Start date must be YYYY-MM-DD"],
    },
    endDate: {
      type: String,
      match: [/^\d{4}-\d{2}-\d{2}$/, "End date must be YYYY-MM-DD"],
    },
    startTime: {
      type: String,
      trim: true,
    },
    endTime: {
      type: String,
      trim: true,
    },
    scheduleType: {
      type: String,
      enum: IMPORT_CANDIDATE_SCHEDULE_TYPES,
      default: "single",
    },
    recurrence: importCandidateRecurrenceSchema,
    price: {
      type: String,
      trim: true,
    },
    ticketUrl: {
      type: String,
      trim: true,
    },
    sourceUrl: {
      type: String,
      required: [true, "Source URL is required"],
      trim: true,
    },
    sourceName: {
      type: String,
      required: [true, "Source name is required"],
      trim: true,
    },
    source: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "EventSource",
    },
    sourceKey: {
      type: String,
      trim: true,
      index: true,
    },
    lastSeenAt: {
      type: Date,
    },
    sourceMissingSince: {
      type: Date,
    },
    sourceMissingChecks: {
      type: Number,
      default: 0,
      min: 0,
    },
    needsReview: {
      type: Boolean,
      default: false,
      index: true,
    },
    reviewReason: {
      type: String,
      trim: true,
    },
    sourceSnapshot: {
      type: mongoose.Schema.Types.Mixed,
    },
    // Last source values explicitly accepted by an admin. This stays fixed
    // while newer source data awaits review, so published edits can be kept.
    acceptedSourceSnapshot: {
      type: mongoose.Schema.Types.Mixed,
    },
    sourceChangeDiff: {
      type: mongoose.Schema.Types.Mixed,
    },
    sourceLastChangedAt: {
      type: Date,
    },
    imageUrl: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: IMPORT_CANDIDATE_STATUSES,
      default: "pending",
      index: true,
    },
    confidenceScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    duplicateOf: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
    },
    rawExtractedData: {
      type: mongoose.Schema.Types.Mixed,
    },
    discoveredAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    reviewedAt: Date,
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    importNotes: {
      type: String,
      trim: true,
    },
    approvedEvent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Event",
    },
  },
  { timestamps: true }
);

// Only new importer records carry this key, so existing duplicates do not
// prevent installing the index. Keep rejected records to preserve decisions.
importCandidateSchema.add({ identityKey: { type: String } });
importCandidateSchema.index({ identityKey: 1 }, { unique: true, partialFilterExpression: { identityKey: { $type: "string" } } });
importCandidateSchema.index({ status: 1, discoveredAt: -1 });
importCandidateSchema.index({ sourceUrl: 1, startDate: 1, title: 1 });
importCandidateSchema.index({ source: 1, sourceKey: 1 });
importCandidateSchema.index({ source: 1, status: 1, startDate: 1 });

importCandidateSchema.pre("validate", function normalizeCandidate(next) {
  if (this.category && !this.categories?.length) {
    this.categories = [this.category];
  }
  if (this.categories?.length) {
    this.category = this.categories[0];
  }
  next();
});

const ImportCandidate = mongoose.model(
  "ImportCandidate",
  importCandidateSchema
);

export default ImportCandidate;
export { IMPORT_CANDIDATE_STATUSES, IMPORT_CANDIDATE_TOWNS };

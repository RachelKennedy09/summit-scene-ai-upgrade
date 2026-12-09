// services/eventsApi.js
// Centralized helper functions for interacting with the Events API.

import { getNextOccurrenceDateString } from "../utils/eventSchedule.js";
import { toUserFriendlyError } from "../utils/friendlyErrors.js";
import {
  SPECIALS_LISTING_CATEGORIES,
  TOUR_LISTING_CATEGORIES,
} from "../constants/eventCategories.js";
//
// Endpoints used:
//   GET    /api/events                     → fetch all events
//   GET    /api/events/:id                 → fetch one event
//   POST   /api/events                     → create event  (business only)
//   PUT    /api/events/:id                 → update event  (business only)
//   DELETE /api/events/:id                 → delete event  (business only)

const BASE_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL ||
  "https://summit-scene-backend.onrender.com";
const EVENTS_REQUEST_TIMEOUT_MS = 15000;
const EVENTS_LIST_REQUEST_TIMEOUT_MS = 30000;
const EVENTS_LIST_RETRY_ATTEMPTS = 3;
const EVENTS_LIST_RETRY_DELAY_MS = 1200;
const EVENTS_LIST_CACHE_TTL_MS = 90 * 1000;
const EVENTS_LIST_CACHE_MAX_ENTRIES = 30;
const eventsListCache = new Map();

// Build headers helper (optional token)
function buildHeaders(token) {
  return {
    "Content-Type": "application/json",
    ...(token && { Authorization: `Bearer ${token}` }),
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = EVENTS_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableFetchError(error) {
  if (error?.name === "AbortError") {
    return true;
  }

  const message =
    typeof error?.message === "string" ? error.message.toLowerCase() : "";

  return (
    message.includes("aborted") ||
    message.includes("network request failed") ||
    message.includes("failed to fetch") ||
    message.includes("timed out") ||
    message.includes("timeout")
  );
}

async function fetchWithRetry(
  url,
  options = {},
  {
    timeoutMs = EVENTS_REQUEST_TIMEOUT_MS,
    attempts = 1,
    retryDelayMs = EVENTS_LIST_RETRY_DELAY_MS,
  } = {}
) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchWithTimeout(url, options, timeoutMs);
    } catch (error) {
      lastError = error;

      if (attempt >= attempts || !isRetryableFetchError(error)) {
        throw error;
      }

      await delay(retryDelayMs);
    }
  }

  throw lastError;
}

async function readJsonSafely(response) {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function normalizeEventsError(error, fallbackMessage) {
  if (error?.name === "AbortError") {
    return new Error(fallbackMessage);
  }

  if (
    typeof error?.message === "string" &&
    error.message.toLowerCase().includes("aborted")
  ) {
    return new Error(fallbackMessage);
  }

  return error;
}

function toSortableEventTime(event) {
  const sortableDate = getNextOccurrenceDateString(event) || event?.date;

  if (!sortableDate || typeof sortableDate !== "string") {
    return Number.MAX_SAFE_INTEGER;
  }

  const [year, month, day] = sortableDate.split("-").map(Number);
  if (!year || !month || !day) {
    return Number.MAX_SAFE_INTEGER;
  }

  let hours = 23;
  let minutes = 59;

  if (event.time && typeof event.time === "string") {
    const match = event.time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (match) {
      hours = Number(match[1]) % 12;
      minutes = Number(match[2]);
      const meridiem = match[3].toUpperCase();
      if (meridiem === "PM") {
        hours += 12;
      }
    }
  }

  return new Date(year, month - 1, day, hours, minutes, 0, 0).getTime();
}

export function sortEventsByUpcomingDate(events) {
  return (Array.isArray(events) ? events : []).slice().sort((a, b) => {
    return toSortableEventTime(a) - toSortableEventTime(b);
  });
}

function eventTextValues(event) {
  return [
    event?.category,
    ...(Array.isArray(event?.categories) ? event.categories : []),
    ...(Array.isArray(event?.categoryTags) ? event.categoryTags : []),
    ...(Array.isArray(event?.tags) ? event.tags : []),
  ]
    .filter(Boolean)
    .map((value) => String(value).toLowerCase());
}

function eventHasAnyTextValue(event, values) {
  const eventValues = eventTextValues(event);
  const normalizedValues = values.map((value) => String(value).toLowerCase());
  return eventValues.some((eventValue) => normalizedValues.includes(eventValue));
}

function eventHasRestaurantSpecialText(event) {
  const text = [
    event?.title,
    event?.description,
    event?.locationName,
    event?.location,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return /\b(happy\s*hour|daily\s+specials?|drink\s+specials?|food\s+specials?)\b/.test(text);
}

const TOUR_LISTING_VALUES = [
  ...TOUR_LISTING_CATEGORIES,
  "Canoe Tours",
  "Distillery Tours",
  "Food Tours",
  "Hiking Tours",
  "Local Tours",
  "Photography Tours",
  "Ski Clinics",
  "Visitor Experiences",
  "Wildlife Tours",
  "Yoga Retreats",
];

const TOUR_EVENT_TAG_EXCLUSIONS = [
  "Canada Day",
  "Christmas Markets",
  "Holiday Events",
  "Ski Season Launch",
  "Stampede Events",
  "Summer Kickoff",
];

function isTourListing(event) {
  if (event?.listingType) return event.listingType === "tours";
  if (eventHasAnyTextValue(event, TOUR_LISTING_VALUES)) return true;

  return (
    eventHasAnyTextValue(event, ["Tours & Experiences"]) &&
    !eventHasAnyTextValue(event, TOUR_EVENT_TAG_EXCLUSIONS)
  );
}

function isRestaurantSpecialListing(event) {
  if (event?.listingType) return event.listingType === "restaurant_specials";
  return (
    eventHasAnyTextValue(event, [
      ...SPECIALS_LISTING_CATEGORIES,
      "Restaurant Specials",
      "Brunch",
      "Cocktail Nights",
      "Coffee",
      "Breweries",
      "Wine Tastings",
    ]) || eventHasRestaurantSpecialText(event)
  );
}

function isClassListing(event) {
  if (event?.listingType) return event.listingType === "classes";
  return eventHasAnyTextValue(event, [
    "Fitness Classes",
    "Gym Events",
    "Low-Impact Fitness",
    "Run Clubs",
    "Strength Training",
    "Yoga",
    "Wellness Retreats",
  ]);
}

function eventMatchesListingType(event, listingType) {
  if (!listingType || listingType === "All" || listingType === "all") return true;
  if (["events", "tours", "restaurant_specials", "classes"].includes(event?.listingType)) {
    return event.listingType === listingType;
  }
  if (listingType === "tours") return isTourListing(event);
  if (listingType === "restaurant_specials") return isRestaurantSpecialListing(event);
  if (listingType === "classes") return isClassListing(event);
  if (listingType === "events") {
    return (
      !isTourListing(event) &&
      !isRestaurantSpecialListing(event) &&
      !isClassListing(event)
    );
  }
  return true;
}

function filterFetchedEventsByListingType(data, listingType) {
  if (!listingType || listingType === "All" || listingType === "all") {
    return data;
  }

  if (Array.isArray(data)) {
    return data.filter((event) => eventMatchesListingType(event, listingType));
  }

  if (data && Array.isArray(data.events)) {
    const events = data.events.filter((event) =>
      eventMatchesListingType(event, listingType)
    );
    return {
      ...data,
      events,
      // Filtering this page must not discard the server's pagination. Even
      // an empty filtered page can have matching events on later pages.
    };
  }

  return data;
}

function isInvalidListingTypeResponse(response, data, listingType) {
  if (!listingType || listingType === "All" || listingType === "all") return false;
  const message = String(data?.message || data?.error || "").toLowerCase();
  return response?.status === 400 && message.includes("invalid listing type");
}

function getCachedEventsList(url) {
  const cached = eventsListCache.get(url);
  if (!cached) return null;

  if (Date.now() - cached.fetchedAt > EVENTS_LIST_CACHE_TTL_MS) {
    eventsListCache.delete(url);
    return null;
  }

  return cached.data;
}

function setCachedEventsList(url, data) {
  if (eventsListCache.size >= EVENTS_LIST_CACHE_MAX_ENTRIES) {
    const oldestKey = eventsListCache.keys().next().value;
    if (oldestKey) {
      eventsListCache.delete(oldestKey);
    }
  }

  eventsListCache.set(url, {
    data,
    fetchedAt: Date.now(),
  });
}

export function clearEventsCache() {
  eventsListCache.clear();
}

function buildEventsQueryString(options = {}) {
  const params = new URLSearchParams();

  if (options.page) {
    params.set("page", String(options.page));
  }
  if (options.limit) {
    params.set("limit", String(options.limit));
  }
  if (options.town && options.town !== "All") {
    params.set("town", options.town);
  }
  if (options.category && options.category !== "All") {
    params.set("category", options.category);
  }
  if (options.search && String(options.search).trim()) {
    params.set("search", String(options.search).trim());
  }
  if (
    options.dateFilter &&
    options.dateFilter !== "All" &&
    options.dateFilter !== "All Dates" &&
    options.dateFilter !== "Choose dates"
  ) {
    params.set("dateFilter", options.dateFilter);
  }
  if (options.startDate) {
    params.set("startDate", String(options.startDate));
  }
  if (options.endDate) {
    params.set("endDate", String(options.endDate));
  }
  if (
    Number.isFinite(options.nearLat) &&
    Number.isFinite(options.nearLng)
  ) {
    params.set("nearLat", String(options.nearLat));
    params.set("nearLng", String(options.nearLng));
  }
  if (Number.isFinite(options.radiusKm)) {
    params.set("radiusKm", String(options.radiusKm));
  }
  if (options.creatorId) {
    params.set("creatorId", String(options.creatorId));
  }
  if (options.audience) {
    params.set("audience", String(options.audience));
  }
  if (options.communityOnly) {
    params.set("communityOnly", "true");
  }
  if (options.compact) {
    params.set("compact", "true");
  }
  if (
    options.listingType &&
    options.listingType !== "All" &&
    options.listingType !== "all"
  ) {
    params.set("listingType", String(options.listingType));
  }

  const queryString = params.toString();
  return queryString ? `?${queryString}` : "";
}

//    FETCH ALL EVENTS
//    GET /api/events
//    Returns: array of event objects

export async function fetchEvents(options = {}) {
  const queryString = buildEventsQueryString(options);
  const url = `${BASE_URL}/api/events${queryString}`;
  const expectsPaginatedResponse = Boolean(options.page || options.limit);
  const cachedData = options.forceRefresh ? null : getCachedEventsList(url);

  if (cachedData) {
    return cachedData;
  }

  try {
    const res = await fetchWithRetry(url, {}, {
      timeoutMs: EVENTS_LIST_REQUEST_TIMEOUT_MS,
      attempts: EVENTS_LIST_RETRY_ATTEMPTS,
    });
    const data = await readJsonSafely(res);

    if (!res.ok) {
      if (isInvalidListingTypeResponse(res, data, options.listingType)) {
        console.warn(
          "fetchEvents listingType unsupported by backend; retrying without server listing filter."
        );
        const fallbackData = await fetchEvents({
          ...options,
          listingType: "All",
        });
        return filterFetchedEventsByListingType(fallbackData, options.listingType);
      }

      console.error("fetchEvents backend failure:", {
        url,
        status: res.status,
        message: data.message || data.error || "Unknown backend error",
      });
      throw new Error(
        data.message || data.error || `Failed to fetch events (${res.status})`
      );
    }

    const filteredData = filterFetchedEventsByListingType(data, options.listingType);

    if (expectsPaginatedResponse) {
      const result = {
        events: sortEventsByUpcomingDate(filteredData.events),
        page: filteredData.page || options.page || 1,
        limit: filteredData.limit || options.limit || 20,
        totalCount: Number.isFinite(filteredData.totalCount)
          ? filteredData.totalCount
          : 0,
        totalPages: Number.isFinite(filteredData.totalPages)
          ? filteredData.totalPages
          : 1,
        hasMore: Boolean(filteredData.hasMore),
      };
      setCachedEventsList(url, result);
      return result;
    }

    const result = sortEventsByUpcomingDate(filteredData);
    setCachedEventsList(url, result);
    return result;
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Events request timed out. Check the backend and try again."
    );
    console.error("fetchEvents load failure:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't load events right now. Please try again."
    );
  }
}

export async function fetchEventsByCreator(creatorId, options = {}) {
  if (!creatorId) {
    return [];
  }

  return fetchEvents({
    ...options,
    creatorId,
  });
}

//    FETCH MY EVENTS
//    GET /api/mine

export async function fetchMyEvents(token) {
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/events/mine`, {
      headers: buildHeaders(token),
    });

    const data = await readJsonSafely(res);

    if (!res.ok) {
      console.error("fetchMyEvents backend failure:", {
        url: `${BASE_URL}/api/events/mine`,
        status: res.status,
        message: data.message || data.error || "Unknown backend error",
      });
      const message =
        data.message ||
        data.error ||
        `Failed to fetch my events (${res.status})`;
      throw new Error(message);
    }

    return sortEventsByUpcomingDate(data);
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "My Events request timed out. Check the backend and try again."
    );
    console.error("fetchMyEvents load failure:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't load your events right now. Please try again."
    );
  }
}

//    CREATE EVENT (Business only)
//    POST /api/events
//    Body: eventData
//    Returns: { ok, status, data } structure for easier screen-side handling

export async function createEvent(eventData, token) {
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/events`, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify(eventData),
    });

    const data = await readJsonSafely(res);

    if (res.ok) {
      clearEventsCache();
    }

    return {
      ok: res.ok,
      status: res.status,
      data,
    };
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Create event request timed out. Check the backend and try again."
    );
    console.warn("createEvent issue:", normalizedError.message);
    return {
      ok: false,
      status: 0,
      data: {
        message: toUserFriendlyError(
          normalizedError,
          "We couldn't publish your event. Please try again."
        ).message,
      },
    };
  }
}

//    DELETE EVENT (Business only)
//    DELETE /api/events/:eventId
//    Returns: true if success

export async function deleteEvent(eventId, token) {
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/events/${eventId}`, {
      method: "DELETE",
      headers: buildHeaders(token),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `Failed to delete event (${res.status})`);
    }

    clearEventsCache();
    return true;
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Delete event request timed out. Check the backend and try again."
    );
    console.warn("deleteEvent issue:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't delete this event right now. Please try again."
    );
  }
}

//    UPDATE EVENT (Business only)
//    PUT /api/events/:eventId
//    Body: updated event data
//    Returns: updated event object

export async function updateEvent(eventId, eventData, token) {
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/events/${eventId}`, {
      method: "PUT",
      headers: buildHeaders(token),
      body: JSON.stringify(eventData),
    });

    const data = await readJsonSafely(res);

    if (!res.ok) {
      const message =
        data.message || `Failed to update event (status ${res.status})`;
      throw new Error(message);
    }

    clearEventsCache();
    return data;
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Update event request timed out. Check the backend and try again."
    );
    console.warn("updateEvent issue:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't save your event changes. Please try again."
    );
  }
}

//    FETCH SINGLE EVENT
//    GET /api/events/:eventId
//    Returns: single event object

export async function fetchEventById(eventId, token) {
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/events/${eventId}`, {
      headers: buildHeaders(token),
    });
    const data = await readJsonSafely(res);

    if (!res.ok) {
      console.error("fetchEventById backend failure:", {
        url: `${BASE_URL}/api/events/${eventId}`,
        status: res.status,
        message: data.message || data.error || "Unknown backend error",
      });
      throw new Error(
        data.message || data.error || `Failed to fetch event (${res.status})`
      );
    }

    return data;
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Event details request timed out. Check the backend and try again."
    );
    console.error("fetchEventById load failure:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't load this event right now. Please try again."
    );
  }
}

export async function toggleEventAttendance(eventId, token) {
  try {
    const res = await fetchWithTimeout(
      `${BASE_URL}/api/events/${eventId}/attendance`,
      {
        method: "POST",
        headers: buildHeaders(token),
      }
    );
    const data = await readJsonSafely(res);

    if (!res.ok) {
      throw new Error(
        data.message ||
          data.error ||
          `Failed to update attendance (${res.status})`
      );
    }

    return data;
  } catch (error) {
    const normalizedError = normalizeEventsError(
      error,
      "Attendance request timed out. Check the backend and try again."
    );
    console.warn("toggleEventAttendance issue:", normalizedError.message);
    throw toUserFriendlyError(
      normalizedError,
      "We couldn't update whether you're going. Please try again."
    );
  }
}

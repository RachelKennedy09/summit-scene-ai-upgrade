import {
  getMainCategoryForTag,
  SPECIALS_LISTING_CATEGORIES,
  TOUR_LISTING_CATEGORIES,
} from "../constants/eventCategories.js";

export function getEventCategory(event) {
  const category = event?.category || event?.categories?.[0] || "";
  return getMainCategoryForTag(category) || category;
}

export function isTourListing(event) {
  if (event?.listingType) return event.listingType === "tours";
  const values = [
    event?.category,
    ...(Array.isArray(event?.categories) ? event.categories : []),
    ...(Array.isArray(event?.categoryTags) ? event.categoryTags : []),
  ].filter(Boolean);
  if (values.some((value) => TOUR_LISTING_CATEGORIES.includes(value))) return true;
  const excluded = new Set([
    "Canada Day",
    "Christmas Markets",
    "Holiday Events",
    "Ski Season Launch",
    "Stampede Events",
    "Summer Kickoff",
  ]);
  return (
    values.includes("Tours & Experiences") &&
    !values.some((value) => excluded.has(value))
  );
}

export function isSpecialListing(event) {
  if (event?.listingType) return event.listingType === "restaurant_specials";
  const values = [
    event?.category,
    ...(Array.isArray(event?.categories) ? event.categories : []),
    ...(Array.isArray(event?.categoryTags) ? event.categoryTags : []),
  ].filter(Boolean);
  if (values.some((value) => SPECIALS_LISTING_CATEGORIES.includes(value))) return true;
  if (values.some((value) => ["Restaurant Specials", "Brunch", "Cocktail Nights", "Coffee", "Breweries", "Wine Tastings"].includes(value))) return true;
  return /\b(happy\s*hour|daily\s+specials?|drink\s+specials?|food\s+specials?)\b/i.test(
    [event?.title, event?.description, event?.locationName, event?.location].filter(Boolean).join(" ")
  );
}

export function getEventListingType(event) {
  if (["events", "restaurant_specials", "tours", "classes"].includes(event?.listingType)) {
    return event.listingType;
  }
  if (isTourListing(event)) return "tours";
  if (isSpecialListing(event)) return "restaurant_specials";
  return "events";
}

export function getEventListingCategoryLabel(event) {
  const values = [
    ...(Array.isArray(event?.categoryTags) ? event.categoryTags : []),
    ...(Array.isArray(event?.categories) ? event.categories : []),
    event?.category,
  ].filter(Boolean);
  const specific = values.find((value) =>
    SPECIALS_LISTING_CATEGORIES.includes(value) || TOUR_LISTING_CATEGORIES.includes(value)
  );
  if (specific) return specific;
  if (isSpecialListing(event)) return "Happy Hours & Specials";
  return getEventCategory(event) || "Event";
}

export const LISTING_TYPE_VALUES = [
  "events",
  "restaurant_specials",
  "tours",
  // Kept for existing class listings and filters.
  "classes",
];

export const DISCOVERY_LISTING_TYPE_OPTIONS = [
  { value: "events", label: "Event" },
  { value: "restaurant_specials", label: "Happy Hour & Special" },
  { value: "tours", label: "Tour & Experience" },
];

export function getListingTypeLabel(listingType) {
  return (
    DISCOVERY_LISTING_TYPE_OPTIONS.find((option) => option.value === listingType)
      ?.label || (listingType === "classes" ? "Class" : "Event")
  );
}

"use strict";

const phonePattern = String.raw`(?<!\d)(0\d{1,2}[-. ]\d{3,4}[-. ])(\d{4})(?:[ \t]*[~～∼〜][ \t]*(\d{1,4})(?![\d.-]))?(?!\d)`;

function normalizeExhibitionPhone(value) {
  return String(value || "").replace(new RegExp(phonePattern, "gu"), (original, prefix, first, suffix) => {
    if (!suffix) return original;
    const last = first.slice(0, 4 - suffix.length) + suffix;
    const count = Number(last) - Number(first) + 1;
    if (count < 2 || count > 20) return original;
    return Array.from({ length: count }, (_, index) =>
      prefix + String(Number(first) + index).padStart(4, "0"),
    ).join(", ");
  });
}

function extractExhibitionPhone(value) {
  const matches = normalizeExhibitionPhone(value).match(
    /(?<!\d)(?:0\d{1,2}[-. ]\d{3,4}[-. ]\d{4}|1[568]\d{2}-\d{4})(?!\d|[ \t]*[~～∼〜])/gu,
  );
  return [...new Set(matches)].join(", ");
}

module.exports = { normalizeExhibitionPhone, extractExhibitionPhone };

// Prepares photos in the browser: a full view for the first look, enlarged strips for the closer one.

export async function openPhoto(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    throw Object.assign(new Error("photo_type"), { code: "photo_type" });
  }
}

// Some hosts refuse requests above 4.5 MB, so busy photos are packed tighter until they fit.
const QUALITY = [0.86, 0.76, 0.64, 0.5];
function packed(make, limit) {
  for (const quality of QUALITY) {
    const images = make(quality);
    if (quality === QUALITY.at(-1) || images.reduce((sum, i) => sum + i.length, 0) <= limit) return images;
  }
}

function draw(bitmap, sx, sy, sw, sh, width, quality) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width);
  canvas.height = Math.round((sh / sw) * width);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

export function fullView(bitmap, longest = 1600) {
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  return packed((quality) => [draw(bitmap, 0, 0, bitmap.width, bitmap.height, bitmap.width * scale, quality)], 1_200_000)[0];
}

/** Overlapping strips from top to bottom, each as wide as the first look was long. */
export function strips(bitmap, width = 1600) {
  const count = bitmap.height > bitmap.width * 1.15 ? 3 : 2;
  const height = bitmap.height / (count - (count - 1) * 0.14);
  const step = height * 0.86;
  const cut = (quality) => Array.from({ length: count }, (_, i) => {
    const top = Math.min(i * step, bitmap.height - height);
    return draw(bitmap, 0, top, bitmap.width, height, width, quality);
  });
  return packed(cut, 3_000_000);
}

/** A short fingerprint, to notice when the same photo is read twice. */
export function fingerprint(dataUrl) {
  let h = 0x811c9dc5;
  for (let i = 0; i < dataUrl.length; i++) h = Math.imul(h ^ dataUrl.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}-${dataUrl.length.toString(36)}`;
}

/** Shrink a camera photo to a ~1600 px JPEG and return it as base64 (no data: prefix). Keeps uploads small on weak Wi-Fi. */
export async function photoToBase64(file: File, maxSide = 1600): Promise<string> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k);
  const h = Math.round(bmp.height * k);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const url = canvas.toDataURL('image/jpeg', 0.82);
  return url.slice(url.indexOf(',') + 1);
}

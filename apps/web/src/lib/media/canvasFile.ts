/** A canvas encoded as an image file; rejects when the browser cannot encode it (port of TryPost `lib/canvasFile.ts`). */
export const canvasToFile = (canvas: Pick<HTMLCanvasElement, 'toBlob'>, name: string, type: string, quality?: number): Promise<File> =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(new Error('The image could not be encoded.'));
          return;
        }
        resolve(new File([blob], name, {type}));
      },
      type,
      quality,
    );
  });

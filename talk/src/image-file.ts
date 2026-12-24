export function opens(file: Blob): Promise<boolean> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  return new Promise<boolean>((done) => {
    image.onload = () => done(true);
    image.onerror = () => done(false);
    image.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

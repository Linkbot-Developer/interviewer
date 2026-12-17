/** The camera and microphone, or the microphone alone when the camera cannot be opened. */
export async function openMedia(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } });
  } catch {
    return navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

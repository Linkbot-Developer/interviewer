import { useEffect, useRef, useState } from "react";
import { micLevel } from "@/lib/voice/audio";
import { serverSttAvailable } from "@/lib/voice/server-stt";
import { browserSttAvailable } from "@/lib/voice/web-speech-stt";
import { openMedia } from "./open-media";

export type Device = "unknown" | "ok" | "blocked";

/**
 * The lobby's camera and microphone: turns them on, tracks the microphone level, plays a test sound, and stops them on
 * unmount unless they were handed over to the room.
 */
export function useLobbyDevices(serverStt: boolean) {
  const [camera, setCamera] = useState<Device>("unknown");
  const [mic, setMic] = useState<Device>("unknown");
  const [level, setLevel] = useState(0);
  const [heardSound, setHeardSound] = useState(false);
  const [speakerTested, setSpeakerTested] = useState(false);
  const [sttSupported, setSttSupported] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const handedOver = useRef(false);
  const enabling = useRef(false);

  useEffect(() => {
    setSttSupported(browserSttAvailable() || (serverStt && serverSttAvailable()));
    return () => {
      if (!handedOver.current) {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        void ctxRef.current?.close();
      }
    };
  }, [serverStt]);

  const audioContext = () => (ctxRef.current ??= new AudioContext());

  function watchLevel(stream: MediaStream, ctx: AudioContext) {
    const { level } = micLevel(ctx, stream, 512);
    const tick = () => {
      if (handedOver.current || streamRef.current !== stream) return;
      const v = Math.min(1, level() * 6);
      setLevel(v);
      if (v > 0.15) setHeardSound(true);
      requestAnimationFrame(tick);
    };
    tick();
  }

  async function openStream() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera("blocked");
      setMic("blocked");
      return;
    }
    const stream = await openMedia().catch(() => null);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = stream;
    setCamera(stream?.getVideoTracks().length ? "ok" : "blocked");
    setMic(stream?.getAudioTracks().length ? "ok" : "blocked");
    if (!stream) return;
    if (videoRef.current) videoRef.current.srcObject = stream;
    if (!stream.getAudioTracks().length) return;
    const ctx = audioContext();
    await ctx.resume();
    watchLevel(stream, ctx);
  }

  /** Asks for the camera and microphone; a call made while one is in progress does nothing. */
  async function enable() {
    if (enabling.current) return;
    enabling.current = true;
    try {
      await openStream();
    } finally {
      enabling.current = false;
    }
  }

  async function testSpeaker() {
    const ctx = audioContext();
    await ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 523;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.65);
    setSpeakerTested(true);
  }

  return {
    camera,
    mic,
    level,
    heardSound,
    speakerTested,
    sttSupported,
    videoRef,
    enable,
    testSpeaker,
    audioContext,
    currentStream: () => streamRef.current,
    handOver: () => void (handedOver.current = true),
  };
}

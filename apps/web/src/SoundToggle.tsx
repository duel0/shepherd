import { useEffect, useRef, useState } from "react";
import { AlertSoundPolicy } from "./alertSound";
import { useStore } from "./store";
import { connectionState } from "./connection";

export function SoundToggle() {
  const [enabled, setEnabled] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const policy = useRef(new AlertSoundPolicy());
  useEffect(() => {
    const state = useStore.getState();
    policy.current.update(state.session, state.monitor?.anomalies ?? [], performance.now(), false, state.events);
    return useStore.subscribe((s) => {
      const now = performance.now();
      const severity = policy.current.update(s.session, s.monitor?.anomalies ?? [], now,
        enabled && connectionState(s.connected, s.lastTickAt, now) === "live", s.events);
      if (!severity || audio.current?.state !== "running") return;
      const context = audio.current;
      for (let i = 0; i < (severity === "crit" ? 2 : 1); i++) {
        const start = context.currentTime + i * 0.22;
        const oscillator = context.createOscillator(), gain = context.createGain();
        oscillator.frequency.value = severity === "crit" ? 880 : 550;
        gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.start(start); oscillator.stop(start + 0.18);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      }
    });
  }, [enabled]);
  useEffect(() => () => { void audio.current?.close(); }, []);
  const toggle = async () => {
    if (enabled) { setEnabled(false); await audio.current?.suspend(); return; }
    try {
      audio.current ??= new AudioContext();
      await audio.current.resume();
      if (audio.current.state !== "running") throw new Error("Audio unavailable");
      setUnavailable(false); setEnabled(true);
    } catch { setUnavailable(true); setEnabled(false); }
  };
  return <button className="chip" aria-pressed={enabled} onClick={() => void toggle()}
    title={unavailable ? "Audio unavailable. Click to retry." : "Sound for new warnings and critical alerts. Existing alerts stay silent."}>
    {unavailable ? "Sound unavailable" : enabled ? "Sound on" : "Sound off"}
  </button>;
}

import { useCallback, useEffect, useRef } from 'react';

interface AudioGraphNodes {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  originalGain: GainNode;
  karaokeGain: GainNode;
}

const elementGraphMap = new WeakMap<HTMLAudioElement, AudioGraphNodes>();

export function useVocalAudioEngine(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  vocalVolume: number,
) {
  const graphRef = useRef<AudioGraphNodes | null>(null);

  const applyGains = useCallback((nodes: AudioGraphNodes, level: number) => {
    const clamped = Math.max(0, Math.min(1, level));
    const now = nodes.ctx.currentTime;
    // Equal-power / smooth linear blend between original stereo and mid-cancelled instrumental
    nodes.originalGain.gain.setTargetAtTime(clamped, now, 0.03);
    nodes.karaokeGain.gain.setTargetAtTime(1 - clamped, now, 0.03);
  }, []);

  const ensureAudioGraph = useCallback(async () => {
    const audioEl = audioRef.current;
    if (!audioEl || typeof window === 'undefined') return;

    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let nodes = elementGraphMap.get(audioEl) ?? graphRef.current;

    if (!nodes) {
      try {
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(audioEl);

        const originalGain = ctx.createGain();
        const karaokeGain = ctx.createGain();

        // Split stereo channels for mid/side vocal attenuation
        const splitter = ctx.createChannelSplitter(2);
        source.connect(splitter);

        // 1. Original stereo path
        source.connect(originalGain);
        originalGain.connect(ctx.destination);

        // 2. Karaoke / Vocal-reduced path:
        //    Side signal (L - R) removes center-panned lead vocals
        const sideSum = ctx.createGain();
        const leftPos = ctx.createGain();
        const rightNeg = ctx.createGain();
        leftPos.gain.value = 0.85;
        rightNeg.gain.value = -0.85;
        splitter.connect(leftPos, 0);
        splitter.connect(rightNeg, 1);
        leftPos.connect(sideSum);
        rightNeg.connect(sideSum);

        //    Keep low-end kick & bass (< 175 Hz) from mono sum so track stays warm
        const midSum = ctx.createGain();
        const midL = ctx.createGain();
        const midR = ctx.createGain();
        midL.gain.value = 0.5;
        midR.gain.value = 0.5;
        splitter.connect(midL, 0);
        splitter.connect(midR, 1);
        midL.connect(midSum);
        midR.connect(midSum);

        const bassKeep = ctx.createBiquadFilter();
        bassKeep.type = 'lowpass';
        bassKeep.frequency.value = 175;
        bassKeep.Q.value = 0.7;
        midSum.connect(bassKeep);

        //    Keep subtle upper shimmer (> 6.8 kHz) for hi-hats/cymbals
        const airKeep = ctx.createBiquadFilter();
        airKeep.type = 'highpass';
        airKeep.frequency.value = 6800;
        airKeep.Q.value = 0.7;
        const airTrim = ctx.createGain();
        airTrim.gain.value = 0.22;
        midSum.connect(airKeep);
        airKeep.connect(airTrim);

        //    Combine into dual-mono-safe stereo merger so single-speaker phones never phase-cancel
        const merger = ctx.createChannelMerger(2);
        sideSum.connect(merger, 0, 0);
        sideSum.connect(merger, 0, 1);
        bassKeep.connect(merger, 0, 0);
        bassKeep.connect(merger, 0, 1);
        airTrim.connect(merger, 0, 0);
        airTrim.connect(merger, 0, 1);

        merger.connect(karaokeGain);
        karaokeGain.connect(ctx.destination);

        nodes = { ctx, source, originalGain, karaokeGain };
        elementGraphMap.set(audioEl, nodes);
        graphRef.current = nodes;
      } catch {
        // Fallback silently to direct <audio> playback if Web Audio fails
        return;
      }
    }

    if (nodes.ctx.state === 'suspended') {
      try {
        await nodes.ctx.resume();
      } catch {
        // Ignore resume failure before gesture
      }
    }

    applyGains(nodes, vocalVolume);
  }, [applyGains, audioRef, vocalVolume]);

  useEffect(() => {
    const nodes = graphRef.current;
    if (nodes) {
      applyGains(nodes, vocalVolume);
    }
  }, [vocalVolume, applyGains]);

  return { ensureAudioGraph };
}

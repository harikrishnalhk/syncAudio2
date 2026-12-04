import React, { useEffect, useRef } from 'react';
import type { AudioAnalysers } from '../lib/audioSources';

interface AudioVisualizerProps {
  analysers: AudioAnalysers | null;
  active: boolean;
  label: string;
  accentColor?: string;
}

function computeRms(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const normalized = (data[i] - 128) / 128;
    sum += normalized * normalized;
  }
  return Math.min(1, Math.sqrt(sum / data.length) * 2.2);
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  analysers,
  active,
  label,
  accentColor = '#2563EB',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const analysersRef = useRef(analysers);
  const activeRef = useRef(active);

  analysersRef.current = analysers;
  activeRef.current = active;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let timeBuffer = new Uint8Array(512);
    let leftBuffer = new Uint8Array(128);
    let rightBuffer = new Uint8Array(128);
    let smoothLeft = 0;
    let smoothRight = 0;

    const drawFrame = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(240, Math.floor(rect.width));
      const height = Math.max(96, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Clean architectural canvas backdrop
      ctx.fillStyle = '#FAFAFA';
      ctx.fillRect(0, 0, width, height);

      // Subtle centerline hairline
      ctx.strokeStyle = '#E5E7EB';
      ctx.lineWidth = 1;
      const meterAreaWidth = 44;
      const waveWidth = width - meterAreaWidth - 16;
      const midY = height / 2;

      ctx.beginPath();
      ctx.moveTo(12, midY);
      ctx.lineTo(waveWidth, midY);
      ctx.stroke();

      const currentAnalysers = analysersRef.current;
      const isLive = activeRef.current && Boolean(currentAnalysers);

      let leftLevel = 0;
      let rightLevel = 0;

      if (isLive && currentAnalysers) {
        if (timeBuffer.length !== currentAnalysers.combined.fftSize) {
          timeBuffer = new Uint8Array(currentAnalysers.combined.fftSize);
        }
        if (leftBuffer.length !== currentAnalysers.left.fftSize) {
          leftBuffer = new Uint8Array(currentAnalysers.left.fftSize);
        }
        if (rightBuffer.length !== currentAnalysers.right.fftSize) {
          rightBuffer = new Uint8Array(currentAnalysers.right.fftSize);
        }

        currentAnalysers.combined.getByteTimeDomainData(timeBuffer);
        currentAnalysers.left.getByteTimeDomainData(leftBuffer);
        currentAnalysers.right.getByteTimeDomainData(rightBuffer);

        leftLevel = computeRms(leftBuffer);
        rightLevel = computeRms(rightBuffer);
        smoothLeft = Math.max(leftLevel, smoothLeft * 0.93);
        smoothRight = Math.max(rightLevel, smoothRight * 0.93);

        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.beginPath();

        const sliceWidth = (waveWidth - 12) / timeBuffer.length;
        let x = 12;
        for (let i = 0; i < timeBuffer.length; i += 1) {
          const v = (timeBuffer[i] - 128) / 128;
          const y = midY + v * (height * 0.4);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          x += sliceWidth;
        }
        ctx.stroke();
      } else {
        smoothLeft *= 0.85;
        smoothRight *= 0.85;
        ctx.strokeStyle = '#D4D4D8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(12, midY);
        ctx.lineTo(waveWidth, midY);
        ctx.stroke();
      }

      // L / R stereo vertical peak bars on the right side
      const barBaseX = waveWidth + 14;
      const barTop = 14;
      const barHeight = height - 34;
      const barWidth = 10;

      const drawMeter = (xPos: number, level: number, chLabel: string) => {
        ctx.fillStyle = '#E5E7EB';
        ctx.fillRect(xPos, barTop, barWidth, barHeight);

        const fillH = Math.round(barHeight * level);
        if (fillH > 0) {
          ctx.fillStyle = level > 0.88 ? '#DC2626' : accentColor;
          ctx.fillRect(xPos, barTop + (barHeight - fillH), barWidth, fillH);
        }

        ctx.fillStyle = '#71717A';
        ctx.font = '500 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(chLabel, xPos + barWidth / 2, height - 6);
      };

      drawMeter(barBaseX, smoothLeft, 'L');
      drawMeter(barBaseX + 18, smoothRight, 'R');

      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [accentColor, active, analysers]);

  return (
    <div className="w-full rounded-xl border border-[#E5E7EB] bg-[#FAFAFA] overflow-hidden">
      <canvas
        ref={canvasRef}
        aria-label={label}
        data-testid="audio-visualizer-canvas"
        data-active={active ? 'true' : 'false'}
        className="w-full h-28 sm:h-32 block"
      />
    </div>
  );
};

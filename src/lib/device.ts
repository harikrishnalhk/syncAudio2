export function detectDeviceType(): 'ios' | 'android' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  return 'desktop';
}

export function getDefaultDeviceName(role: 'master' | 'listener'): string {
  const type = detectDeviceType();
  if (role === 'master') {
    if (type === 'ios') return 'iPhone Master';
    if (type === 'android') return 'Android Master';
    return 'Desktop Studio';
  }
  if (type === 'ios') return 'iPhone Speaker';
  if (type === 'android') return 'Android Speaker';
  return 'Laptop Speaker';
}

export function supportsDisplayAudioCapture(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function')
  );
}

export function supportsWakeLock(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

export class WakeLockController {
  private sentinel: WakeLockSentinel | null = null;
  private desired = false;
  private onChange?: (active: boolean) => void;

  constructor(onChange?: (active: boolean) => void) {
    this.onChange = onChange;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  private handleVisibility = async () => {
    if (document.visibilityState === 'visible' && this.desired && !this.sentinel) {
      await this.acquire();
    }
  };

  async enable(): Promise<boolean> {
    this.desired = true;
    return this.acquire();
  }

  private async acquire(): Promise<boolean> {
    if (!supportsWakeLock()) {
      this.onChange?.(false);
      return false;
    }
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
        this.onChange?.(false);
      });
      this.onChange?.(true);
      return true;
    } catch {
      this.sentinel = null;
      this.onChange?.(false);
      return false;
    }
  }

  async disable(): Promise<void> {
    this.desired = false;
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // Ignore release errors when already inactive
      }
      this.sentinel = null;
    }
    this.onChange?.(false);
  }

  dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    void this.disable();
  }
}

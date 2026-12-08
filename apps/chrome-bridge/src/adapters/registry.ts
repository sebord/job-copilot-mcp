import { BossZhipinAdapter } from './boss.js';
import type { SiteAdapter } from './types.js';
import { ZhaopinAdapter } from './zhaopin.js';

export class SiteAdapterRegistry {
  private readonly adapters: SiteAdapter[];

  constructor(adapters: SiteAdapter[] = [new BossZhipinAdapter(), new ZhaopinAdapter()]) {
    this.adapters = adapters;
  }

  findByUrl(url: string): SiteAdapter | null {
    return this.adapters.find((adapter) => adapter.matchesUrl(url)) ?? null;
  }

  listSupported(): Array<{ platform: string; displayName: string }> {
    return this.adapters.map((a) => ({
      platform: a.platform,
      displayName: a.displayName,
    }));
  }
}

export const defaultRegistry = new SiteAdapterRegistry();

export function findAdapterByUrl(url: string): SiteAdapter | null {
  return defaultRegistry.findByUrl(url);
}

export function findAdapterByPlatform(platform: string): SiteAdapter | null {
  const list = [new BossZhipinAdapter(), new ZhaopinAdapter()];
  return list.find((a) => a.platform === platform) ?? null;
}

import { vi } from "vitest";

export function mockShowActions() {
  return {
    tickEpisodeAction: vi.fn(), untickEpisodeAction: vi.fn(), tickUpToHereAction: vi.fn(), untickFromHereAction: vi.fn(),
    tickUpToSeasonAction: vi.fn(), markSeasonWatchedAction: vi.fn(), rateSeasonAction: vi.fn(), updateEntryAction: vi.fn(),
    setShowStatusAction: vi.fn(), loadShowSeasonAction: vi.fn(), saveEntryFieldAction: vi.fn(), addEntryAction: vi.fn(),
    deleteEntryAction: vi.fn(),
  };
}

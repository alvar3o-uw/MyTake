import { act, screen, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";

export async function markWatched(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  await user.click(within(dialog).getByRole("button", { name: "Mark Watched" }));
}

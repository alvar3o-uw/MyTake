import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";

export async function renderShow(show: ShowView) {
  const user = userEvent.setup();
  const view = await act(async () => render(<ShowScreen show={show} />));
  return { user, ...view };
}

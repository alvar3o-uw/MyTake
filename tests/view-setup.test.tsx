import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";

function TitleInput() {
  return <input aria-label="Title" />;
}

test("types a title into the input", async () => {
  render(<TitleInput />);
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Title" });

  await userEvent.setup().type(input, "Frieren");

  expect(screen.getByDisplayValue("Frieren")).toBe(input);
});
